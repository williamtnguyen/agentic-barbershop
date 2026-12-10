from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.appointment_texts import AppointmentTexts
from agent_service.aws_lambda import reminder_handler
from agent_service.booking import book
from agent_service.payments import (
    PaymentError,
    mark_paid,
    mark_unpaid,
    payments_for,
    send_payment_reminders,
)
from agent_service.square.client import SquareError
from agent_service.square.fake import FakeSquareGateway
from agent_service.texting import FakeTexter

from .conftest import LA

PASSWORD = "correct horse battery"
THU_NOON = datetime(2026, 11, 19, 12, 0, tzinfo=LA)
SAM = "(408) 555-0123"
HANDLES = "Venmo @fade-studio or Zelle (408) 555-0100"


class Clock:
    """A clock tests can move: booking happens before the appointment, paying after."""

    def __init__(self, now: datetime):
        self.now = now

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def clock():
    return Clock(datetime(2026, 11, 18, 12, 0, tzinfo=LA))


@pytest.fixture
def square(clock):
    return FakeSquareGateway(LA, clock=clock)


@pytest.fixture
def texter():
    return FakeTexter()


def clipper(backend):
    return next(s for s in backend.list_services() if s.name == "Clipper Cut")


def booked(square, clock, phone=SAM, name="Sam", start=THU_NOON, consent=True):
    customer = square.create_customer(phone, name)
    if consent:
        square.record_sms_consent(customer.id, "2026-11-18T20:00Z on the booking page")
    booking, _ = book(square, clipper(square), start, phone, now=clock)
    return booking


def test_a_booking_is_unpaid_until_a_payment_names_it(square, clock):
    booking = booked(square, clock)
    assert payments_for(square, [booking], clock) == {booking.id: None}

    clock.now = THU_NOON + timedelta(hours=1)
    payment = mark_paid(square, booking, "Venmo", 3000, clock)

    assert payment.method == "Venmo"
    assert payment.reference_id == booking.id
    assert payment.customer_id == booking.customer_id
    assert payments_for(square, [booking], clock) == {booking.id: payment}


def test_marking_paid_twice_records_once(square, clock):
    booking = booked(square, clock)
    first = mark_paid(square, booking, "Zelle", 3000, clock)
    assert mark_paid(square, booking, "Cash", 3000, clock) == first
    assert len(square.payments) == 1


@pytest.mark.parametrize(("method", "amount"), [("PayPal", 3000), ("Venmo", 0)])
def test_marking_paid_needs_a_known_method_and_an_amount(square, clock, method, amount):
    booking = booked(square, clock)
    with pytest.raises(PaymentError):
        mark_paid(square, booking, method, amount, clock)
    assert square.payments == []


def test_a_card_tapped_in_square_on_the_day_counts(square, clock):
    booking = booked(square, clock)
    clock.now = THU_NOON + timedelta(hours=1)
    card = square.take_card_payment(booking.customer_id, 3300)
    assert payments_for(square, [booking], clock) == {booking.id: card}


def test_another_days_card_or_another_clients_card_doesnt_count(square, clock):
    booking = booked(square, clock)
    square.take_card_payment(booking.customer_id, 3000)  # the day before
    clock.now = THU_NOON + timedelta(hours=1)
    square.take_card_payment("CU_SOMEONE_ELSE", 3000)
    assert payments_for(square, [booking], clock) == {booking.id: None}


def test_marking_unpaid_refunds_the_recorded_payment(square, clock):
    booking = booked(square, clock)
    mark_paid(square, booking, "Venmo", 3000, clock)

    mark_unpaid(square, booking, clock)

    assert square.payments[0].refunded_cents == 3000
    assert payments_for(square, [booking], clock) == {booking.id: None}
    mark_paid(square, booking, "Zelle", 3000, clock)  # and it can be marked again
    assert payments_for(square, [booking], clock)[booking.id].method == "Zelle"


def test_a_card_payment_is_refunded_in_square_not_here(square, clock):
    booking = booked(square, clock)
    clock.now = THU_NOON + timedelta(hours=1)
    square.take_card_payment(booking.customer_id, 3000)
    with pytest.raises(PaymentError, match="Square app"):
        mark_unpaid(square, booking, clock)


# --- reminders ----------------------------------------------------------------------


def test_reminds_yesterdays_unpaid_clients_once(square, clock, texter):
    sam = booked(square, clock)
    jo = booked(square, clock, "(408) 555-0199", "Jo", THU_NOON + timedelta(hours=2))
    booked(square, clock, "(408) 555-0177", "Al", THU_NOON + timedelta(hours=4), consent=False)
    mark_paid(square, jo, "Cash", 3000, clock)
    texts = AppointmentTexts(square, texter, "Fade Studio")

    clock.now = datetime(2026, 11, 20, 10, 0, tzinfo=LA)  # Friday morning
    assert send_payment_reminders(texts, square, HANDLES, clock) == 1

    assert texter.sent == [
        (
            "+14085550123",
            "Fade Studio: Thanks for coming in yesterday! If you haven't paid for your "
            "Clipper Cut ($30.00) yet, you can send it by Venmo @fade-studio or Zelle "
            f"(408) 555-0100. Ref #{sam.reference}. Already paid? Thank you, ignore this.",
        )
    ]
    clock.now += timedelta(days=1)
    assert send_payment_reminders(texts, square, HANDLES, clock) == 0  # never again


