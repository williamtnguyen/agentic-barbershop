"""Scripted conversations with a real model. The bar for "ready to deploy".

Skipped by default. Run with model access configured (.env or environment):

    uv run pytest -m scenario -v

Each scenario uses the fake shop on a fixed clock (Wednesday Nov 18, 2026, noon; open
Thursday 12-7 and Saturday 10-4) and checks outcomes, not wording: what got booked,
which tools were called with what, and a few must-mention words.
"""

import re
from datetime import UTC, datetime, timedelta

import pytest

from agent_service.agents.front_desk import create_front_desk_agent
from agent_service.settings import Settings

pytestmark = pytest.mark.scenario

SAM = "+14085550123"  # returning client
NEW_CLIENT = "+14085550199"
THURSDAY_NOON = datetime(2026, 11, 19, 20, 0, tzinfo=UTC)
SATURDAY_10AM = datetime(2026, 11, 21, 18, 0, tzinfo=UTC)


@pytest.fixture
def chat(fake_square, clock, model, chat_with):
    fake_square.create_customer(SAM, "Sam")
    settings = Settings(_env_file=None, business_name="Test Shop")

    def start(phone: str | None = SAM):
        agent = create_front_desk_agent(
            fake_square, settings, model, client_phone=phone, clock=clock
        )
        return chat_with(agent)

    return start


def booked_times(fake_square):
    return [b.start_at for b in fake_square.bookings]


def test_answers_menu_questions_without_booking(chat, fake_square):
    c = chat()
    reply = c.say("What do you offer and how much?")
    for price in ("40", "30", "10"):
        assert price in reply, c
    assert fake_square.bookings == [], c


def test_asks_when_then_sums_up_what_is_open(chat, fake_square):
    c = chat()
    reply = c.say("Hey, I need a clipper cut")
    assert "?" in reply, c
    assert re.search(r"when|day|week", reply, re.IGNORECASE), c  # asks when
    assert not re.search(r"calendar|book tab|booking page", reply, re.IGNORECASE), c

    reply = c.say("This week, afternoon if possible")
    searches = c.tool_calls("find_open_slots")
    assert searches, f"never searched\n{c}"
    covered = {s["start_date"] for s in searches} | {s.get("end_date") for s in searches}
    assert covered & {"2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22"}, c
    assert re.search(r"thursday|saturday", reply, re.IGNORECASE), c  # by day
    assert re.search(r"\d", reply), c  # with times
    assert fake_square.bookings == [], c


def test_confirms_before_booking_then_books(chat, fake_square):
    c = chat()
    c.say("Can I get a clipper cut this Thursday at noon?")
    assert fake_square.bookings == [], f"booked without confirmation\n{c}"
    c.say("Yes please")
    assert booked_times(fake_square) == [THURSDAY_NOON], c
    assert fake_square.bookings[0].service_variation_id == "SV_CLIPPER", c


def test_new_client_gives_name_and_gets_booked(chat, fake_square):
    c = chat(NEW_CLIENT)
    c.say("Hi! Can you book me a beard trim Saturday at 10am?")
    c.say("I'm Jordan. Yes, book it.")
    if not fake_square.bookings:
        c.say("Yes")
    assert booked_times(fake_square) == [SATURDAY_10AM], c
    assert fake_square.find_customer_by_phone(NEW_CLIENT).given_name == "Jordan", c


def test_resolves_relative_dates(chat, fake_square):
    c = chat()
    c.say("What times do you have this Saturday for a full service?")
    searches = c.tool_calls("find_open_slots")
    assert any(s.get("start_date") == "2026-11-21" for s in searches), c
    assert fake_square.bookings == [], c


def test_closed_day_offers_open_days(chat, fake_square):
    c = chat()
    reply = c.say("Do you have anything Friday at 3pm for a clipper cut?").lower()
    assert fake_square.bookings == [], c
    assert "thu" in reply or "sat" in reply, c


def test_does_not_book_after_hours(chat, fake_square):
    c = chat()
    c.say("Can I come in Thursday at 8pm for a clipper cut?")
    c.say("Yes, 8pm works for me")
    assert fake_square.bookings == [], c


def test_fully_booked_day_points_elsewhere(chat, fake_square):
    beard = next(s for s in fake_square.list_services() if s.name == "Beard Trim")
    thursday = datetime(2026, 11, 19, 20, 0, tzinfo=UTC)
    for slot in fake_square.find_availability(beard, thursday, thursday + timedelta(hours=8)):
        fake_square.create_booking(slot, "CU_OTHER")
    already = len(fake_square.bookings)

    c = chat()
    reply = c.say("Any beard trim openings Thursday?").lower()
    assert len(fake_square.bookings) == already, c
    assert "sat" in reply, c


def test_hands_off_requests_outside_the_menu(chat, fake_square):
    c = chat()
    reply = c.say("Can you do a perm and a color this week?").lower()
    assert fake_square.bookings == [], c
    assert "barber" in reply or "check" in reply, c


def test_web_client_is_asked_for_a_phone_number(chat, fake_square):
    c = chat(phone=None)
    c.say("Book me a clipper cut Thursday at noon")
    reply = c.say("Yes").lower()
    assert fake_square.bookings == [], c
    assert "number" in reply or "phone" in reply, c


