"""Faster booking: what each server remembers from Square, the AI library loading only for
chat, the warm ping, and the timing on every response."""

import json
import subprocess
import sys
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from agent_service import timing
from agent_service.app import create_app
from agent_service.aws_lambda import build_handler, is_warm_ping
from agent_service.square.cache import AVAILABILITY_TTL, SERVICES_TTL, CachedBackend, cache_of
from agent_service.square_webhook import signature, webhook_url

from .conftest import LA, NOW


class Counting:
    """The fake Square, counting the calls that reach it."""

    def __init__(self, inner):
        self._real = inner
        self.calls: list[str] = []
        self.tz = inner.tz

    def __getattr__(self, name):
        value = getattr(self._real, name)
        if not callable(value):
            return value

        def call(*args, **kwargs):
            self.calls.append(name)
            return value(*args, **kwargs)

        return call


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


@pytest.fixture
def square(fake_square):
    return Counting(fake_square)


@pytest.fixture
def ticks():
    return Clock()


@pytest.fixture
def cached(square, ticks):
    return CachedBackend(square, clock=ticks)


def week(backend):  # tomorrow and the six days after, shop time
    start = NOW.astimezone(LA).replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(
        days=1
    )
    return start, start + timedelta(days=7)


# --- The service list and availability, remembered briefly ---------------------------


def test_the_service_list_is_asked_for_once_in_a_while(cached, square, ticks):
    first = cached.list_services()
    assert cached.list_services() == first
    assert square.calls == ["list_services"]
    ticks.now += SERVICES_TTL + 1
    cached.list_services()
    assert square.calls == ["list_services", "list_services"]


def test_availability_is_remembered_for_a_minute(cached, square, ticks):
    service = cached.list_services()[0]
    start, end = week(cached)
    slots = cached.find_availability(service, start, end)
    assert slots and cached.find_availability(service, start, end) == slots
    assert square.calls.count("find_availability") == 1
    cached.find_availability(service, start, end - timedelta(days=1))  # another range: asked
    assert square.calls.count("find_availability") == 2
    ticks.now += AVAILABILITY_TTL + 1
    cached.find_availability(service, start, end)
    assert square.calls.count("find_availability") == 3


def test_a_booking_change_clears_the_remembered_availability(cached, square):
    service = cached.list_services()[0]
    start, end = week(cached)
    slot = cached.find_availability(service, start, end)[0]
    customer = cached.create_customer("4085550123", "Sam")
    booking = cached.create_booking(slot, customer.id)
    assert slot not in cached.find_availability(service, start, end)  # asked again, slot gone
    assert square.calls.count("find_availability") == 2
    later = cached.find_availability(service, start, end)[-1]
    booking = cached.reschedule_booking(booking, later)
    cached.find_availability(service, start, end)
    cached.cancel_booking(booking)
    cached.find_availability(service, start, end)
    assert square.calls.count("find_availability") == 4


def test_what_isnt_remembered_goes_straight_through(cached, square):
    cached.create_customer("4085550123", "Sam")
    assert cached.find_customer_by_phone("4085550123").given_name == "Sam"
    assert cached.find_customer_by_phone("4085550123") is not None
    assert square.calls.count("find_customer_by_phone") == 2
    assert cached.tz == LA


def test_forget_clears_everything(cached, square):
    service = cached.list_services()[0]
    cached.find_availability(service, *week(cached))
    cached.forget()
    cached.list_services()
    cached.find_availability(service, *week(cached))
    assert square.calls == ["list_services", "find_availability"] * 2


def test_the_cache_is_found_inside_other_wrappers(cached):
    class Texting:
        def __init__(self, inner):
            self._inner = inner

    assert cache_of(Texting(cached)) is cached
    assert cache_of(cached) is cached
    assert cache_of(object()) is None


# --- Square's webhook clears it ---------------------------------------------------------

KEY = "sig-key"
URL = webhook_url("https://shop.example/")


def post(client, body):
    raw = json.dumps(body).encode()
    return client.post(
        "/square/webhook",
        content=raw,
        headers={"x-square-hmacsha256-signature": signature(KEY, URL, raw)},
    )


def test_booking_and_catalog_webhooks_clear_what_they_change(cached, square, clock):
    client = TestClient(create_app(backend=cached, clock=clock, square_webhook=(KEY, URL)))
    service = cached.list_services()[0]
    cached.find_availability(service, *week(cached))

    post(client, {"type": "booking.created", "data": {}})
    cached.find_availability(service, *week(cached))
    cached.list_services()
    assert square.calls == ["list_services", "find_availability", "find_availability"]

    post(client, {"type": "catalog.version.updated", "data": {}})
    cached.list_services()
    assert square.calls[-1] == "list_services"

    before = len(square.calls)
    post(client, {"type": "customer.updated", "data": {}})  # nothing remembered changes
    cached.list_services()
    assert len(square.calls) == before


