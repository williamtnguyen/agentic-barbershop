from datetime import datetime, time, timedelta

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.appointment_texts import AppointmentTexts, TextingBackend, send_reminders
from agent_service.aws_lambda import reminder_handler
from agent_service.booking import book, cancel, reschedule
from agent_service.square.client import SquareError
from agent_service.texting import FakeTexter

from .conftest import LA, NOW

THU_NOON = datetime(2026, 11, 19, 12, 0, tzinfo=LA)
SAM = "(408) 555-0123"


@pytest.fixture
def texter():
    return FakeTexter()


@pytest.fixture
def shop(fake_square, texter):
    return TextingBackend(fake_square, texter, "Fade Studio", "https://fade.example")


def clipper(backend):
    return next(s for s in backend.list_services() if s.name == "Clipper Cut")


def consenting_client(fake_square, phone=SAM, name="Sam"):
    customer = fake_square.create_customer(phone, name)
    fake_square.record_sms_consent(customer.id, "2026-11-18T20:00Z on the booking page")
    return customer


def test_confirms_a_booking_to_a_client_who_agreed(shop, fake_square, texter, clock):
    consenting_client(fake_square)
    booking, _ = book(shop, clipper(shop), THU_NOON, SAM, now=clock)
    assert texter.sent == [
        (
            "+14085550123",
            f"Fade Studio: You're booked for Thu, Nov 19 at 12:00 PM (Clipper Cut). "
            f"Ref #{booking.reference}. Reply STOP to opt out.",
        )
    ]


def test_texts_nobody_who_didnt_agree(shop, texter, clock):
    book(shop, clipper(shop), THU_NOON, SAM, "Sam", now=clock)
    assert texter.sent == []


def test_texts_moves_and_cancellations(shop, fake_square, texter, clock):
    consenting_client(fake_square)
    booking, _ = book(shop, clipper(shop), THU_NOON, SAM, now=clock)
    reschedule(shop, SAM, booking.reference, THU_NOON + timedelta(hours=2), clock)
    cancel(shop, SAM, booking.reference, clock)
    assert [body for _, body in texter.sent[1:]] == [
        f"Fade Studio: Your Clipper Cut moved to Thu, Nov 19 at 2:00 PM. Ref #{booking.reference}.",
        "Fade Studio: Your Clipper Cut on Thu, Nov 19 at 2:00 PM is cancelled. "
        "Book again anytime: https://fade.example",
    ]


def test_a_failed_text_never_undoes_the_booking(shop, fake_square, clock, monkeypatch):
    consenting_client(fake_square)

    def down(_):
        raise SquareError("down")

    monkeypatch.setattr(fake_square, "sms_consent", down)
    booking, _ = book(shop, clipper(shop), THU_NOON, SAM, now=clock)
    assert booking in fake_square.bookings


def test_opted_out_clients_are_skipped(shop, fake_square, texter, clock):
    consenting_client(fake_square)
    texter.opted_out.add("+14085550123")
    book(shop, clipper(shop), THU_NOON, SAM, now=clock)
    assert texter.sent == []


def test_the_booking_page_texts_through_the_same_backend(shop, fake_square, texter, clock):
    client = TestClient(create_app(backend=shop, clock=clock))
    token = client.post("/bookings/code", json={"phone": SAM}).json()["token"]
    code = texter.sent[0][1].split(": ")[1][:6]
    response = client.post(
        "/bookings",
        json={
            "service_id": "SV_CLIPPER",
            "start": "2026-11-19T12:00",
            "first_name": "Sam",
            "phone": SAM,
            "sms_consent": True,
            "verification": {"code": code, "token": token},
        },
    )
    assert response.status_code == 201
    assert texter.sent[1][1].startswith("Fade Studio: You're booked for Thu, Nov 19 at 12:00 PM")


# --- reminders ----------------------------------------------------------------


def test_reminds_tomorrows_clients_who_agreed(fake_square, texter, clock):
    consenting_client(fake_square)
    consenting_client(fake_square, "(408) 555-0144", "Alex")
    fake_square.create_customer("(408) 555-0155", "Jo")  # no consent
    sams, _ = book(fake_square, clipper(fake_square), THU_NOON, SAM, now=clock)
    alexs, _ = book(
        fake_square, clipper(fake_square), THU_NOON + timedelta(hours=2), "4085550144", now=clock
    )
    book(fake_square, clipper(fake_square), THU_NOON + timedelta(hours=4), "4085550155", now=clock)
    cancel(fake_square, "4085550144", alexs.reference, clock)

    texts = AppointmentTexts(fake_square, texter, "Fade Studio", "https://fade.example")
    assert send_reminders(texts, fake_square, clock) == 1
    assert texter.sent == [
        (
            "+14085550123",
            f"Fade Studio: Reminder, your Clipper Cut is tomorrow at 12:00 PM. "
            f"Ref #{sams.reference}. Need to change it? https://fade.example",
        )
    ]


def test_reminders_go_out_only_at_the_reminder_hour(fake_square, texter, clock, monkeypatch):
    monkeypatch.setattr("agent_service.aws_lambda._settings_loaded", True)
    consenting_client(fake_square)
    book(fake_square, clipper(fake_square), THU_NOON, SAM, now=clock)
    texts = AppointmentTexts(fake_square, texter, "Fade Studio")

    at = lambda hour: lambda: datetime.combine(NOW.date(), time(hour), LA)  # noqa: E731
    assert reminder_handler({}, texts=texts, backend=fake_square, now=at(9)) == {
        "reminded": 0,
        "payment_reminders": 0,
    }
    assert reminder_handler({}, texts=texts, backend=fake_square, now=at(10)) == {
        "reminded": 1,
        "payment_reminders": 0,
    }
    assert texter.sent[0][1].endswith("Need to change it? Reply here.")
