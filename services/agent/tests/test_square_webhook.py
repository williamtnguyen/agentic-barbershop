import json
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.appointment_texts import TextingBackend
from agent_service.booking import book, cancel
from agent_service.square_webhook import signature, webhook_url
from agent_service.texting import FakeTexter

from .conftest import NOW
from .test_waitlist import THU, THU_NOON, service

KEY = "sig-key"
URL = webhook_url("https://shop.example/")


@pytest.fixture
def texter():
    return FakeTexter()


@pytest.fixture
def shop(fake_square, texter, clock):
    return TextingBackend(
        fake_square,
        texter,
        "Test Shop",
        "https://shop.example",
        clock=clock,
        cancellations_by_webhook=True,
    )


@pytest.fixture
def client(shop, clock):
    return TestClient(create_app(backend=shop, clock=clock, square_webhook=(KEY, URL)))


def event(booking, status="CANCELLED_BY_SELLER", created_at=NOW):
    raw = booking.model_dump(mode="json", exclude_none=True)
    return {
        "type": "booking.updated",
        "event_id": "ev-1",
        "created_at": created_at.isoformat(),
        "data": {
            "type": "booking",
            "id": booking.id,
            "object": {
                "booking": {
                    **{k: v for k, v in raw.items() if k in {"id", "version", "customer_id"}},
                    "status": status,
                    "start_at": raw["start_at"],
                    "appointment_segments": [
                        {
                            "service_variation_id": booking.service_variation_id,
                            "duration_minutes": booking.duration_minutes,
                        }
                    ],
                }
            },
        },
    }


def post(client, body, key=KEY):
    raw = json.dumps(body).encode()
    return client.post(
        "/square/webhook",
        content=raw,
        headers={"x-square-hmacsha256-signature": signature(key, URL, raw)},
    )


@pytest.fixture
def booked(shop, fake_square, texter, clock):
    """Sam is booked on Thursday with texts on; Alex waits on Thursday."""
    booking, sam = book(
        shop,
        service(shop, "Clipper Cut"),
        THU_NOON,
        "4085550123",
        "Sam",
        now=clock,
        sms_consent="web form",
    )
    alex = fake_square.create_customer("4085550144", "Alex")
    fake_square.set_waitlist_day(alex.id, THU)
    texter.sent.clear()
    return booking


def test_a_cancellation_in_the_square_app_texts_the_client_and_the_waitlist(
    client, booked, fake_square, texter
):
    fake_square.cancel_booking(booked)  # as if done in the Square app
    response = post(client, event(booked))
    assert response.status_code == 200
    assert response.json() == {"result": "announced"}
    assert [to for to, _ in texter.sent] == ["+14085550123", "+14085550144"]
    assert "is cancelled" in texter.sent[0][1]
    assert "A spot just opened on Thu, Nov 19 at 12:00 PM" in texter.sent[1][1]


def test_with_the_webhook_on_a_site_cancellation_is_announced_once(
    client, booked, shop, texter, clock
):
    cancel(shop, "4085550123", booked.reference, clock)
    assert texter.sent == []  # left to the webhook
    post(client, event(booked, status="CANCELLED_BY_CUSTOMER"))
    assert len(texter.sent) == 2


def test_rejects_a_bad_signature(client, booked, texter):
    assert post(client, event(booked), key="wrong").status_code == 403
    assert texter.sent == []


def test_ignores_other_changes_and_stale_retries(client, booked, texter):
    assert post(client, event(booked, status="ACCEPTED")).json() == {"result": "ignored"}
    old = event(booked, created_at=NOW - timedelta(hours=2))
    assert post(client, old).json() == {"result": "ignored"}
    assert post(client, {"type": "customer.updated", "data": {}}).json() == {"result": "ignored"}
    assert texter.sent == []


def test_is_off_until_the_signature_key_is_set(shop, clock, booked):
    app = create_app(backend=shop, clock=clock, square_webhook=("", URL))
    assert TestClient(app).post("/square/webhook", content=b"{}").status_code == 404


def test_without_the_webhook_cancelling_here_announces_it(fake_square, texter, clock):
    shop = TextingBackend(fake_square, texter, "Test Shop", clock=clock)
    booking, _ = book(
        shop,
        service(shop, "Clipper Cut"),
        THU_NOON,
        "4085550123",
        "Sam",
        now=clock,
        sms_consent="web form",
    )
    texter.sent.clear()
    cancel(shop, "4085550123", booking.reference, clock)
    assert "is cancelled" in texter.sent[0][1]


def test_the_webhook_url_is_the_site_plus_the_api_path():
    assert URL == "https://shop.example/api/square/webhook"
    assert webhook_url("") == ""
