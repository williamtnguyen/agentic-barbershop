from datetime import date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from agent_service.agents.tools import build_tools
from agent_service.app import create_app
from agent_service.booking import book, cancel
from agent_service.payments import (
    UnpaidLimit,
    UnpaidPolicy,
    check_unpaid,
    mark_paid,
    owed_cuts,
    unpaid_heads_up,
)
from agent_service.settings import Settings
from agent_service.square.client import SquareError
from agent_service.square.fake import FakeSquareGateway

from .conftest import LA

SAM = "(408) 555-0123"
HANDLES = "Venmo @fade-studio"
CONTACT = "text Alex or DM @fade-studio on Instagram"
POLICY = UnpaidPolicy(allowed=2, since=date(2026, 11, 1), handles=HANDLES, contact=CONTACT)
THU_12 = datetime(2026, 11, 12, 12, 0, tzinfo=LA)
THU = datetime(2026, 11, 19, 12, 0, tzinfo=LA)
SAT = datetime(2026, 11, 21, 10, 0, tzinfo=LA)
MONDAY = datetime(2026, 11, 23, 9, 0, tzinfo=LA)
ALREADY_PAID = "Already paid? Text Alex or DM @fade-studio on Instagram to get it cleared."


class Clock:
    def __init__(self, now: datetime):
        self.now = now

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def clock():
    return Clock(datetime(2026, 11, 11, 12, 0, tzinfo=LA))


@pytest.fixture
def square(clock):
    return FakeSquareGateway(LA, clock=clock)


def service(square, name="Clipper Cut"):
    return next(s for s in square.list_services() if s.name == name)


def cut(square, clock, start, phone=SAM, name="Clipper Cut"):
    booking, _ = book(square, service(square, name), start, phone, "Sam", now=clock)
    return booking


@pytest.fixture
def three_cuts(square, clock):
    """Sam had cuts on Nov 12, 19 and 21, none paid; it's now Monday the 23rd."""
    cuts = (
        cut(square, clock, THU_12),
        cut(square, clock, THU),
        cut(square, clock, SAT, name="Beard Trim"),
    )
    clock.now = MONDAY
    return cuts


def test_counts_earlier_unpaid_cuts_oldest_first(square, clock, three_cuts):
    cuts = owed_cuts(square, SAM, POLICY, clock)
    assert [c.booking.id for c in cuts] == [b.id for b in three_cuts]
    assert [c.label(square) for c in cuts] == [
        "Thu, Nov 12 Clipper Cut ($30.00)",
        "Thu, Nov 19 Clipper Cut ($30.00)",
        "Sat, Nov 21 Beard Trim ($10.00)",
    ]


def test_a_third_unpaid_cut_blocks_booking_and_says_why(square, clock, three_cuts):
    with pytest.raises(UnpaidLimit) as raised:
        check_unpaid(square, SAM, POLICY, clock)
    assert str(raised.value) == (
        "You can't book online yet: you still owe for 3 cuts: Thu, Nov 12 Clipper Cut "
        "($30.00), Thu, Nov 19 Clipper Cut ($30.00) and Sat, Nov 21 Beard Trim ($10.00). You "
        "can owe for up to 2 cuts at a time. Please pay (Venmo @fade-studio), then book. "
        + ALREADY_PAID
    )
    assert raised.value.code == "unpaid"


def test_owing_two_books_with_a_heads_up_about_the_limit(square, clock, three_cuts):
    mark_paid(square, three_cuts[0], "Venmo", 3000, clock)

    cuts = check_unpaid(square, SAM, POLICY, clock)

    assert len(cuts) == 2
    assert unpaid_heads_up(cuts, square, POLICY) == (
        "You're booked. Heads up: you still owe for 2 cuts: Thu, Nov 19 Clipper Cut ($30.00) "
        "and Sat, Nov 21 Beard Trim ($10.00). You can owe for up to 2 cuts at a time. Please "
        "pay (Venmo @fade-studio) before your next booking. " + ALREADY_PAID
    )


def test_owing_one_books_with_a_gentle_heads_up(square, clock, three_cuts):
    mark_paid(square, three_cuts[0], "Venmo", 3000, clock)
    mark_paid(square, three_cuts[1], "Zelle", 3000, clock)

    cuts = check_unpaid(square, SAM, POLICY, clock)

    assert unpaid_heads_up(cuts, square, POLICY) == (
        "You're booked. Heads up: you still owe for your Sat, Nov 21 Beard Trim ($10.00). "
        "Please pay (Venmo @fade-studio) when you can. " + ALREADY_PAID
    )


def test_with_none_allowed_every_cut_must_be_paid_first(square, clock, three_cuts):
    strict = UnpaidPolicy(allowed=0, since=date(2026, 11, 1))
    for b in three_cuts[:2]:
        mark_paid(square, b, "Cash", 3000, clock)
    with pytest.raises(UnpaidLimit) as raised:
        check_unpaid(square, SAM, strict, clock)
    assert str(raised.value) == (
        "You can't book online yet: you still owe for your Sat, Nov 21 Beard Trim ($10.00). "
        "Each cut needs to be paid before you book the next one. Please pay, then book. "
        "Already paid? DM us on Instagram to get it cleared."
    )


