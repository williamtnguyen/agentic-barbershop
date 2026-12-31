import logging
from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.booking import book
from agent_service.payments import mark_paid
from agent_service.square.client import SquareError
from agent_service.square.fake import FakeSquareGateway
from agent_service.texting import AwsTexter, FakeTexter

from .conftest import LA

PASSWORD = "correct horse battery"
THU_NOON = datetime(2026, 11, 19, 12, 0, tzinfo=LA)
SAM = "(408) 555-0123"
ALEX = "(408) 555-0199"
VENMO = {"method": "Venmo", "amount_cents": 3000, "transaction_id": "4321987650001"}


class Clock:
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
def app(square, clock):
    return create_app(backend=square, clock=clock, admin_password=PASSWORD)


@pytest.fixture
def admin(app):
    client = TestClient(app)
    token = client.post("/admin/session", json={"password": PASSWORD}).json()["token"]
    client.headers["Authorization"] = f"Bearer {token}"
    return client


@pytest.fixture
def key(admin):
    return admin.post("/admin/payments-api-key").json()["key"]


@pytest.fixture
def api(app, key):
    client = TestClient(app)
    client.headers["Authorization"] = f"Bearer {key}"
    return client


def booked(square, clock, phone=SAM, name="Sam", start=THU_NOON):
    square.create_customer(phone, name)
    service = next(s for s in square.list_services() if s.name == "Clipper Cut")
    booking, _ = book(square, service, start, phone, now=clock)
    return booking


def url(booking):
    return f"/reconcile/appointments/{booking.id}/payment"


def test_lists_past_unpaid_appointments_without_contact_details(api, square, clock):
    sam = booked(square, clock)
    alex = booked(square, clock, ALEX, "Alex", THU_NOON + timedelta(hours=2))
    later = booked(square, clock, start=THU_NOON + timedelta(days=7))
    clock.now = THU_NOON + timedelta(hours=3)
    mark_paid(square, square.get_booking(alex.id), "Cash", 3000, clock)

    body = api.get("/reconcile/unpaid").json()

    assert body["timezone"] == "America/Los_Angeles"
    assert body["appointments"] == [
        {
            "id": sam.id,
            "reference": f"#{sam.reference}",
            "client": "Sam",
            "start": "2026-11-19T12:00",
            "service": "Clipper Cut",
            "price_cents": 3000,
        }
    ]
    assert later.id not in str(body) and "555" not in str(body)


def test_marks_paid_once_however_often_it_is_asked(api, square, clock):
    booking = booked(square, clock)
    clock.now = THU_NOON + timedelta(hours=1)

    first = api.put(url(booking), json=VENMO)
    again = api.put(url(booking), json=VENMO)

    assert first.status_code == again.status_code == 200
    assert first.json()["recorded"] is True and again.json()["recorded"] is False
    assert first.json()["transaction_id"] == "4321987650001"
    assert again.json()["payment_id"] == first.json()["payment_id"]
    assert len(square.payments) == 1
    assert square.payments[0].method == "Venmo"
    assert "4321987650001" in square.payments[0].note
    assert api.get("/reconcile/unpaid").json()["appointments"] == []


def test_a_retry_square_already_took_records_nothing_new(api, square, clock):
    """Two requests at once both get past the paid check: Square's idempotency key holds."""
    booking = booked(square, clock)
    clock.now = THU_NOON + timedelta(hours=1)
    real = square.list_payments
    square.list_payments = lambda start, end: []  # neither request sees the other's payment
    api.put(url(booking), json=VENMO)
    api.put(url(booking), json=VENMO)
    square.list_payments = real
    assert len(square.payments) == 1


def test_an_appointment_paid_another_way_isnt_paid_twice(api, square, clock):
    booking = booked(square, clock)
    clock.now = THU_NOON + timedelta(hours=1)
    square.take_card_payment(booking.customer_id, 3300)

    response = api.put(url(booking), json=VENMO)

    assert response.status_code == 409
    assert "Already paid (Card" in response.json()["detail"]
    assert len(square.payments) == 1


def test_one_transaction_pays_one_appointment_unless_allowed(api, square, clock):
    sam = booked(square, clock)
    alex = booked(square, clock, ALEX, "Alex", THU_NOON + timedelta(hours=1))
    clock.now = THU_NOON + timedelta(hours=2)
    assert api.put(url(sam), json=VENMO).status_code == 200

    refused = api.put(url(alex), json=VENMO)
    assert refused.status_code == 409
    assert sam.id in refused.json()["detail"]
    assert len(square.payments) == 1

    shared = api.put(url(alex), json={**VENMO, "allow_shared": True})
    assert shared.status_code == 200
    assert len(square.payments) == 2