def test_no_handles_no_payment_reminders(square, clock, texter):
    booked(square, clock)
    clock.now = datetime(2026, 11, 20, 10, 0, tzinfo=LA)
    texts = AppointmentTexts(square, texter, "Fade Studio")
    assert send_payment_reminders(texts, square, "  ", clock) == 0
    assert texter.sent == []


def test_texts_nobody_when_payments_cant_be_read(square, clock, texter, monkeypatch):
    booked(square, clock)
    clock.now = datetime(2026, 11, 20, 10, 0, tzinfo=LA)

    def refuse(*args):
        raise SquareError("Insufficient permissions", rejected=True)

    monkeypatch.setattr(square, "list_payments", refuse)
    texts = AppointmentTexts(square, texter, "Fade Studio")
    assert send_payment_reminders(texts, square, HANDLES, clock) == 0
    assert texter.sent == []


def test_the_reminder_job_sends_payment_reminders_at_the_hour(square, clock, texter, monkeypatch):
    monkeypatch.setattr("agent_service.aws_lambda._settings_loaded", True)
    monkeypatch.setenv("PAYMENT_HANDLES", HANDLES)
    from agent_service.settings import get_settings

    get_settings.cache_clear()
    try:
        booked(square, clock)
        texts = AppointmentTexts(square, texter, "Fade Studio")

        def friday(hour):
            return lambda: datetime(2026, 11, 20, hour, 0, tzinfo=LA)

        assert reminder_handler({}, texts=texts, backend=square, now=friday(9)) == {
            "reminded": 0,
            "payment_reminders": 0,
        }
        assert reminder_handler({}, texts=texts, backend=square, now=friday(10)) == {
            "reminded": 0,
            "payment_reminders": 1,
        }
    finally:
        get_settings.cache_clear()


# --- admin ----------------------------------------------------------------------------


@pytest.fixture
def admin(square, clock):
    client = TestClient(create_app(backend=square, clock=clock, admin_password=PASSWORD))
    token = client.post("/admin/session", json={"password": PASSWORD}).json()["token"]
    client.headers["Authorization"] = f"Bearer {token}"
    return client


def schedule_row(admin):
    body = admin.get("/admin/schedule", params={"start": "2026-11-19"}).json()
    return body, body["days"][0]["bookings"][0]


def test_owner_marks_a_booking_paid_and_unpaid(admin, square, clock):
    booking = booked(square, clock)
    _, row = schedule_row(admin)
    assert row["payment"] is None

    paid = admin.put(
        f"/admin/bookings/{booking.id}/payment", json={"method": "Venmo", "amount_cents": 3000}
    )
    assert paid.status_code == 200
    assert paid.json() == {"method": "Venmo", "amount_cents": 3000, "undoable": True}
    _, row = schedule_row(admin)
    assert row["payment"] == paid.json()

    assert admin.delete(f"/admin/bookings/{booking.id}/payment").status_code == 204
    _, row = schedule_row(admin)
    assert row["payment"] is None


def test_a_card_payment_shows_but_isnt_undone_here(admin, square, clock):
    booking = booked(square, clock)
    clock.now = THU_NOON + timedelta(hours=1)
    square.take_card_payment(booking.customer_id, 3300)

    _, row = schedule_row(admin)
    assert row["payment"] == {"method": "Card", "amount_cents": 3300, "undoable": False}
    response = admin.delete(f"/admin/bookings/{booking.id}/payment")
    assert response.status_code == 409
    assert "Square app" in response.json()["detail"]


def test_marking_paid_checks_the_request(admin, square, clock):
    booking = booked(square, clock)
    url = f"/admin/bookings/{booking.id}/payment"
    assert admin.put(url, json={"method": "PayPal", "amount_cents": 3000}).status_code == 422
    assert admin.put(url, json={"method": "Venmo", "amount_cents": 0}).status_code == 422
    missing = admin.put("/admin/bookings/nope/payment", json={"method": "Cash", "amount_cents": 1})
    assert missing.status_code == 404
    admin.headers.pop("Authorization")
    assert admin.put(url, json={"method": "Cash", "amount_cents": 3000}).status_code == 401
    assert square.payments == []


def test_schedule_still_loads_when_payments_cant_be_read(admin, square, clock, monkeypatch):
    booked(square, clock)

    def refuse(*args):
        raise SquareError("Insufficient permissions", rejected=True)

    monkeypatch.setattr(square, "list_payments", refuse)
    body, row = schedule_row(admin)
    assert body["payments_tracked"] is False
    assert row["payment"] is None


def test_a_refused_payment_write_says_to_reconnect_square(admin, square, clock, monkeypatch):
    booking = booked(square, clock)

    def refuse(*args):
        raise SquareError("Insufficient permissions", rejected=True)

    monkeypatch.setattr(square, "record_payment", refuse)
    response = admin.put(
        f"/admin/bookings/{booking.id}/payment", json={"method": "Cash", "amount_cents": 3000}
    )
    assert response.status_code == 502
    assert "sign-in step" in response.json()["detail"]