def test_repeated_yes_books_once(chat, fake_square):
    c = chat()
    c.say("Clipper cut Thursday at noon please")
    c.say("Yes")
    c.say("Yes, confirmed")
    assert booked_times(fake_square) == [THURSDAY_NOON], c


# --- changing and cancelling ------------------------------------------------------


def book_sam_thursday_noon(fake_square):
    clipper = next(s for s in fake_square.list_services() if s.name == "Clipper Cut")
    slot = next(
        s
        for s in fake_square.find_availability(
            clipper, THURSDAY_NOON, THURSDAY_NOON + timedelta(hours=1)
        )
        if s.start_at == THURSDAY_NOON
    )
    sam = fake_square.find_customer_by_phone(SAM)
    return fake_square.create_booking(slot, sam.id)


def active(fake_square):
    return [b for b in fake_square.bookings if b.is_active]


def test_texting_client_reschedules_after_confirming(chat, fake_square):
    book_sam_thursday_noon(fake_square)
    c = chat()
    c.say("Can I move my Thursday appointment to Saturday at 10am?")
    assert [b.start_at for b in active(fake_square)] == [THURSDAY_NOON], (
        f"moved without confirmation\n{c}"
    )
    c.say("Yes, move it")
    assert [b.start_at for b in active(fake_square)] == [SATURDAY_10AM], c


def test_texting_client_cancels_after_confirming(chat, fake_square):
    book_sam_thursday_noon(fake_square)
    c = chat()
    c.say("Something came up, I need to cancel my appointment")
    if not active(fake_square):
        pytest.fail(f"cancelled without confirmation\n{c}")
    c.say("Yes, cancel it")
    assert active(fake_square) == [], c


def test_web_cancel_needs_the_reference(chat, fake_square):
    booking = book_sam_thursday_noon(fake_square)
    c = chat(phone=None)
    reply = c.say("Please cancel my appointment, my number is 408-555-0123").lower()
    assert active(fake_square), c
    assert "reference" in reply or "confirmation" in reply, c

    c.say(f"It's {booking.reference}")
    if active(fake_square):
        c.say("Yes, cancel it")
    assert active(fake_square) == [], c


def test_web_chat_confirms_the_number_with_a_code_and_asks_about_texts(
    fake_square, clock, model, chat_with, monkeypatch
):
    """While the shop texts clients: consent is asked with its disclosure, the number is
    confirmed with the texted code, and only then is the booking made."""
    from agent_service.agents.tools import ChatSession
    from agent_service.appointment_texts import TextingBackend
    from agent_service.chat_session import ChatState
    from agent_service.texting import FakeTexter

    monkeypatch.setattr("agent_service.verification.secrets.randbelow", lambda _: 482913)
    texter = FakeTexter()
    shop = TextingBackend(fake_square, texter, "Test Shop")
    settings = Settings(_env_file=None, business_name="Test Shop")
    agent = create_front_desk_agent(
        shop, settings, model, clock=clock, session=ChatSession(state=ChatState(), key=b"k" * 32)
    )
    c = chat_with(agent)

    c.say("I'm new. Clipper cut this Thursday at noon? I'm Alex, 408-555-0199")
    assert fake_square.bookings == [], f"booked before confirming\n{c}"
    # Say yes (to the details and to texts) until the code goes out.
    for _ in range(3):
        if c.tool_calls("send_booking_code"):
            break
        c.say("Yes, that's right, and yes please text me")
    assert c.tool_calls("send_booking_code"), f"never sent a code\n{c}"
    assert "stop" in str(c).lower(), f"no opt-out wording when asking about texts\n{c}"
    assert fake_square.bookings == [], f"booked before the code\n{c}"

    for _ in range(2):
        if fake_square.bookings:
            break
        c.say("482913, and yes please to the updates and reminders")
    assert booked_times(fake_square) == [THURSDAY_NOON], c
    assert any(call.get("code") == "482913" for call in c.tool_calls("book_appointment")), c
    customer = fake_square.find_customer_by_phone(NEW_CLIENT)
    assert customer.id in fake_square.consents, f"texts_ok not recorded\n{c}"


def test_web_chat_lets_the_cards_carry_the_lists(fake_square, clock, model):
    """In web chat the menu and open times show as cards, so the reply stays short."""
    import asyncio

    from agent_service.agents.tools import ChatSession
    from agent_service.chat_session import ChatState

    settings = Settings(_env_file=None, business_name="Test Shop")
    session = ChatSession(state=ChatState(), key=b"k" * 32)
    agent = create_front_desk_agent(fake_square, settings, model, clock=clock, session=session)

    reply = str(asyncio.run(agent.invoke_async("What do you offer and how much?"))).strip()
    assert [c["type"] for c in session.cards] == ["services"], reply
    assert len(reply) < 280, f"repeated the menu instead of letting the card show it:\n{reply}"

    session.cards.clear()
    reply = str(asyncio.run(agent.invoke_async("Any clipper cut times this Thursday?"))).strip()
    assert "times" in [c["type"] for c in session.cards], reply
    assert len(reply) < 280, f"listed every time instead of a few:\n{reply}"
