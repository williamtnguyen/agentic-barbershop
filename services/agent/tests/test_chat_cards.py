"""Web chat shows exact details from Square as cards under the reply."""

import asyncio

import pytest
from fastapi.testclient import TestClient

from agent_service.agents.cards import latest_per_type
from agent_service.agents.front_desk import (
    build_prompt,
    create_front_desk_agent,
    front_desk_factory,
)
from agent_service.agents.tools import ChatSession
from agent_service.app import create_app
from agent_service.booking import book
from agent_service.chat_session import ChatState
from agent_service.settings import Settings

from .conftest import LA, NOW

KEY = b"k" * 32
SAM = "+14085550123"


@pytest.fixture
def settings():
    return Settings(_env_file=None, business_name="Test Shop")


def run(backend, settings, model, clock):
    session = ChatSession(state=ChatState(), key=KEY)
    agent = create_front_desk_agent(backend, settings, model, clock=clock, session=session)
    asyncio.run(agent.invoke_async("hi"))
    return session.cards


def test_services_card(fake_square, settings, clock, scripted_model):
    model = scripted_model([{"tool": "list_services", "input": {}}, {"text": "Here's the menu."}])
    (card,) = run(fake_square, settings, model, clock)
    assert card["type"] == "services"
    assert [(s["name"], s["minutes"], s["price"]) for s in card["services"]] == [
        ("Full Service", 80, "$40.00"),
        ("Clipper Cut", 55, "$30.00"),
        ("Beard Trim", 15, "$10.00"),
    ]


def test_open_times_card_grouped_by_day(fake_square, settings, clock, scripted_model):
    step = {
        "tool": "find_open_slots",
        "input": {"service": "clipper", "start_date": "2026-11-19", "end_date": "2026-11-21"},
    }
    model = scripted_model([step, {"text": "Thursday noon or Saturday at 10?"}])
    (card,) = run(fake_square, settings, model, clock)
    assert card["type"] == "times" and card["service"] == "Clipper Cut"
    assert [d["label"] for d in card["days"]] == ["Thu, Nov 19", "Sat, Nov 21"]
    assert card["days"][0]["slots"][0] == {"start": "2026-11-19T12:00", "label": "12:00 PM"}


def test_booking_cards_for_booked_moved_and_cancelled(fake_square, settings, clock, scripted_model):
    fake_square.create_customer(SAM, "Sam")
    service = next(s for s in fake_square.list_services() if s.name == "Clipper Cut")
    from datetime import datetime

    held, _ = book(fake_square, service, datetime(2026, 11, 19, 12, 0, tzinfo=LA), SAM, now=clock)
    ref = held.reference
    model = scripted_model(
        [
            {
                "tool": "reschedule_booking",
                "input": {"reference": ref, "new_start": "2026-11-19T14:00", "phone": SAM},
            },
            {"tool": "cancel_booking", "input": {"reference": ref, "phone": SAM}},
            {"text": "Done."},
        ]
    )
    cards = run(fake_square, settings, model, clock)
    assert cards == [
        {
            "type": "booking",
            "status": "moved",
            "service": "Clipper Cut",
            "when": "Thu, Nov 19 at 2:00 PM",
            "reference": ref,
        },
        {
            "type": "booking",
            "status": "cancelled",
            "service": "Clipper Cut",
            "when": "Thu, Nov 19 at 2:00 PM",
            "reference": ref,
        },
    ]
    assert latest_per_type(cards) == [cards[1]]


def test_the_chat_reply_carries_the_cards(fake_square, settings, clock, scripted_model):
    model = scripted_model(
        [
            {"tool": "find_open_slots", "input": {"service": "beard", "start_date": "2026-11-19"}},
            {
                "tool": "find_open_slots",
                "input": {"service": "clipper", "start_date": "2026-11-19"},
            },
            {"text": "Noon works."},
        ]
    )
    factory = front_desk_factory(fake_square, settings, model, KEY, clock)
    body = TestClient(create_app(factory)).post("/chat", json={"message": "thursday?"}).json()
    assert body["reply"] == "Noon works."
    assert [(c["type"], c["service"]) for c in body["cards"]] == [("times", "Clipper Cut")]


def test_no_cards_outside_web_chat(fake_square, settings, clock, scripted_model):
    model = scripted_model([{"tool": "list_services", "input": {}}, {"text": "Menu."}])
    agent = create_front_desk_agent(fake_square, settings, model, client_phone=SAM, clock=clock)
    asyncio.run(agent.invoke_async("menu?"))  # no session: nowhere to show cards, no error


def test_the_prompt_mentions_cards_only_for_web_chat(settings):
    assert "as cards under your message" in build_prompt(settings, NOW, cards=True)
    assert "cards" not in build_prompt(settings, NOW)


# --- the owner's assistant ----------------------------------------------------


def test_owner_schedule_and_booking_cards(fake_square, settings, clock, scripted_model):
    from agent_service.agents.owner_desk import create_owner_agent

    cards: list[dict] = []
    model = scripted_model(
        [
            {
                "tool": "book_for_client",
                "input": {
                    "service": "Beard Trim",
                    "start": "2026-11-19T12:00",
                    "phone": "4085550142",
                    "first_name": "Marcus",
                },
            },
            {"tool": "schedule", "input": {"start_date": "2026-11-19", "end_date": "2026-11-20"}},
            {"text": "Booked, and that's Thursday."},
        ]
    )
    agent = create_owner_agent(fake_square, settings, model, clock, cards=cards)
    asyncio.run(agent.invoke_async("book marcus"))

    booked, schedule = cards
    assert booked["status"] == "booked" and booked["client"] == "Marcus"
    assert schedule == {
        "type": "schedule",
        "days": [
            {
                "date": "2026-11-19",
                "label": "Thu, Nov 19",
                "bookings": [
                    {
                        "time": "12:00 PM",
                        "client": "Marcus",
                        "service": "Beard Trim",
                        "reference": booked["reference"],
                    }
                ],
            },
            {"date": "2026-11-20", "label": "Fri, Nov 20", "bookings": []},
        ],
    }


def test_the_admin_chat_reply_carries_the_cards(fake_square, settings, clock, scripted_model):
    from agent_service.agents.owner_desk import owner_factory

    model = scripted_model(
        [{"tool": "schedule", "input": {"start_date": "2026-11-19"}}, {"text": "Quiet day."}]
    )
    app = create_app(
        backend=fake_square,
        clock=clock,
        owner_desk=owner_factory(fake_square, settings, model, clock),
        admin_password="correct horse battery",
    )
    client = TestClient(app)
    token = client.post("/admin/session", json={"password": "correct horse battery"}).json()[
        "token"
    ]
    body = client.post(
        "/admin/chat", json={"message": "thursday?"}, headers={"authorization": f"Bearer {token}"}
    ).json()
    assert body["reply"] == "Quiet day."
    assert [c["type"] for c in body["cards"]] == ["schedule"]


def test_the_owner_prompt_mentions_cards_only_with_cards(settings):
    from agent_service.agents.owner_desk import build_owner_prompt

    assert "as cards under your message" in build_owner_prompt(settings, NOW, cards=True)
    assert "one per line" in build_owner_prompt(settings, NOW)
