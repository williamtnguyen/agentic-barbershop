import time
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from agent_service.admin_api import AdminSecret, issue_token, token_is_valid
from agent_service.admin_password import hash_password, is_hash, verify
from agent_service.agents.owner_desk import owner_factory
from agent_service.app import create_app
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


def test_sign_in_needs_the_right_password(client, monkeypatch):
    waits = []
    monkeypatch.setattr("agent_service.admin_api.time.sleep", waits.append)
    assert client.post("/admin/session", json={"password": "nope"}).status_code == 401
    assert waits == [1.0]  # a wrong password slows guessing to about one try a second
    response = client.post("/admin/session", json={"password": PASSWORD})
    assert waits == [1.0]  # the right one doesn't wait
    assert response.status_code == 200
    # A short session: two hours.
    assert time.time() + 2 * 3600 - 5 < response.json()["expires_at"] <= time.time() + 2 * 3600


def test_tokens_expire_and_die_with_a_password_change():
    secret = AdminSecret(PASSWORD, hashed=False)
    token, _ = issue_token(secret, now=1_000)
    assert token_is_valid(secret, token, now=1_000 + 60)
    assert not token_is_valid(secret, token, now=1_000 + 2 * 3600 + 1)
    assert not token_is_valid(AdminSecret("a different password", False), token, now=1_060)
    assert not token_is_valid(secret, "garbage", now=1_000)


def test_the_password_is_kept_as_a_salted_slow_hash():
    first, second = hash_password(PASSWORD), hash_password(PASSWORD)
    assert first != second  # a new salt each time
    assert is_hash(first) and first.startswith("scrypt$32768$8$1$")
    assert PASSWORD not in first
    assert verify(PASSWORD, first) and verify(PASSWORD, second)
    assert not verify("correct horse batterY", first)
    assert not verify(PASSWORD, "scrypt$1$1$1$x$y") and not verify(PASSWORD, "plain")
    with pytest.raises(ValueError):
        hash_password("too short")


def test_with_a_hash_set_sign_in_checks_it_and_the_plain_password_is_ignored(fake_square, clock):
    stored = hash_password(PASSWORD)
    client = TestClient(
        create_app(
            backend=fake_square,
            clock=clock,
            admin_password="an old plain password",
            admin_password_hash=stored,
        )
    )
    assert (
        client.post("/admin/session", json={"password": "an old plain password"}).status_code == 401
    )
    token = client.post("/admin/session", json={"password": PASSWORD}).json()["token"]
    assert (
        client.get(
            "/admin/schedule?start=2026-11-19", headers={"Authorization": f"Bearer {token}"}
        ).status_code
        == 200
    )
    # A new hash (a new password) signs everyone out.
    client.app.state.get_admin_password_hash = lambda: hash_password(PASSWORD)
    assert (
        client.get(
            "/admin/schedule?start=2026-11-19", headers={"Authorization": f"Bearer {token}"}
        ).status_code
        == 401
    )


def test_sign_in_needs_the_bot_check_when_it_is_on(fake_square, clock):
    client = TestClient(
        create_app(
            backend=fake_square,
            clock=clock,
            admin_password=PASSWORD,
            turnstile_secret="secret",
            turnstile_verify=lambda secret, token, ip: token == "ok",
        )
    )
    assert client.post("/admin/session", json={"password": PASSWORD}).status_code == 428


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

    assert response.json()["payments_tracked"] is True
    days = response.json()["days"]
    assert [d["date"] for d in days] == ["2026-11-19", "2026-11-20", "2026-11-21"]
    assert days[0]["bookings"] == [
        {
            "id": fake_square.bookings[0].id,
            "reference": fake_square.bookings[0].reference,
            "start": "2026-11-19T12:00",
            "time": "12:00 PM – 12:55 PM",
            "service": "Clipper Cut",
            "client": "Sam",
            "phone": "+14085550123",
            "note": "low fade",
            "price_cents": 3000,
            "payment": None,
        }
    ]
    assert days[1]["bookings"] == days[2]["bookings"] == []


def test_schedule_limits_days(client):
    response = client.get(
        "/admin/schedule", params={"start": "2026-11-19", "days": 43}, headers=sign_in(client)
    )
    assert response.status_code == 422


def test_a_month_view_reads_square_in_pieces(client, fake_square):
    # Six weeks, more than Square's 31-day search: read in two pieces, nothing lost.
    calls = []
    real = fake_square.list_bookings

    def spy(start, end):
        calls.append((start, end))
        return real(start, end)

    fake_square.list_bookings = spy
    client.post("/bookings", json=BOOKING)  # Thu Nov 19
    response = client.get(
        "/admin/schedule", params={"start": "2026-11-01", "days": 42}, headers=sign_in(client)
    )
    days = response.json()["days"]
    assert len(days) == 42
    assert [d["date"] for d in days if d["bookings"]] == ["2026-11-19"]
    assert len(calls) == 2 and all(end - start <= timedelta(days=31) for start, end in calls)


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
    owner = owner_factory(fake_square, settings, model, clock)
    client = TestClient(
        create_app(backend=fake_square, clock=clock, owner_desk=owner, admin_password=PASSWORD)
    )

    unauthorized = client.post("/admin/chat", json={"message": "book Marcus"})
    response = client.post("/admin/chat", json={"message": "book Marcus"}, headers=sign_in(client))

    assert unauthorized.status_code == 401
    assert response.json()["reply"] == "Booked Marcus, Beard Trim, Sat 10:00 AM."
    assert model.last_tool_result()["booked"] is True
    assert fake_square.find_customer_by_phone("4085550142").given_name == "Marcus"
