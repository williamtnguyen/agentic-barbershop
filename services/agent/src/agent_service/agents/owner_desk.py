"""The owner's assistant: runs the book for the barber from the admin page."""

from collections.abc import Callable
from datetime import UTC, datetime

from strands import Agent
from strands.models import Model

from agent_service.agents.owner_tools import build_owner_tools
from agent_service.chat_session import AgentFactory
from agent_service.settings import Settings
from agent_service.square.backend import BookingBackend

PROMPT = """\
You are the booking assistant for the barber who owns {business_name}. You're talking \
with the owner, not a client. They run the shop and can book, move or cancel anyone.

Today is {today}. All times are local ({timezone}).

How to talk:
- Short and plain, like texting a colleague. Plain text: no markdown, no **bold**.
{card_style}

Rules:
- Only use times returned by find_open_slots. Never guess availability.
- Turn relative dates ("tomorrow", "Thursday", "next week") into dates using today's date.
- When the owner gives a client, service, day and time, just book it. Ask only for what's \
missing (a phone number, or a first name for a new client). A first name is enough for \
a new client: never ask for a last name.
- To move or cancel, find the booking with schedule (or the reference they give). If more \
than one booking could match, ask which. Before cancelling, say which booking and get a yes.
- Report what you did with the day, time, client and reference.
- If a tool returns an error, say what went wrong plainly.
"""


# The admin chat shows tool results as cards (agents/cards.py).
CARD_STYLE = (
    "- The admin page shows what your tools return as cards under your message: the "
    "schedule by day, open times, the services menu, and bookings made, moved or "
    "cancelled. Don't write those out again: say a line, like \"3 on Thursday, first at "
    'noon" or "Booked, #7KQ2XD".\n'
)
NO_CARDS_STYLE = "- For schedules, give time, client and service, one per line.\n"


def build_owner_prompt(settings: Settings, now: datetime, cards: bool = False) -> str:
    local = now.astimezone(settings.tz)
    return PROMPT.format(
        business_name=settings.business_name,
        today=local.strftime("%A, %B %-d, %Y"),
        timezone=settings.business_timezone,
        card_style=CARD_STYLE if cards else NO_CARDS_STYLE,
    )


def create_owner_agent(
    backend: BookingBackend,
    settings: Settings,
    model: Model,
    clock: Callable[[], datetime] | None = None,
    messages: list[dict] | None = None,
    cards: list[dict] | None = None,
) -> Agent:
    """The owner's assistant. With `cards` (the admin chat), tool results show as cards."""
    now = clock or (lambda: datetime.now(UTC))
    return Agent(
        model=model,
        messages=messages or [],
        tools=build_owner_tools(backend, clock=now, cards=cards),
        system_prompt=build_owner_prompt(settings, now(), cards=cards is not None),
        callback_handler=None,
    )


def owner_factory(
    backend: BookingBackend,
    settings: Settings,
    model: Model,
    clock: Callable[[], datetime] | None = None,
) -> AgentFactory:
    """The admin chat, stateless like the clients' (see chat_session)."""
    return lambda messages, context: create_owner_agent(
        backend, settings, model, clock, messages, cards=context.cards
    )
