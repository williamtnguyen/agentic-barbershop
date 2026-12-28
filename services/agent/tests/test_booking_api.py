from datetime import UTC, datetime, time

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.square import SquareError

BOOKING = {
    "service_id": "SV_CLIPPER",
    "start": "2026-11-19T12:00",
    "phone": "(408) 555-0123",
    "first_name": "Sam",
}


@pytest.fixture
def client(fake_square, clock):
    return TestClient(create_app(backend=fake_square, clock=clock))


def test_lists_services(client):
    services = client.get("/services").json()
    assert [s["id"] for s in services] == ["SV_FULL", "SV_CLIPPER", "SV_BEARD"]
    assert services[1] == {
        "id": "SV_CLIPPER",
        "name": "Clipper Cut",
        "minutes": 55,
        "price": "$30.00",
        "description": "Clippers only, with a straight razor line-up.",
    }


def test_lists_services_priciest_first(fake_square, clock):
    full, clipper, beard = fake_square.services
    no_price = beard.model_copy(update={"variation_id": "SV_ASK", "price_cents": None})
    fake_square.services = [beard, no_price, clipper, full]
    client = TestClient(create_app(backend=fake_square, clock=clock))
    ids = [s["id"] for s in client.get("/services").json()]
    assert ids == ["SV_FULL", "SV_CLIPPER", "SV_BEARD", "SV_ASK"]


def test_records_text_consent_on_the_client(client, fake_square):
    client.post("/bookings", json={**BOOKING, "sms_consent": True})
    customer = fake_square.find_customer_by_phone(BOOKING["phone"])
    # NOW is noon Pacific, 8 PM UTC.
    assert fake_square.consents == {customer.id: "2026-11-18T20:00Z on the booking page"}


def test_no_consent_recorded_unless_ticked(client, fake_square):
    client.post("/bookings", json=BOOKING)
    assert fake_square.consents == {}


def test_booking_stands_when_consent_cant_be_recorded(client, fake_square, monkeypatch):
    def fail(*_):
        raise SquareError("down")

    monkeypatch.setattr(fake_square, "record_sms_consent", fail)
    response = client.post("/bookings", json={**BOOKING, "sms_consent": True})
    assert response.status_code == 201


def test_next_openings_per_service(client):
    # Today is Wed Nov 18 at noon; the shop opens Thu 12-7 and Sat 10-4.
    body = client.get("/availability/next").json()
    assert [o["service_id"] for o in body] == ["SV_FULL", "SV_CLIPPER", "SV_BEARD"]
    clipper = body[1]
    assert clipper["start"] == "2026-11-19T12:00"
    assert clipper["label"] == "Tomorrow, 12:00 PM"
    # 55 min back to back: Thu 12:00-6:30 fits 7 (every hour from 12:00), Sat 10:00-4:00 fits 6.
    assert clipper["openings_this_week"] == 13


def test_next_opening_skips_booked_time(client):
    client.post("/bookings", json=BOOKING)  # Thu 12:00, clipper cut
    clipper = client.get("/availability/next").json()[1]
    assert clipper["start"] == "2026-11-19T13:00"
    assert clipper["openings_this_week"] == 12


def test_next_opening_past_a_full_week(fake_square, clock):
    # Wednesday mornings only: today's has passed, so the next is a week out.
    fake_square.hours = {2: [(time(8, 0), time(11, 0))]}
    client = TestClient(create_app(backend=fake_square, clock=clock))
    beard = client.get("/availability/next").json()[2]
    assert beard == {
        "service_id": "SV_BEARD",
        "start": "2026-11-25T08:00",
        "label": "Wed, Nov 25, 8:00 AM",
        "openings_this_week": 0,
    }


def test_no_opening_for_a_month(fake_square, clock):
    fake_square.hours = {}
    client = TestClient(create_app(backend=fake_square, clock=clock))
    assert client.get("/availability/next").json()[0] == {
        "service_id": "SV_FULL",
        "start": None,
        "label": None,
        "openings_this_week": 0,
    }


def test_open_days_in_a_month(client):
    response = client.get(
        "/availability/days", params={"service_id": "SV_CLIPPER", "month": "2026-11"}
    )
    days = response.json()["days"]
    # Today is Wed Nov 18; the shop opens Thursdays and Saturdays.
    assert days == ["2026-11-19", "2026-11-21", "2026-11-26", "2026-11-28"]


def test_open_days_for_a_past_month_is_empty(client):
    response = client.get(
        "/availability/days", params={"service_id": "SV_CLIPPER", "month": "2026-10"}
    )
    assert response.json()["days"] == []


def test_open_times_on_a_day(client):
    body = client.get(
        "/availability", params={"service_id": "SV_BEARD", "date": "2026-11-21"}
    ).json()
    assert body["slots"][0] == {"start": "2026-11-21T10:00", "label": "10:00 AM"}
    assert body["slots"][-1] == {"start": "2026-11-21T15:30", "label": "3:30 PM"}


def test_closed_day_has_no_times(client):
    body = client.get(
        "/availability", params={"service_id": "SV_BEARD", "date": "2026-11-20"}
    ).json()
    assert body["slots"] == []