def test_a_card_tapped_in_square_counts_as_paid(square, clock, three_cuts):
    clock.now = SAT + timedelta(minutes=30)
    square.take_card_payment(three_cuts[2].customer_id, 1000)
    clock.now = MONDAY
    assert len(owed_cuts(square, SAM, POLICY, clock)) == 2


def test_off_until_a_tracking_date_is_set(square, clock, three_cuts):
    assert owed_cuts(square, SAM, UnpaidPolicy(), clock) == []
    assert check_unpaid(square, SAM, UnpaidPolicy(allowed=0), clock) == []


def test_cuts_before_tracking_began_dont_count(square, clock, three_cuts):
    since_saturday = UnpaidPolicy(since=date(2026, 11, 21))
    assert [c.booking.id for c in owed_cuts(square, SAM, since_saturday, clock)] == [
        three_cuts[2].id
    ]


def test_todays_cut_and_cancelled_ones_dont_count(square, clock):
    gone = cut(square, clock, THU)
    cancel(square, SAM, gone.reference, clock)
    cut(square, clock, SAT)
    clock.now = SAT + timedelta(hours=2)  # in the chair today, not paid yet
    assert owed_cuts(square, SAM, POLICY, clock) == []


def test_looks_back_past_squares_31_day_search_limit(square, clock):
    clock.now = datetime(2026, 9, 30, 12, 0, tzinfo=LA)
    october = cut(square, clock, datetime(2026, 10, 1, 12, 0, tzinfo=LA))
    clock.now = MONDAY
    policy = UnpaidPolicy(since=date(2026, 9, 1))
    assert [c.booking.id for c in owed_cuts(square, SAM, policy, clock)] == [october.id]


def test_new_clients_and_unreadable_payments_never_block(square, clock, three_cuts, monkeypatch):
    assert owed_cuts(square, "(408) 555-0199", POLICY, clock) == []

    def refuse(*args):
        raise SquareError("Insufficient permissions", rejected=True)

    monkeypatch.setattr(square, "list_payments", refuse)
    assert check_unpaid(square, SAM, POLICY, clock) == []


def test_reads_the_policy_from_settings():
    policy = UnpaidPolicy.from_settings(
        Settings(
            _env_file=None,
            payments_tracked_from="2026-12-12",
            payment_handles=HANDLES,
            unpaid_contact=CONTACT,
        )
    )
    assert policy == UnpaidPolicy(2, date(2026, 12, 12), HANDLES, CONTACT)
    defaults = UnpaidPolicy.from_settings(Settings(_env_file=None, payments_tracked_from=" "))
    assert defaults == UnpaidPolicy(allowed=2, since=None, contact="DM us on Instagram")


# --- booking page --------------------------------------------------------------------


def post_booking(square, clock, policy=POLICY):
    client = TestClient(create_app(backend=square, clock=clock, unpaid_policy=policy))
    return client.post(
        "/bookings",
        json={
            "service_id": "SV_CLIPPER",
            "start": "2026-11-26T12:00",
            "phone": SAM,
            "first_name": "Sam",
        },
    )


def test_booking_page_refuses_a_client_at_the_limit(square, clock, three_cuts):
    response = post_booking(square, clock)
    assert response.status_code == 402
    assert response.json()["detail"].startswith("You can't book online yet")
    assert len(square.bookings) == 3


def test_booking_page_books_with_a_heads_up(square, clock, three_cuts):
    mark_paid(square, three_cuts[0], "Zelle", 3000, clock)
    response = post_booking(square, clock)
    assert response.status_code == 201
    assert response.json()["heads_up"].startswith("You're booked. Heads up: you still owe for 2")


def test_booking_page_without_a_policy_books_as_before(square, clock, three_cuts):
    response = post_booking(square, clock, UnpaidPolicy())
    assert response.status_code == 201, response.json()
    assert response.json()["heads_up"] is None


# --- chat ------------------------------------------------------------------------------


def chat_book(square, clock, unpaid):
    tools = {t.tool_name: t for t in build_tools(square, clock=clock, unpaid=unpaid)}
    return tools["book_appointment"]("Clipper Cut", "2026-11-26T12:00", SAM)


def test_chat_wont_book_a_client_at_the_limit(square, clock, three_cuts):
    result = chat_book(square, clock, POLICY)
    assert result["error"].startswith("Not booked: this client still owes")
    assert "Venmo @fade-studio" in result["error"]
    assert len(square.bookings) == 3


def test_chat_books_with_a_heads_up(square, clock, three_cuts):
    mark_paid(square, three_cuts[2], "Cash", 1000, clock)
    result = chat_book(square, clock, POLICY)
    assert result["booked"] is True
    assert "you still owe for 2 cuts: Thu, Nov 12 Clipper Cut" in result["heads_up"]


def test_the_owners_assistant_books_anyone(square, clock, three_cuts):
    assert chat_book(square, clock, None)["booked"] is True
