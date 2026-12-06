from datetime import date, datetime, time, timedelta

import pytest
from fastapi.testclient import TestClient

from agent_service import verification
from agent_service.app import create_app
from agent_service.appointment_texts import TextingBackend
from agent_service.booking import book, cancel, reschedule
from agent_service.square.fake import FakeSquareGateway
from agent_service.texting import FakeTexter
from agent_service.waitlist import full_days, opening_text

from .conftest import LA, NOW

KEY = b"k" * 32
THU = date(2026, 11, 19)
SAT = date(2026, 11, 21)
THU_NOON = datetime(2026, 11, 19, 12, 0, tzinfo=LA)


def service(backend, name):
    return next(s for s in backend.list_services() if s.name == name)


def fill(backend, day_start, hours):
    beard = service(backend, "Beard Trim")
    for slot in backend.find_availability(beard, day_start, day_start + timedelta(hours=hours)):
        backend.create_booking(slot, "CU_OTHER")


@pytest.fixture
def texter():
    return FakeTexter()


@pytest.fixture
def shop(fake_square, texter, clock):
    return TextingBackend(fake_square, texter, "Test Shop", "https://shop.example", clock=clock)


def test_full_days_are_open_days_that_got_booked_up(fake_square, clock):
    fill(fake_square, THU_NOON, 7)
    days = full_days(fake_square, service(fake_square, "Beard Trim"), clock, days=7)
    # Thursday is full; Saturday has room; the other days the shop is closed.
    assert days == [THU]


def test_a_day_with_no_times_and_no_bookings_is_closed_not_full(clock):
    # Saturday is an open weekday, but its hours are too short for any service: like a day
    # blocked off in Square, or past how far ahead clients may book.
    shop = FakeSquareGateway(
        LA, hours={3: [(time(12, 0), time(19, 0))], 5: [(time(10, 0), time(10, 10))]}, clock=clock
    )
    assert full_days(shop, service(shop, "Beard Trim"), clock, days=7) == []
    fill(shop, THU_NOON, 7)
    assert full_days(shop, service(shop, "Beard Trim"), clock, days=7) == [THU]


def test_full_days_stay_inside_the_window(fake_square, clock):
    fill(fake_square, THU_NOON, 7)
    assert full_days(fake_square, service(fake_square, "Beard Trim"), clock, days=1) == []


def test_a_cancellation_texts_whoever_waits_on_that_day(shop, fake_square, texter, clock):
    waiting = fake_square.create_customer("4085550144", "Alex")
    fake_square.set_waitlist_day(waiting.id, THU)
    fake_square.set_waitlist_day(fake_square.create_customer("4085550155", "Jo").id, SAT)

    booking, sam = book(
        shop, service(shop, "Clipper Cut"), THU_NOON, "4085550123", "Sam", now=clock
    )
    fake_square.set_waitlist_day(sam.id, THU)  # the client who cancels isn't told
    texter.sent.clear()
    cancel(shop, "4085550123", booking.reference, clock)

    assert texter.sent == [
        (
            "+14085550144",
            "Test Shop: A spot just opened on Thu, Nov 19 at 12:00 PM. First to book gets it. "
            "Book it: https://shop.example Reply STOP to opt out.",
        )
    ]


def test_moving_away_frees_the_old_time(shop, fake_square, texter, clock):
    fake_square.set_waitlist_day(fake_square.create_customer("4085550144", "Alex").id, THU)
    booking, _ = book(shop, service(shop, "Clipper Cut"), THU_NOON, "4085550123", "Sam", now=clock)
    texter.sent.clear()
    reschedule(
        shop, "4085550123", booking.reference, datetime(2026, 11, 21, 10, 0, tzinfo=LA), clock
    )
    assert [to for to, body in texter.sent if "just opened" in body] == ["+14085550144"]


def test_booking_the_day_you_waited_on_takes_you_off(shop, fake_square, clock):
    alex = fake_square.create_customer("4085550144", "Alex")
    fake_square.set_waitlist_day(alex.id, THU)
    book(shop, service(shop, "Beard Trim"), THU_NOON, "4085550144", now=clock)
    assert fake_square.waitlist_day(alex.id) is None


def test_past_openings_text_nobody(fake_square, texter, clock):
    late = TextingBackend(fake_square, texter, "Test Shop", clock=lambda: NOW + timedelta(days=5))
    fake_square.set_waitlist_day(fake_square.create_customer("4085550144", "Alex").id, THU)
    booking, _ = book(late, service(late, "Clipper Cut"), THU_NOON, "4085550123", "Sam", now=clock)
    late._inner.cancel_booking(booking)  # cancelled straight in Square: no opening text
    late._freed(booking.start_at, None)
    assert not [b for _, b in texter.sent if "just opened" in b]


def test_opening_text_without_a_site():
    text = opening_text("Test Shop", THU_NOON)
    assert text.endswith("First to book gets it. Reply STOP to opt out.")


# --- the API ------------------------------------------------------------------


@pytest.fixture
def client(shop, clock):
    return TestClient(create_app(backend=shop, clock=clock, verification_key_bytes=KEY))


def code_for(phone):
    code, token = verification.issue(KEY, phone, NOW)
    return {"code": code, "token": token}


def test_the_form_gets_full_days_while_texting_is_on(client, fake_square, clock):
    fill(fake_square, THU_NOON, 7)
    body = client.get("/waitlist/days", params={"service_id": "SV_BEARD"}).json()
    assert body["available"] is True
    assert {"date": "2026-11-19", "label": "Thu, Nov 19"} in body["days"]
    plain = TestClient(create_app(backend=fake_square, clock=clock))
    assert plain.get("/waitlist/days", params={"service_id": "SV_BEARD"}).json() == {
        "available": False,
        "days": [],
    }


def test_joining_needs_the_texted_code(client, fake_square):
    join = {"phone": "(408) 555-0144", "day": "2026-11-19", "first_name": "Alex"}
    assert client.post("/waitlist", json=join).status_code == 403
    bad = {**join, "verification": {"code": "000000", "token": code_for("4085550144")["token"]}}
    assert client.post("/waitlist", json=bad).status_code == 400

    response = client.post("/waitlist", json={**join, "verification": code_for("4085550144")})
    assert response.status_code == 201
    assert response.json() == {"date": "2026-11-19", "label": "Thu, Nov 19"}
    alex = fake_square.find_customer_by_phone("4085550144")
    assert fake_square.waitlist_day(alex.id) == THU


def test_a_new_client_needs_a_first_name(client):
    join = {"phone": "4085550199", "day": "2026-11-19", "verification": code_for("4085550199")}
    response = client.post("/waitlist", json=join)
    assert response.status_code == 422
    assert "first name" in response.json()["detail"]


def test_no_waitlist_without_texting(fake_square, clock):
    plain = TestClient(create_app(backend=fake_square, clock=clock))
    response = plain.post("/waitlist", json={"phone": "4085550144", "day": "2026-11-19"})
    assert response.status_code == 409
