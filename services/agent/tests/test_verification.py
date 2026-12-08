from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from agent_service import verification
from agent_service.app import create_app
from agent_service.appointment_texts import TextingBackend
from agent_service.texting import FakeTexter

from .conftest import NOW

KEY = b"k" * 32
SAM = "(408) 555-0123"
BOOKING = {
    "service_id": "SV_CLIPPER",
    "start": "2026-11-19T12:00",
    "first_name": "Sam",
    "phone": SAM,
}


# --- codes --------------------------------------------------------------------


def test_a_code_checks_out_for_its_phone_until_it_expires():
    code, token = verification.issue(KEY, SAM, NOW)
    assert len(code) == 6 and code.isdigit()
    assert verification.check(KEY, "4085550123", code, token, NOW + timedelta(minutes=9))
    assert not verification.check(KEY, SAM, code, token, NOW + timedelta(minutes=11))


def test_a_code_doesnt_work_for_another_phone_key_or_code():
    code, token = verification.issue(KEY, SAM, NOW)
    wrong = f"{(int(code) + 1) % 1_000_000:06d}"
    assert not verification.check(KEY, "(408) 555-0199", code, token, NOW)
    assert not verification.check(b"x" * 32, SAM, code, token, NOW)
    assert not verification.check(KEY, SAM, wrong, token, NOW)
    assert not verification.check(KEY, SAM, code, "garbage", NOW)
    assert not verification.check(KEY, "not a phone", code, token, NOW)


def test_the_code_text_lets_iphones_offer_the_code():
    assert verification.code_text("Fade Studio", "123456", "https://fade.example/") == (
        "Fade Studio: 123456 is your code to confirm your booking. It expires in 10 minutes."
        "\n\n@fade.example #123456"
    )
    assert "@" not in verification.code_text("Fade Studio", "123456")


# --- the booking page ---------------------------------------------------------


@pytest.fixture
def texter():
    return FakeTexter()


@pytest.fixture
def client(fake_square, texter, clock):
    shop = TextingBackend(fake_square, texter, "Fade Studio")
    return TestClient(create_app(backend=shop, clock=clock, verification_key_bytes=KEY))


def texted_code(texter: FakeTexter) -> str:
    return texter.sent[-1][1].split(": ")[1][:6]


def test_booking_needs_a_texted_code_while_texting_is_on(client, texter):
    assert client.post("/bookings", json=BOOKING).status_code == 403

    sent = client.post("/bookings/code", json={"phone": SAM}).json()
    assert sent["required"] is True
    assert texter.sent[-1][0] == "+14085550123"

    wrong = client.post(
        "/bookings", json={**BOOKING, "verification": {"code": "000000", "token": sent["token"]}}
    )
    assert wrong.status_code == 400
    right = {"code": texted_code(texter), "token": sent["token"]}
    assert client.post("/bookings", json={**BOOKING, "verification": right}).status_code == 201


def test_the_form_can_ask_up_front_whether_a_code_is_needed(client, fake_square, clock):
    assert client.get("/bookings/code").json() == {"required": True, "token": None}
    plain = TestClient(create_app(backend=fake_square, clock=clock, verification_key_bytes=KEY))
    assert plain.get("/bookings/code").json() == {"required": False, "token": None}


def test_no_code_while_texting_is_off(fake_square, clock):
    plain = TestClient(create_app(backend=fake_square, clock=clock, verification_key_bytes=KEY))
    assert plain.post("/bookings/code", json={"phone": SAM}).json() == {
        "required": False,
        "token": None,
    }
    assert plain.post("/bookings", json=BOOKING).status_code == 201


def test_a_number_that_opted_out_cant_get_a_code(client, texter):
    texter.opted_out.add("+14085550123")
    response = client.post("/bookings/code", json={"phone": SAM})
    assert response.status_code == 409
    assert "START" in response.json()["detail"]


def test_one_number_holds_at_most_two_upcoming_bookings(fake_square, clock):
    plain = TestClient(create_app(backend=fake_square, clock=clock, verification_key_bytes=KEY))
    for start in ("2026-11-19T12:00", "2026-11-19T14:00"):
        assert plain.post("/bookings", json={**BOOKING, "start": start}).status_code == 201
    third = plain.post("/bookings", json={**BOOKING, "start": "2026-11-19T16:00"})
    assert third.status_code == 422
    assert third.json()["detail"].startswith("This number already has 2 upcoming bookings")
    # Asking again for a time it already holds still answers with that booking.
    assert plain.post("/bookings", json=BOOKING).status_code == 201


def test_only_us_numbers_get_a_code(client, texter):
    response = client.post("/bookings/code", json={"phone": "+44 7700 900123"})
    assert response.status_code == 422
    assert (
        response.json()["detail"]
        == "We can only text US mobile numbers. Enter a US number to book."
    )
    assert texter.sent == []
