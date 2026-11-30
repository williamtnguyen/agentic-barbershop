import pytest

from agent_service.agents.owner_desk import create_owner_agent
from agent_service.agents.owner_tools import build_owner_tools
from agent_service.agents.tools import build_tools
from agent_service.settings import Settings


@pytest.fixture
def owner(fake_square, clock):
    return {t.tool_name: t for t in build_owner_tools(fake_square, clock=clock)}


@pytest.fixture
def client_booking(fake_square, clock):
    tools = {t.tool_name: t for t in build_tools(fake_square, clock=clock)}
    return tools["book_appointment"](
        "Clipper Cut", "2026-11-19T12:00", "4085550123", first_name="Sam", note="low fade"
    )


def test_schedule_shows_clients_and_notes(owner, client_booking):
    result = owner["schedule"]("2026-11-19", "2026-11-21")
    assert result == {
        "bookings": [
            {
                "reference": client_booking["reference"],
                "service": "Clipper Cut",
                "start": "2026-11-19T12:00",
                "when": "Thu Nov 19, 12:00 PM",
                "client": "Sam",
                "phone": "+14085550123",
                "note": "low fade",
            }
        ]
    }
    assert "at most 14 days" in owner["schedule"]("2026-11-01", "2026-11-30")["error"]


def test_owner_books_new_and_returning_clients(owner, fake_square):
    new = owner["book_for_client"]("Beard Trim", "2026-11-21T10:00", "4085550142", "Marcus")
    assert new["booked"] and new["client"] == "Marcus"
    missing_name = owner["book_for_client"]("Beard Trim", "2026-11-21T11:00", "4085550177")
    assert "first name" in missing_name["error"]
    assert owner["find_client"]("408 555 0142") == {
        "found": True,
        "name": "Marcus",
        "phone": "+14085550142",
    }


def test_owner_cancels_and_moves_by_reference_alone(owner, client_booking, fake_square):
    moved = owner["reschedule_booking"](client_booking["reference"], "2026-11-21T10:00")
    assert moved["rescheduled"] and moved["start"] == "2026-11-21T10:00"

    cancelled = owner["cancel_booking"]("#" + client_booking["reference"].lower())
    assert cancelled["cancelled"]
    assert not fake_square.bookings[0].is_active
    assert "No upcoming booking" in owner["cancel_booking"](client_booking["reference"])["error"]


def test_owner_agent_has_the_owner_tools(fake_square, clock, scripted_model):
    settings = Settings(_env_file=None, business_name="Test Shop")
    agent = create_owner_agent(fake_square, settings, scripted_model([]), clock)
    assert sorted(agent.tool_names) == [
        "book_for_client",
        "cancel_booking",
        "find_client",
        "find_open_slots",
        "list_services",
        "reschedule_booking",
        "schedule",
    ]
    assert "talking with the owner" in agent.system_prompt
    assert "Wednesday, November 18, 2026" in agent.system_prompt
