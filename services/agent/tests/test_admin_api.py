import time

import pytest
from fastapi.testclient import TestClient

from agent_service.admin_api import issue_token, token_is_valid
from agent_service.agents.owner_desk import create_owner_agent
from agent_service.app import create_app
from agent_service.conversations import ConversationStore
from agent_service.settings import Settings

PASSWORD = "correct horse battery"
BOOKING = {
    "service_id": "SV_CLIPPER",
    "start": "2026-11-19T12:00",
    "phone": "4085550123",
    "first_name": "Sam",
    "note": "low fade",
}


@pytest.fixture
def client(fake_square, clock):
    return TestClient(create_app(backend=fake_square, clock=clock, admin_password=PASSWORD))


def sign_in(client) -> dict:
    token = client.post("/admin/session", json={"password": PASSWORD}).json()["token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.parametrize("password", ["", "too-short"])
def test_admin_is_off_without_a_long_password(fake_square, clock, password):
    client = TestClient(create_app(backend=fake_square, clock=clock, admin_password=password))
    response = client.post("/admin/session", json={"password": password or "x"})
    assert response.status_code == 404
    assert "ADMIN_PASSWORD" in response.json()["detail"]


def test_sign_in_needs_the_right_password(client):
    assert client.post("/admin/session", json={"password": "nope"}).status_code == 401
    response = client.post("/admin/session", json={"password": PASSWORD})
    assert response.status_code == 200
    assert response.json()["expires_at"] > time.time() + 11 * 3600


def test_tokens_expire_and_die_with_a_password_change():
    token, _ = issue_token(PASSWORD, now=1_000)
    assert token_is_valid(PASSWORD, token, now=1_000 + 60)
    assert not token_is_valid(PASSWORD, token, now=1_000 + 13 * 3600)
    assert not token_is_valid("a different password", token, now=1_000 + 60)
    assert not token_is_valid(PASSWORD, "garbage", now=1_000)


@pytest.mark.parametrize(
    "headers", [{}, {"Authorization": "Bearer 1.abc"}, {"Authorization": f"Basic {PASSWORD}"}]
)
def test_schedule_needs_a_session(client, headers):
    response = client.get("/admin/schedule", params={"start": "2026-11-19"}, headers=headers)
    assert response.status_code == 401


def test_schedule_lists_active_bookings_by_day(client, fake_square):
    client.post("/bookings", json=BOOKING)
    other = client.post(
        "/bookings",
        json=BOOKING | {"start": "2026-11-19T14:00", "phone": "4085550199", "first_name": "Jo"},
    ).json()
    client.post("/bookings/cancel", json={"phone": "4085550199", "reference": other["reference"]})

    response = client.get(
        "/admin/schedule", params={"start": "2026-11-19", "days": 3}, headers=sign_in(client)
    )

    days = response.json()["days"]
    assert [d["date"] for d in days] == ["2026-11-19", "2026-11-20", "2026-11-21"]
    assert days[0]["bookings"] == [
        {
            "reference": fake_square.bookings[0].reference,
            "start": "2026-11-19T12:00",
            "time": "12:00 PM – 12:55 PM",
            "service": "Clipper Cut",
            "client": "Sam",
            "phone": "+14085550123",
            "note": "low fade",
        }
    ]
    assert days[1]["bookings"] == days[2]["bookings"] == []


def test_schedule_limits_days(client):
    response = client.get(
        "/admin/schedule", params={"start": "2026-11-19", "days": 15}, headers=sign_in(client)
    )
    assert response.status_code == 422


def test_owner_chat_books_for_a_client(fake_square, clock, scripted_model):
    model = scripted_model(
        [
            {
                "tool": "book_for_client",
                "input": {
                    "service": "Beard Trim",
                    "start": "2026-11-21T10:00",
                    "phone": "408-555-0142",
                    "first_name": "Marcus",
                },
            },
            {"text": "Booked Marcus, Beard Trim, Sat 10:00 AM."},
        ]
    )
    settings = Settings(_env_file=None, business_name="Test Shop")
    owner = ConversationStore(lambda _: create_owner_agent(fake_square, settings, model, clock))
    client = TestClient(
        create_app(backend=fake_square, clock=clock, owner_store=owner, admin_password=PASSWORD)
    )

    unauthorized = client.post("/admin/chat", json={"message": "book Marcus"})
    response = client.post("/admin/chat", json={"message": "book Marcus"}, headers=sign_in(client))

    assert unauthorized.status_code == 401
    assert response.json()["reply"] == "Booked Marcus, Beard Trim, Sat 10:00 AM."
    assert model.last_tool_result()["booked"] is True
    assert fake_square.find_customer_by_phone("4085550142").given_name == "Marcus"
