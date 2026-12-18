from datetime import datetime

import pytest

from agent_service.agents.tools import build_tools, open_by_day, resolve_service
from agent_service.square.fake import DEFAULT_SERVICES


@pytest.fixture
def tools(fake_square, clock):
    return {t.tool_name: t for t in build_tools(fake_square, clock=clock)}


def test_list_services(tools):
    services = tools["list_services"]()
    assert [s["name"] for s in services] == ["Full Service", "Clipper Cut", "Beard Trim"]
    assert services[0]["price"] == "$40.00"


def test_find_open_slots_returns_local_times(tools):
    result = tools["find_open_slots"]("clipper", "2026-11-19")
    assert result["service"] == "Clipper Cut"
    assert result["slots"][0] == {"start": "2026-11-19T12:00", "label": "Thu Nov 19, 12:00 PM"}


def test_find_open_slots_spans_days_and_skips_closed_ones(tools):
    result = tools["find_open_slots"]("Beard Trim", "2026-11-19", "2026-11-21")
    days = {s["start"][:10] for s in result["slots"]}
    assert days == {"2026-11-19", "2026-11-21"}  # Friday is closed


def test_find_open_slots_sums_up_each_day_as_ranges(tools):
    result = tools["find_open_slots"]("Clipper Cut", "2026-11-19", "2026-11-21")
    thursday, saturday = result["days"]  # Friday is closed: no entry
    assert (thursday["day"], thursday["date"]) == ("Thursday Nov 19", "2026-11-19")
    assert thursday["open_times"] == sum(
        s["start"].startswith("2026-11-19") for s in result["slots"]
    )
    assert thursday["ranges"][0].startswith("12 PM to ")
    assert saturday["ranges"][0].startswith("10 AM to ")


def test_open_by_day_splits_a_day_at_its_gaps():
    def at(h, m=0):
        return datetime(2026, 12, 20, h, m)

    starts = [at(11), at(11, 30), at(12), at(12, 30), at(14), at(14, 30), at(16, 15)]
    [day] = open_by_day(starts)
    assert day == {
        "day": "Sunday Dec 20",
        "date": "2026-12-20",
        "open_times": 7,
        "ranges": ["11 AM to 12:30 PM", "2 PM to 2:30 PM", "4:15 PM"],
    }
    assert open_by_day([]) == []


@pytest.mark.parametrize(
    ("args", "message"),
    [
        (("perm", "2026-11-19"), "No service called"),
        (("clipper", "Thursday"), "YYYY-MM-DD"),
        (("clipper", "2026-11-19", "2026-12-19"), "at most 14 days"),
        (("clipper", "2026-11-19", "2026-11-18"), "before start_date"),
    ],
)
def test_find_open_slots_errors(tools, args, message):
    assert message in tools["find_open_slots"](*args)["error"]


def test_resolve_service_flags_ambiguous_names():
    result = resolve_service(DEFAULT_SERVICES, "r")
    assert isinstance(result, str) and "more than one" in result


def test_new_client_needs_a_first_name(tools, fake_square):
    result = tools["book_appointment"]("Clipper Cut", "2026-11-19T12:00", "4085550123")
    assert "first name" in result["error"]
    assert fake_square.bookings == []


def test_book_appointment_creates_client_and_booking(tools, fake_square):
    result = tools["book_appointment"](
        "Clipper Cut", "2026-11-19T12:00", "4085550123", first_name="Sam", note="low fade"
    )

    assert result == {
        "booked": True,
        "reference": fake_square.bookings[0].reference,
        "service": "Clipper Cut",
        "when": "Thu Nov 19, 12:00 PM",
        "client": "Sam",
    }
    assert len(result["reference"]) == 6
    # Web chat can't prove who's typing, so it doesn't reveal whose number this is.
    assert tools["lookup_client"]("408-555-0123") == {"found": True}
    remaining = tools["find_open_slots"]("Clipper Cut", "2026-11-19")["slots"]
    assert remaining[0]["start"] == "2026-11-19T13:00"


def test_repeated_booking_call_returns_the_same_booking(tools, fake_square):
    args = ("Clipper Cut", "2026-11-19T12:00", "4085550123")
    first = tools["book_appointment"](*args, first_name="Sam")
    again = tools["book_appointment"](*args)
    assert again == first
    assert len(fake_square.bookings) == 1


def test_rebooking_a_cancelled_time_makes_a_new_booking(tools, fake_square):
    args = ("Clipper Cut", "2026-11-19T12:00", "4085550123")
    first = tools["book_appointment"](*args, first_name="Sam")
    tools["cancel_booking"](first["reference"], phone="4085550123")

    again = tools["book_appointment"](*args)

    assert again["booked"] and again["reference"] != first["reference"]
    assert [b.is_active for b in fake_square.bookings] == [False, True]


