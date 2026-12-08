from unittest.mock import MagicMock

import pytest

from agent_service.texting import AwsTexter, FakeTexter, NotTextable, TextingError, textable


@pytest.mark.parametrize(
    ("phone", "ok"),
    [
        ("4085550123", True),
        ("(408) 555-0123", True),
        ("+1 408 555 0123", True),
        ("+44 7700 900123", False),
        ("+63 917 123 4567", False),
        ("not a number", False),
    ],
)
def test_the_shop_only_texts_us_numbers(phone, ok):
    assert textable(phone) is ok


def test_aws_never_sends_abroad():
    client = MagicMock()
    texter = AwsTexter("+18885550100", client=client)
    with pytest.raises(NotTextable):
        texter.send("+44 7700 900123", "hi")
    client.send_text_message.assert_not_called()
    assert issubclass(NotTextable, TextingError)  # callers' existing handling covers it

    texter.send("4085550123", "hi")
    assert client.send_text_message.call_args.kwargs["DestinationPhoneNumber"] == "+14085550123"


def test_the_fake_texter_keeps_the_same_rule():
    with pytest.raises(NotTextable):
        FakeTexter().send("+44 7700 900123", "hi")
