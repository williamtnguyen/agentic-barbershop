"""Web chat while texting is on: the number is confirmed with a texted code before booking,
consent to texts is recorded, and nothing carries between messages but the chat's state."""

import asyncio

import pytest

from agent_service.agents.front_desk import build_prompt, create_front_desk_agent
from agent_service.agents.tools import BAD_CODE, NEED_CODE, ChatSession
from agent_service.appointment_texts import TextingBackend
from agent_service.chat_session import ChatState
from agent_service.settings import Settings
from agent_service.texting import FakeTexter

from .conftest import NOW

KEY = b"k" * 32
SAM = "+14085550123"
BOOK = {
    "service": "Clipper Cut",
    "start": "2026-11-19T12:00",
    "phone": SAM,
    "first_name": "Sam",
}


@pytest.fixture
def settings():
    return Settings(_env_file=None, business_name="Test Shop")


@pytest.fixture
def texter():
    return FakeTexter()


@pytest.fixture
def shop(fake_square, texter):
    return TextingBackend(fake_square, texter, "Test Shop")


@pytest.fixture(autouse=True)
def fixed_code(monkeypatch):
    monkeypatch.setattr("agent_service.verification.secrets.randbelow", lambda _: 482913)


def run(shop, settings, model, clock, state, message="go"):
    agent = create_front_desk_agent(
        shop, settings, model, clock=clock, session=ChatSession(state=state, key=KEY)
    )
    return str(asyncio.run(agent.invoke_async(message)))


def tool_results(model):
    import json

    found = []
    for request in model.requests:
        for block in request["content"]:
            if "toolResult" in block:
                content = block["toolResult"]["content"][0]
                found.append(content.get("json") or json.loads(content["text"]))
    return found


def test_books_only_after_the_texted_code(
    shop, fake_square, texter, settings, clock, scripted_model
):
    state = ChatState()
    model = scripted_model(
        [
            {"tool": "book_appointment", "input": BOOK},  # no code yet
            {"tool": "send_booking_code", "input": {"phone": "(408) 555-0123"}},
            {"text": "I've texted you a 6-digit code. What is it?"},
        ]
    )
    run(shop, settings, model, clock, state)
    first, sent = tool_results(model)
    assert first == {"error": NEED_CODE}
    assert sent == {"sent": True}
    assert texter.sent[-1] == (
        SAM,
        "Test Shop: 482913 is your code to confirm your booking. It expires in 10 minutes.",
    )
    assert state.pending.phone == SAM
    assert fake_square.bookings == []

    # The next message is a fresh request: only the state carries over.
    model = scripted_model(
        [
            {"tool": "book_appointment", "input": {**BOOK, "code": "482913", "texts_ok": True}},
            {"text": "Booked!"},
        ]
    )
    run(shop, settings, model, clock, state, "482913")
    assert model.last_tool_result()["booked"] is True
    assert state.pending is None and state.verified.phone == SAM
    customer = fake_square.find_customer_by_phone(SAM)
    assert fake_square.consents[customer.id] == "2026-11-18T20:00Z in chat"
    assert texter.sent[-1][1].startswith("Test Shop: You're booked for Thu, Nov 19")


def test_a_wrong_code_doesnt_book(shop, fake_square, settings, clock, scripted_model):
    state = ChatState()
    model = scripted_model(
        [
            {"tool": "send_booking_code", "input": {"phone": SAM}},
            {"tool": "book_appointment", "input": {**BOOK, "code": "000000"}},
            {"text": "That code didn't match."},
        ]
    )
    run(shop, settings, model, clock, state)
    assert model.last_tool_result() == {"error": BAD_CODE}
    assert fake_square.bookings == []


def test_a_code_for_another_number_doesnt_book(shop, fake_square, settings, clock, scripted_model):
    state = ChatState()
    model = scripted_model(
        [
            {"tool": "send_booking_code", "input": {"phone": "4085550199"}},
            {"tool": "book_appointment", "input": {**BOOK, "code": "482913"}},
            {"text": "Hmm."},
        ]
    )
    run(shop, settings, model, clock, state)
    assert model.last_tool_result() == {"error": BAD_CODE}
    assert fake_square.bookings == []


def test_a_confirmed_number_books_again_without_another_code(
    shop, fake_square, settings, clock, scripted_model
):
    state = ChatState()
    script = [
        {"tool": "send_booking_code", "input": {"phone": SAM}},
        {"tool": "book_appointment", "input": {**BOOK, "code": "482913"}},
        {"text": "Booked."},
    ]
    run(shop, settings, scripted_model(script), clock, state)
    model = scripted_model(
        [
            {"tool": "book_appointment", "input": {**BOOK, "start": "2026-11-19T14:00"}},
            {"text": "Booked the second one."},
        ]
    )
    run(shop, settings, model, clock, state)
    assert model.last_tool_result()["booked"] is True
    assert len(fake_square.bookings) == 2

    # A third upcoming booking is over the limit, as on the booking page.
    model = scripted_model(
        [
            {"tool": "book_appointment", "input": {**BOOK, "start": "2026-11-19T16:00"}},
            {"text": "Too many."},
        ]
    )
    run(shop, settings, model, clock, state)
    assert "already has 2 upcoming bookings" in model.last_tool_result()["error"]


def test_a_forged_confirmation_doesnt_book(shop, fake_square, settings, clock, scripted_model):
    state = ChatState.model_validate({"verified": {"phone": SAM, "proof": "9999999999.forged"}})
    model = scripted_model([{"tool": "book_appointment", "input": BOOK}, {"text": "No."}])
    run(shop, settings, model, clock, state)
    assert model.last_tool_result() == {"error": NEED_CODE}
    assert fake_square.bookings == []


def test_no_code_while_texting_is_off(fake_square, settings, clock, scripted_model):
    model = scripted_model([{"tool": "book_appointment", "input": BOOK}, {"text": "Booked."}])
    run(fake_square, settings, model, clock, ChatState())
    assert model.last_tool_result()["booked"] is True


def test_the_prompt_asks_for_consent_and_the_code_only_while_texting_is_on(settings):
    on = build_prompt(settings, NOW, codes=True)
    assert "Msg & data rates may apply; reply STOP to opt out" in on
    assert "send_booking_code" in on
    off = build_prompt(settings, NOW)
    assert "send_booking_code" not in off and "texts_ok" not in off


def test_joins_the_waitlist_after_the_code(shop, fake_square, settings, clock, scripted_model):
    state = ChatState()
    model = scripted_model(
        [
            {"tool": "join_waitlist", "input": {"day": "2026-11-19", "phone": SAM}},
            {"tool": "send_booking_code", "input": {"phone": SAM}},
            {
                "tool": "join_waitlist",
                "input": {"day": "2026-11-19", "phone": SAM, "code": "482913", "first_name": "Sam"},
            },
            {"text": "You're on the list for Thursday."},
        ]
    )
    run(shop, settings, model, clock, state)
    first, _sent, joined = tool_results(model)
    assert first == {"error": NEED_CODE}
    assert joined == {"waitlisted": True, "day": "Thu, Nov 19"}
    sam = fake_square.find_customer_by_phone(SAM)
    from datetime import date

    assert fake_square.waitlist_day(sam.id) == date(2026, 11, 19)