def test_books_and_removes_the_time(client, fake_square):
    response = client.post("/bookings", json=BOOKING | {"note": "  low fade  "})

    assert response.status_code == 201
    reference = fake_square.bookings[0].reference
    assert response.json() == {
        "booking_id": fake_square.bookings[0].id,
        "reference": reference,
        "service": "Clipper Cut",
        "start": "2026-11-19T12:00",
        "when": "Thursday, November 19 at 12:00 PM",
        "client": "Sam",
        "heads_up": None,
    }
    assert fake_square.bookings[0].start_at == datetime(2026, 11, 19, 20, 0, tzinfo=UTC)
    assert fake_square.find_customer_by_phone("4085550123").given_name == "Sam"
    times = client.get("/availability", params={"service_id": "SV_CLIPPER", "date": "2026-11-19"})
    assert times.json()["slots"][0]["start"] == "2026-11-19T13:00"


def test_a_taken_time_returns_409(client):
    client.post("/bookings", json=BOOKING)
    response = client.post("/bookings", json=BOOKING | {"phone": "4085550199", "first_name": "Jo"})
    assert response.status_code == 409
    assert "just taken" in response.json()["detail"]


@pytest.mark.parametrize(
    ("change", "status"),
    [
        ({"phone": "555"}, 422),
        ({"first_name": ""}, 422),
        ({"start": "tomorrow at noon"}, 422),
        ({"start": "2026-11-20T12:00"}, 409),  # closed day
        ({"service_id": "SV_PERM"}, 404),
    ],
)
def test_bad_bookings_are_rejected(client, fake_square, change, status):
    assert client.post("/bookings", json=BOOKING | change).status_code == status
    assert fake_square.bookings == []


def test_square_failure_returns_502(clock):
    class DownSquare:
        def list_services(self):
            raise SquareError("timeout")

    client = TestClient(create_app(backend=DownSquare(), clock=clock))
    response = client.get("/services")
    assert response.status_code == 502
    assert "unavailable" in response.json()["detail"]


def test_calendar_and_chat_share_one_backend(fake_square, clock, monkeypatch):
    seen = {}

    def fake_factory(backend, settings, model, key):
        seen["backend"] = backend
        return lambda messages, context: None

    # The app imports the agents on first use (so other requests start faster): patch them there.
    monkeypatch.setattr("agent_service.agents.front_desk.front_desk_factory", fake_factory)
    monkeypatch.setattr("agent_service.app.build_model", lambda *_: None)
    TestClient(create_app(backend=fake_square, clock=clock)).post("/chat", json={"message": "hi"})

    assert seen["backend"] is fake_square


# --- managing a booking -------------------------------------------------------


@pytest.fixture
def reference(client):
    return client.post("/bookings", json=BOOKING).json()["reference"]


def test_looks_up_a_booking_by_phone_and_reference(client, reference):
    response = client.post(
        "/bookings/lookup", json={"phone": "408 555 0123", "reference": f"#{reference.lower()}"}
    )
    assert response.status_code == 200
    assert response.json() == {
        "reference": reference,
        "service_id": "SV_CLIPPER",
        "service": "Clipper Cut",
        "start": "2026-11-19T12:00",
        "when": "Thursday, November 19 at 12:00 PM",
        "status": "booked",
    }


@pytest.mark.parametrize("path", ["/bookings/lookup", "/bookings/cancel"])
def test_wrong_phone_or_reference_is_404(client, reference, path):
    for body in (
        {"phone": "4085550199", "reference": reference},
        {"phone": "4085550123", "reference": "ZZZZZZ"},
    ):
        response = client.post(path, json=body)
        assert response.status_code == 404
        assert "couldn't find" in response.json()["detail"]


def test_cancel(client, reference, fake_square):
    response = client.post("/bookings/cancel", json={"phone": "4085550123", "reference": reference})

    assert response.json()["status"] == "cancelled"
    assert not fake_square.bookings[0].is_active
    again = client.post("/bookings/cancel", json={"phone": "4085550123", "reference": reference})
    assert again.status_code == 404


def test_reschedule(client, reference):
    response = client.post(
        "/bookings/reschedule",
        json={"phone": "4085550123", "reference": reference, "start": "2026-11-21T10:00"},
    )

    assert response.status_code == 200
    assert response.json()["when"] == "Saturday, November 21 at 10:00 AM"
    times = client.get("/availability", params={"service_id": "SV_CLIPPER", "date": "2026-11-19"})
    assert times.json()["slots"][0]["start"] == "2026-11-19T12:00"


@pytest.mark.parametrize(
    ("start", "status"),
    [("2026-11-20T12:00", 409), ("2026-11-19T12:00", 409), ("soon", 422)],
)
def test_reschedule_errors(client, reference, start, status):
    body = {"phone": "4085550123", "reference": reference, "start": start}
    assert client.post("/bookings/reschedule", json=body).status_code == status


def test_square_refusing_a_change_is_409_with_a_next_step(clock, fake_square):
    class StrictSquare(type(fake_square)):
        def cancel_booking(self, booking):
            raise SquareError("Cancellation window has passed.", rejected=True)

    strict = StrictSquare(fake_square.tz, clock=clock)
    client = TestClient(create_app(backend=strict, clock=clock))
    reference = client.post("/bookings", json=BOOKING).json()["reference"]

    response = client.post("/bookings/cancel", json={"phone": "4085550123", "reference": reference})

    assert response.status_code == 409
    assert "Text or call the shop" in response.json()["detail"]
