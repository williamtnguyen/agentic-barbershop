from datetime import date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.payments import UnpaidPolicy, mark_paid
from agent_service.square.fake import TEAM_MEMBER
from agent_service.square.models import Slot
from agent_service.visits import history, issue_session, session_phone

from .conftest import LA, NOW

SAM = "(408) 555-0123"
KEY = b"k" * 32
POLICY = UnpaidPolicy(allowed=2, since=date(2026, 10, 1), handles="Venmo", contact="DM us")


def visit(square, start, profile_id, note=None, service_id="SV_CLIPPER"):
    """A booking at any time, past ones included (the fake doesn't check opening hours)."""
    service = next(s for s in square.list_services() if s.variation_id == service_id)
    slot = Slot(
        start_at=start,
        team_member_id=TEAM_MEMBER,
        service_variation_id=service.variation_id,
        service_variation_version=service.variation_version,
        duration_minutes=service.duration_minutes,
    )
    return square.create_booking(slot, profile_id, note)


@pytest.fixture
def sam(fake_square):
    """Sam: a year of cuts across two profiles, one cancelled, and one coming up."""
    first = fake_square.add_profile(SAM, "Sam", "sam@work.example")
    second = fake_square.add_profile(SAM, "Sammy", "sam@home.example")
    bookings = {
        "old": visit(fake_square, datetime(2026, 3, 5, 12, tzinfo=LA), first.id, "2 on the sides"),
        "too_old": visit(fake_square, NOW - timedelta(days=400), first.id),
        "oct": visit(fake_square, datetime(2026, 10, 15, 12, tzinfo=LA), second.id),
        "nov": visit(fake_square, datetime(2026, 11, 12, 12, tzinfo=LA), first.id, "low fade"),
        "next": visit(fake_square, datetime(2026, 11, 19, 12, tzinfo=LA), first.id),
    }
    cancelled = visit(fake_square, datetime(2026, 11, 5, 12, tzinfo=LA), first.id)
    fake_square.cancel_booking(cancelled)
    mark_paid(fake_square, bookings["oct"], "Venmo", 3000, lambda: NOW)
    return bookings


@pytest.fixture
def client(fake_square, clock):
    app = create_app(
        backend=fake_square, clock=clock, verification_key_bytes=KEY, unpaid_policy=POLICY
    )
    return TestClient(app)


def test_history_reads_a_year_from_every_profile(fake_square, clock, sam):
    found = history(fake_square, SAM, clock)
    assert [b.id for b in found.upcoming] == [sam["next"].id]
    assert [b.id for b in found.past] == [sam["nov"].id, sam["oct"].id, sam["old"].id]
    assert found.main.given_name == "Sam"
    assert found.has_past_reference(f"#{sam['oct'].reference.lower()}")
    assert not found.has_past_reference(sam["too_old"].reference)  # over a year ago
    assert not found.has_past_reference(sam["next"].reference)  # not had yet


def test_signs_in_with_a_past_visits_reference_and_lists_visits(client, sam):
    response = client.post(
        "/visits/session", json={"phone": SAM, "reference": sam["old"].reference}
    )
    assert response.status_code == 200
    body = response.json()
    assert body["expires_in"] == 30 * 24 * 3600
    visits = body["visits"]
    assert visits["first_name"] == "Sam"
    assert visits["visits_this_year"] == 3
    assert visits["upcoming"] == [
        {
            "reference": sam["next"].reference,
            "service_id": "SV_CLIPPER",
            "service": "Clipper Cut",
            "start": "2026-11-19T12:00",
            "when": "Thursday, November 19 at 12:00 PM",
        }
    ]
    assert [(v["date"], v["note"], v["paid"]) for v in visits["past"]] == [
        ("2026-11-12", "low fade", False),
        ("2026-10-15", None, True),
        ("2026-03-05", "2 on the sides", None),  # before payments were tracked
    ]

    again = client.get("/visits", headers={"X-Visits-Session": body["token"]})
    assert again.status_code == 200
    assert again.json() == visits


def test_a_phone_number_alone_isnt_enough(client, sam):
    # An upcoming booking's reference doesn't count: anyone can book with someone's number.
    for reference in ("ZZZZZZ", sam["too_old"].reference, sam["next"].reference):
        response = client.post("/visits/session", json={"phone": SAM, "reference": reference})
        assert response.status_code == 401
        assert "ask us for a sign-in link" in response.json()["detail"]
    # Someone else's reference with this number doesn't work either.
    other = client.post(
        "/visits/session", json={"phone": "(408) 555-0199", "reference": sam["nov"].reference}
    )
    assert other.status_code == 401


def test_visits_need_a_valid_session(client, sam):
    assert client.get("/visits").status_code == 401
    forged = issue_session(b"another key" * 3, SAM, NOW)
    response = client.get("/visits", headers={"X-Visits-Session": forged})
    assert response.status_code == 401
    assert response.json()["detail"].startswith("You're signed out")


def test_sessions_expire_after_30_days():
    token = issue_session(KEY, SAM, NOW)
    assert session_phone(KEY, token, NOW + timedelta(days=29)) == "+14085550123"
    assert session_phone(KEY, token, NOW + timedelta(days=31)) is None
    assert session_phone(KEY, token.replace("+14085550123", "+14085550199"), NOW) is None
    assert session_phone(KEY, "garbage", NOW) is None


def test_the_owner_makes_a_sign_in_link_for_a_client(fake_square, clock, sam):
    app = create_app(
        backend=fake_square,
        clock=clock,
        verification_key_bytes=KEY,
        unpaid_policy=POLICY,
        admin_password="correct horse battery",
    )
    client = TestClient(app)
    assert client.post("/admin/visits-link", json={"phone": SAM}).status_code == 401

    owner = client.post("/admin/session", json={"password": "correct horse battery"}).json()
    response = client.post(
        "/admin/visits-link",
        json={"phone": SAM},
        headers={"Authorization": f"Bearer {owner['token']}"},
    )
    assert response.status_code == 200
    token = response.json()["token"]
    assert session_phone(KEY, token, NOW) == "+14085550123"
    visits = client.get("/visits", headers={"X-Visits-Session": token}).json()
    assert visits["first_name"] == "Sam"