def test_undo_takes_back_the_mark_and_it_can_be_made_again(api, square, clock):
    booking = booked(square, clock)
    clock.now = THU_NOON + timedelta(hours=1)
    api.put(url(booking), json=VENMO)

    assert api.delete(url(booking)).status_code == 204
    assert square.payments[0].refunded_cents == 3000
    assert [a["id"] for a in api.get("/reconcile/unpaid").json()["appointments"]] == [booking.id]
    assert api.delete(url(booking)).status_code == 204  # nothing left to undo

    again = api.put(url(booking), json=VENMO)
    assert again.json()["recorded"] is True
    assert again.json()["payment_id"] != square.payments[0].id
    # The undone payment doesn't count as the transaction paying another appointment.
    assert len([p for p in square.payments if p.counts]) == 1


def test_undo_leaves_payments_it_didnt_make(api, admin, square, clock):
    booking = booked(square, clock)
    clock.now = THU_NOON + timedelta(hours=1)
    admin.put(
        f"/admin/bookings/{booking.id}/payment", json={"method": "Cash", "amount_cents": 3000}
    )

    response = api.delete(url(booking))

    assert response.status_code == 409
    assert square.payments[0].refunded_cents == 0


def test_checks_the_request(api, square, clock):
    booking = booked(square, clock)
    for bad in (
        {**VENMO, "method": "PayPal"},
        {**VENMO, "method": "Other"},
        {**VENMO, "amount_cents": 0},
        {**VENMO, "transaction_id": ""},
        {**VENMO, "transaction_id": "has spaces"},
        {"method": "Venmo", "amount_cents": 3000},
    ):
        assert api.put(url(booking), json=bad).status_code == 422, bad
    assert api.put("/reconcile/appointments/nope/payment", json=VENMO).status_code == 404
    assert api.get("/reconcile/unpaid", params={"days": 500}).status_code == 422
    assert square.payments == []


def test_takes_its_own_key_only(app, api, admin, square, clock):
    booking = booked(square, clock)
    admin_token = admin.headers["Authorization"]
    plain = TestClient(app)

    assert plain.get("/reconcile/unpaid").status_code == 401
    assert plain.get("/reconcile/unpaid", headers={"Authorization": admin_token}).status_code == 401
    assert (
        plain.put(url(booking), json=VENMO, headers={"Authorization": admin_token}).status_code
        == 401
    )
    # ...and the key opens nothing else.
    for path in ("/admin/schedule", "/admin/payments-api-key"):
        assert api.get(path).status_code == 401
    assert api.post("/admin/payments-api-key").status_code == 401
    assert api.put(f"/admin/bookings/{booking.id}/payment", json=VENMO).status_code == 401


def test_the_owner_revokes_or_replaces_the_key(app, admin, key, api):
    info = admin.get("/admin/payments-api-key").json()
    assert info["active"] is True and info["hint"] == key[-4:]
    assert "key" not in info
    stored = app.state.get_payments_key_store().load()
    assert key not in str(stored)  # only the hash is kept

    new = admin.post("/admin/payments-api-key").json()["key"]
    assert new != key
    assert api.get("/reconcile/unpaid").status_code == 401  # the old key stopped at once
    api.headers["Authorization"] = f"Bearer {new}"
    assert api.get("/reconcile/unpaid").status_code == 200

    assert admin.delete("/admin/payments-api-key").json() == {
        "active": False,
        "hint": None,
        "created": None,
    }
    assert api.get("/reconcile/unpaid").status_code == 401


def test_rate_limits_calls_and_wrong_keys(app, api, clock):
    for _ in range(30):
        assert api.get("/reconcile/unpaid").status_code == 200
    assert api.get("/reconcile/unpaid").status_code == 429
    clock.now += timedelta(minutes=1)
    assert api.get("/reconcile/unpaid").status_code == 200

    guesser = TestClient(app, headers={"Authorization": "Bearer shop_pay_guess"})
    codes = [guesser.get("/reconcile/unpaid").status_code for _ in range(11)]
    assert codes == [401] * 10 + [429]


def test_logs_every_change_and_texts_nobody(api, square, clock, caplog, monkeypatch):
    booking = booked(square, clock)
    clock.now = THU_NOON + timedelta(hours=1)
    sent = []
    for texter in (AwsTexter, FakeTexter):  # nothing here should text a client
        monkeypatch.setattr(texter, "send", lambda self, to, body: sent.append(to) or True)

    with caplog.at_level(logging.INFO, logger="agent_service.payments_api"):
        api.put(url(booking), json=VENMO)
        api.put(url(booking), json=VENMO)  # no change, no line
        api.delete(url(booking))

    audit = [r.getMessage() for r in caplog.records if "payments-api-audit" in r.getMessage()]
    assert len(audit) == 2
    assert '"action": "marked paid"' in audit[0] and booking.id in audit[0]
    assert "4321987650001" in audit[0]
    assert '"action": "undid mark"' in audit[1]
    assert sent == []


def test_says_when_square_is_down(api, square, clock, monkeypatch):
    booking = booked(square, clock)
    clock.now = THU_NOON + timedelta(hours=1)

    def down(*_):
        raise SquareError("no")

    monkeypatch.setattr(square, "list_payments", down)
    assert api.get("/reconcile/unpaid").status_code == 502
    assert api.put(url(booking), json=VENMO).status_code == 502
    assert api.delete(url(booking)).status_code == 502
