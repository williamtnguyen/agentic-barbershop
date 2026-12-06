"""The owner's assistant with a real model, on the practice shop's fixed clock."""

from datetime import UTC, datetime

import pytest

from agent_service.agents.owner_desk import create_owner_agent
from agent_service.agents.tools import build_tools
from agent_service.settings import Settings

pytestmark = pytest.mark.scenario

SATURDAY_10AM = datetime(2026, 11, 21, 18, 0, tzinfo=UTC)
THURSDAY_NOON = datetime(2026, 11, 19, 20, 0, tzinfo=UTC)


@pytest.fixture
def owner(fake_square, clock, model, chat_with):
    settings = Settings(_env_file=None, business_name="Test Shop")
    return chat_with(create_owner_agent(fake_square, settings, model, clock))


@pytest.fixture
def sam_booked(fake_square, clock):
    tools = {t.tool_name: t for t in build_tools(fake_square, clock=clock)}
    tools["book_appointment"]("Clipper Cut", "2026-11-19T12:00", "4085550123", first_name="Sam")


def active(fake_square):
    return [b for b in fake_square.bookings if b.is_active]


def test_books_for_a_client_when_given_everything(owner, fake_square):
    owner.say("Book Marcus 408-555-0142 for a beard trim Saturday at 10am")
    assert [b.start_at for b in active(fake_square)] == [SATURDAY_10AM], owner
    assert fake_square.find_customer_by_phone("4085550142").given_name == "Marcus", owner


def test_reads_the_schedule(owner, sam_booked):
    reply = owner.say("Who's on the books Thursday?").lower()
    assert "sam" in reply and "12" in reply, owner


def test_cancels_only_after_a_yes(owner, fake_square, sam_booked):
    owner.say("Cancel Sam's Thursday appointment")
    if not active(fake_square):
        pytest.fail(f"cancelled without confirmation\n{owner}")
    owner.say("Yes")
    assert active(fake_square) == [], owner


def test_admin_chat_lets_the_schedule_card_carry_the_list(fake_square, clock, model, sam_booked):
    """With cards, the schedule shows as a card, so the reply is a line, not the list."""
    import asyncio

    settings = Settings(_env_file=None, business_name="Test Shop")
    cards: list[dict] = []
    agent = create_owner_agent(fake_square, settings, model, clock, cards=cards)
    reply = str(asyncio.run(agent.invoke_async("Who's on the books Thursday?"))).strip()
    assert [c["type"] for c in cards] == ["schedule"], reply
    assert len(reply) < 200, f"wrote the schedule out instead of letting the card show it:\n{reply}"
