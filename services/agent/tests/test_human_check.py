import io
import json
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from agent_service import human
from agent_service.app import create_app
from agent_service.human import HEADER, NEEDED, issue_pass, siteverify, valid_pass

from .conftest import LA
from .test_chat_endpoint import EchoAgent

KEY = b"k" * 32
SECRET = "0x-turnstile-secret"


class Cloudflare:
    """Stands in for Turnstile's siteverify: only "solved" passes."""

    def __init__(self):
        self.calls = []

    def __call__(self, secret, token, remote_ip):
        self.calls.append((secret, token, remote_ip))
        return token == "solved"


@pytest.fixture
def cloudflare():
    return Cloudflare()


@pytest.fixture
def client(fake_square, clock, cloudflare):
    app = create_app(
        EchoAgent,
        backend=fake_square,
        clock=clock,
        verification_key_bytes=KEY,
        turnstile_secret=SECRET,
        turnstile_verify=cloudflare,
        ai_paused=False,
    )
    return TestClient(app)


def get_pass(client):
    response = client.post("/human", json={"token": "solved"})
    assert response.status_code == 200, response.json()
    return response.json()["pass"]


PROTECTED = [
    ("/chat", {"message": "hi"}),
    ("/chat/suggestions", {"turns": [{"who": "desk", "text": "Hi"}]}),
    ("/consult/read", {"photo": "x"}),
    ("/bookings", {"service_id": "SV_CLIPPER", "start": "2026-11-19T12:00", "phone": "4085550123"}),
    ("/bookings/code", {"phone": "4085550123"}),
    ("/waitlist", {"day": "2026-11-19", "phone": "4085550123"}),
]


@pytest.mark.parametrize(("path", "body"), PROTECTED)
def test_costly_endpoints_need_a_pass(client, path, body):
    response = client.post(path, json=body)
    assert response.status_code == 428
    assert response.json()["detail"] == NEEDED


def test_a_solved_check_buys_a_pass_that_opens_them(client, cloudflare):
    response = client.post(
        "/human", json={"token": "solved"}, headers={"x-forwarded-for": "203.0.113.9, 10.0.0.1"}
    )
    body = response.json()
    assert body["required"] is True and body["expires_in"] == 1800
    assert cloudflare.calls == [(SECRET, "solved", "203.0.113.9")]

    reply = client.post("/chat", json={"message": "hi"}, headers={HEADER: body["pass"]})
    assert reply.status_code == 200


def test_a_failed_check_buys_nothing(client):
    response = client.post("/human", json={"token": "bot"})
    assert response.status_code == 403
    assert "person" in response.json()["detail"]


def test_a_tampered_or_stale_pass_is_refused(client, clock):
    value = get_pass(client)
    expires, _, signature = value.partition(".")
    forged = f"{int(expires) + 3600}.{signature}"
    assert client.post("/chat", json={"message": "hi"}, headers={HEADER: forged}).status_code == 428


def test_passes_expire_after_30_minutes():
    from datetime import datetime

    now = datetime(2026, 11, 19, 12, 0, tzinfo=LA)
    value = issue_pass(KEY, now)
    assert valid_pass(KEY, value, now + timedelta(minutes=29))
    assert not valid_pass(KEY, value, now + timedelta(minutes=31))
    assert not valid_pass(b"x" * 32, value, now)
    assert not valid_pass(KEY, "", now) and not valid_pass(KEY, None, now)


def test_everything_else_is_open(client):
    assert client.get("/services").status_code == 200
    assert client.get("/bookings/code").status_code == 200
    assert (
        client.post(
            "/bookings/lookup", json={"phone": "4085550123", "reference": "ABC123"}
        ).status_code
        != 428
    )


def test_off_without_a_secret(fake_square, clock):
    client = TestClient(
        create_app(
            EchoAgent, backend=fake_square, clock=clock, turnstile_secret="", ai_paused=False
        )
    )
    assert client.post("/human", json={"token": "anything"}).json() == {
        "required": False,
        "pass": None,
        "expires_in": None,
    }
    assert client.post("/chat", json={"message": "hi"}).status_code == 200


# --- Cloudflare's siteverify ------------------------------------------------------------


class Reply(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def test_siteverify_asks_cloudflare(monkeypatch):
    sent = {}

    def urlopen(url, data, timeout):
        sent.update(url=url, data=data.decode(), timeout=timeout)
        return Reply(json.dumps({"success": True}).encode())

    monkeypatch.setattr(human.urllib.request, "urlopen", urlopen)
    assert siteverify(SECRET, "tok", "203.0.113.9") is True
    assert sent["url"] == "https://challenges.cloudflare.com/turnstile/v0/siteverify"
    assert sent["data"] == "secret=0x-turnstile-secret&response=tok&remoteip=203.0.113.9"


@pytest.mark.parametrize(
    "outcome",
    [
        Reply(json.dumps({"success": False, "error-codes": ["invalid-input-response"]}).encode()),
        OSError("down"),
    ],
)
def test_siteverify_says_no_when_cloudflare_does_or_cant_answer(monkeypatch, outcome):
    def urlopen(url, data, timeout):
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    monkeypatch.setattr(human.urllib.request, "urlopen", urlopen)
    assert siteverify(SECRET, "tok", None) is False