# --- Timing on every response -----------------------------------------------------------


def test_each_response_says_how_long_square_took_and_how_long_we_took(cached, clock):
    client = TestClient(create_app(backend=cached, clock=clock))
    first = client.get("/services")
    assert first.status_code == 200
    parts = dict(p.strip().split(";", 1) for p in first.headers["server-timing"].split(","))
    assert parts["square"].endswith('desc="1 calls"')
    assert parts["app"].startswith("dur=")
    # Remembered now: no Square call at all.
    assert 'desc="0 calls"' in client.get("/services").headers["server-timing"]


def test_worker_threads_count_toward_the_request(cached, clock):
    client = TestClient(create_app(backend=cached, clock=clock))
    timed = client.get("/availability/next").headers["server-timing"]
    calls = int(timed.split('desc="')[1].split(" ")[0])
    assert calls >= 1 + len(cached.list_services())  # the list, then each service's search


def test_the_first_request_after_a_start_reports_the_start(cached, clock):
    client = TestClient(create_app(backend=cached, clock=clock))
    timing.started(2345)
    assert "cold;dur=2345" in client.get("/health").headers["server-timing"]
    assert "cold" not in client.get("/health").headers["server-timing"]


def test_the_timing_log_names_the_route_not_the_ids(cached, clock, caplog):
    client = TestClient(create_app(backend=cached, clock=clock))
    with caplog.at_level("INFO", logger="agent_service.timing"):
        client.get("/availability", params={"service_id": "x", "date": "2026-12-10"})
    line = next(r.getMessage() for r in caplog.records if r.getMessage().startswith("timing"))
    assert line.startswith("timing GET /availability ")
    assert "service_id" not in line and "2026-12-10" not in line


# --- The warm ping ----------------------------------------------------------------------


def test_the_warm_ping_returns_at_once(fake_square, clock):
    handler = build_handler(create_app(backend=fake_square, clock=clock))
    assert handler({"warm": True}, None) == {"warm": True}
    assert handler({"source": "aws.events", "detail-type": "Scheduled Event"}, None) == {
        "warm": True
    }
    assert is_warm_ping({"warm": True}) and not is_warm_ping({"rawPath": "/api/health"})


# --- The AI library loads only for chat -------------------------------------------------


def test_requests_that_dont_chat_dont_load_the_ai_library():
    script = """
import sys
from datetime import UTC, datetime
from zoneinfo import ZoneInfo
from fastapi.testclient import TestClient
from agent_service.app import create_app
from agent_service.square.fake import FakeSquareGateway
client = TestClient(create_app(backend=FakeSquareGateway(ZoneInfo("America/Los_Angeles"))))
for path in ("/health", "/services", "/consult/gallery"):
    assert client.get(path).status_code == 200, path
print(any(m == "strands" or m.startswith("strands.") for m in sys.modules))
"""
    out = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, check=True)
    assert out.stdout.strip() == "False", out.stderr


def _client():
    from agent_service.square.fake import FakeSquareGateway

    return TestClient(create_app(backend=FakeSquareGateway(LA)))


def test_face_tracking_setup_times_are_logged_from_a_plain_text_beacon(caplog):
    body = {
        "steps": [{"label": "engine", "ms": 410}, {"label": "face model", "ms": 1180}],
        "tracking": "worker",
        "face": "GPU",
        "hair": "CPU",
        "waited_ms": 950,
    }
    with caplog.at_level("INFO", logger="agent_service.consult_api"):
        response = _client().post(
            "/consult/setup-times", content=json.dumps(body), headers={"content-type": "text/plain"}
        )
    assert response.status_code == 204
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("setup ")]
    assert lines == [
        "setup tracking=worker face=GPU hair=CPU waited=950ms engine=410ms face_model=1180ms"
    ]


@pytest.mark.parametrize(
    "body",
    [
        "not json",
        json.dumps({"steps": [{"label": "anything a client writes", "ms": 1}]}),
        json.dumps({"steps": [{"label": "engine", "ms": -1}]}),
        json.dumps({"steps": [{"label": "engine", "ms": 1}] * 13}),
        "x" * 5000,
    ],
)
def test_setup_times_log_only_known_steps_and_numbers(body, caplog):
    with caplog.at_level("INFO", logger="agent_service.consult_api"):
        response = _client().post(
            "/consult/setup-times", content=body, headers={"content-type": "text/plain"}
        )
    assert response.status_code in (413, 422)
    assert not [r for r in caplog.records if r.getMessage().startswith("setup ")]
