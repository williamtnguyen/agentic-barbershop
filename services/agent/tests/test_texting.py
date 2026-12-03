import json
from zoneinfo import ZoneInfo

import boto3
import pytest
from botocore.stub import Stubber

from agent_service.aws_lambda import inbound_text_handler
from agent_service.settings import Settings
from agent_service.square.fake import FakeSquareGateway
from agent_service.texting import (
    AwsTexter,
    FakeTexter,
    TextingError,
    build_texter,
    handle_inbound,
    inbound_messages,
)

OWNER = "(408) 555-0100"
SHOP_NUMBER = "+18445550199"


@pytest.fixture
def square():
    backend = FakeSquareGateway(ZoneInfo("America/Los_Angeles"))
    backend.create_customer("408-555-0123", "Sam", "Lee")
    return backend


def inbound(sender: str, body: str) -> dict:
    return {
        "originationNumber": sender,
        "destinationNumber": SHOP_NUMBER,
        "messageKeyword": "KEYWORD_111111111111",
        "messageBody": body,
        "inboundMessageId": "m-1",
        "previousPublishedMessageId": "p-1",
    }


# --- sending ------------------------------------------------------------------


def stubbed_texter(configuration_set: str = ""):
    client = boto3.client("pinpoint-sms-voice-v2", region_name="us-west-2")
    return AwsTexter("phone-abc", configuration_set, client), Stubber(client)


def test_sends_a_transactional_text_from_the_shop_number():
    texter, stub = stubbed_texter("shop-events")
    stub.add_response(
        "send_text_message",
        {"MessageId": "id-1"},
        {
            "DestinationPhoneNumber": "+14085550123",
            "OriginationIdentity": "phone-abc",
            "MessageBody": "See you Sunday",
            "MessageType": "TRANSACTIONAL",
            "ConfigurationSetName": "shop-events",
        },
    )
    with stub:
        assert texter.send("(408) 555-0123", "See you Sunday") is True
    stub.assert_no_pending_responses()


def test_an_opted_out_client_isnt_texted():
    texter, stub = stubbed_texter()
    stub.add_client_error(
        "send_text_message",
        service_error_code="ConflictException",
        service_message="opted out",
        http_status_code=409,
        response_meta={},
        modeled_fields={
            "Reason": "DESTINATION_PHONE_NUMBER_OPTED_OUT",
            "ResourceType": "opt-out-list",
            "ResourceId": "x",
        },
    )
    with stub:
        assert texter.send("4085550123", "Hi") is False


def test_other_failures_raise():
    texter, stub = stubbed_texter()
    stub.add_client_error(
        "send_text_message", service_error_code="ThrottlingException", service_message="slow down"
    )
    with stub, pytest.raises(TextingError, match="slow down"):
        texter.send("4085550123", "Hi")


def test_texting_is_off_until_a_number_is_set():
    assert build_texter(Settings(_env_file=None)) is None
    assert build_texter(Settings(_env_file=None, texting_mode="aws")) is None
    assert isinstance(build_texter(Settings(_env_file=None, texting_mode="fake")), FakeTexter)


# --- replies ------------------------------------------------------------------


def test_a_clients_reply_is_forwarded_to_the_owner_by_name(square):
    texter = FakeTexter()
    assert handle_inbound(inbound("+14085550123", "Running 5 late!"), texter, square, OWNER)
    assert texter.sent == [("+14085550100", "Text from Sam Lee (408) 555-0123:\nRunning 5 late!")]


def test_an_unknown_number_is_forwarded_with_just_the_number(square):
    texter = FakeTexter()
    handle_inbound(inbound("+16505550999", "Do you do kids cuts?"), texter, square, OWNER)
    assert texter.sent == [("+14085550100", "Text from (650) 555-0999:\nDo you do kids cuts?")]


def test_opt_outs_are_forwarded_with_a_note_help_isnt(square):
    texter = FakeTexter()
    handle_inbound(inbound("+14085550123", "Cancel"), texter, square, OWNER)
    assert "opts them out of texts until they reply START" in texter.sent[0][1]
    assert not handle_inbound(inbound("+14085550123", "HELP"), texter, square, OWNER)
    assert len(texter.sent) == 1


def test_the_owners_own_texts_arent_bounced_back(square):
    texter = FakeTexter()
    assert not handle_inbound(inbound("+14085550100", "test"), texter, square, OWNER)
    assert not handle_inbound(inbound("+14085550123", "hi"), texter, square, "")
    assert texter.sent == []


def test_long_texts_are_trimmed(square):
    texter = FakeTexter()
    handle_inbound(inbound("+14085550123", "x" * 2000), texter, square, OWNER)
    assert texter.sent[0][1].endswith("…") and len(texter.sent[0][1]) < 560


def test_lambda_forwards_each_text_in_the_sns_event(square, monkeypatch):
    monkeypatch.setenv("OWNER_MOBILE", OWNER)
    monkeypatch.setattr("agent_service.aws_lambda._settings_loaded", True)
    from agent_service.settings import get_settings

    get_settings.cache_clear()
    texter = FakeTexter()
    event = {
        "Records": [
            {"Sns": {"Message": json.dumps(inbound("+14085550123", "On my way"))}},
            {"Sns": {"Message": "not json"}},
        ]
    }
    try:
        assert inbound_text_handler(event, texter=texter, backend=square) == {"forwarded": 1}
    finally:
        get_settings.cache_clear()
    assert len(inbound_messages(event)) == 1