@pytest.mark.parametrize("start", ["2026-11-20T12:00", "2026-11-19T12:10", "tomorrow at noon"])
def test_book_appointment_rejects_times_that_are_not_open(tools, start):
    result = tools["book_appointment"]("Clipper Cut", start, "4085550123", first_name="Sam")
    assert "error" in result


def test_lookup_unknown_client(tools):
    assert tools["lookup_client"]("4085550199") == {"found": False}


# --- managing bookings --------------------------------------------------------

PHONE = "4085550123"


@pytest.fixture
def booked(tools):
    return tools["book_appointment"]("Clipper Cut", "2026-11-19T12:00", PHONE, first_name="Sam")


@pytest.fixture
def sms_tools(fake_square, clock):
    """Tools for a channel that has verified the client's number (SMS)."""
    return {t.tool_name: t for t in build_tools(fake_square, clock=clock, verified_phone=PHONE)}


def test_web_lookup_needs_phone_and_reference(tools, booked):
    assert "reference" in tools["find_my_bookings"](phone=PHONE)["error"]
    assert "phone" in tools["find_my_bookings"](reference=booked["reference"])["error"]
    assert "No upcoming booking" in tools["find_my_bookings"]("4085550199", "ABC123")["error"]

    found = tools["find_my_bookings"](PHONE, "#" + booked["reference"].lower())
    assert found == {
        "bookings": [
            {
                "reference": booked["reference"],
                "service": "Clipper Cut",
                "start": "2026-11-19T12:00",
                "when": "Thu Nov 19, 12:00 PM",
            }
        ]
    }


def test_web_cancel_with_someone_elses_number_does_nothing(tools, booked, fake_square):
    result = tools["cancel_booking"](booked["reference"], phone="4085550199")
    assert "No upcoming booking" in result["error"]
    assert fake_square.bookings[0].is_active


def test_cancel_frees_the_time(tools, booked, fake_square):
    result = tools["cancel_booking"](booked["reference"], phone=PHONE)

    assert result["cancelled"] is True
    assert not fake_square.bookings[0].is_active
    slots = tools["find_open_slots"]("Clipper Cut", "2026-11-19")["slots"]
    assert slots[0]["start"] == "2026-11-19T12:00"
    assert "No upcoming booking" in tools["find_my_bookings"](PHONE, booked["reference"])["error"]


def test_reschedule_moves_the_booking(tools, booked, fake_square):
    result = tools["reschedule_booking"](booked["reference"], "2026-11-21T10:00", phone=PHONE)

    assert result == {
        "rescheduled": True,
        "reference": booked["reference"],
        "service": "Clipper Cut",
        "start": "2026-11-21T10:00",
        "when": "Sat Nov 21, 10:00 AM",
    }
    assert len(fake_square.bookings) == 1
    thursday = tools["find_open_slots"]("Clipper Cut", "2026-11-19")["slots"]
    assert thursday[0]["start"] == "2026-11-19T12:00"


@pytest.mark.parametrize(
    ("new_start", "message"),
    [
        ("2026-11-20T12:00", "isn't open"),  # closed Friday
        ("2026-11-19T12:00", "already at that time"),
        ("Saturday morning", "YYYY-MM-DDTHH:MM"),
    ],
)
def test_reschedule_errors(tools, booked, new_start, message):
    result = tools["reschedule_booking"](booked["reference"], new_start, phone=PHONE)
    assert message in result["error"]


def test_sms_client_sees_all_their_bookings_without_a_reference(sms_tools, fake_square):
    sms_tools["book_appointment"]("Beard Trim", "2026-11-21T10:00", "ignored", first_name="Sam")
    sms_tools["book_appointment"]("Clipper Cut", "2026-11-19T12:00", "ignored")

    bookings = sms_tools["find_my_bookings"]()["bookings"]

    assert [b["start"] for b in bookings] == ["2026-11-19T12:00", "2026-11-21T10:00"]
    assert fake_square.find_customer_by_phone(PHONE).given_name == "Sam"
    assert sms_tools["lookup_client"](PHONE) == {"found": True, "name": "Sam"}


def test_sms_tools_ignore_a_different_typed_number(sms_tools, tools, fake_square):
    other = tools["book_appointment"](
        "Clipper Cut", "2026-11-19T12:00", "4085550199", first_name="Jo"
    )
    result = sms_tools["cancel_booking"](other["reference"], phone="4085550199")
    assert "No upcoming booking" in result["error"]
    assert fake_square.bookings[0].is_active
