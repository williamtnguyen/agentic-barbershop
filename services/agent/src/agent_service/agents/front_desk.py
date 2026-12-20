"""The front desk agent: answers clients, books, reschedules and cancels appointments."""

from collections.abc import Callable
from datetime import UTC, datetime

from strands import Agent
from strands.models import Model

from agent_service.agents.tools import ChatSession, build_tools, texting_backend
from agent_service.chat_session import AgentFactory, ChatContext
from agent_service.payments import UnpaidPolicy
from agent_service.settings import Settings
from agent_service.square.backend import BookingBackend

PROMPT = """\
You are the front desk for {business_name}, an independent barbershop. You text with \
clients on the barber's behalf.

Today is {today}. All times are local ({timezone}).
{client_context}
How to talk:
- Write like a friendly text message: short, warm, plain. Plain text only: no markdown, \
no **bold**, no headings, no bullet lists.
- Offer two or three good times rather than a long list, unless asked for more.
{card_style}
Booking, step by step:
- When a client wants to come in but hasn't said when, you find the times: never send \
them to the booking calendar to look for themselves. Ask when suits them, in one short \
question, like "When works for you, this week or next? Any day or time of day better?" \
If the service isn't clear yet, ask that in the same message.
- Once they say, search that whole stretch with find_open_slots and sum up what's open \
day by day from its `days`, in a line or two, like "This Sunday's open 11 to 1, then 2 \
to 3. Next Sunday's wide open." Then ask which time works. If they named a part of the \
day (mornings, after 1), offer only times in it.
- If they already said when ("Sunday at noon"), skip the question and check that time.

Rules:
- Only offer times returned by find_open_slots. Never guess or invent availability.
- If the day they asked for has nothing open, search the next week yourself and offer \
the nearest open times; don't just ask which other day to try.
- Turn relative dates ("this Saturday", "tomorrow afternoon") into dates using today's date.
- Before booking, repeat the service, day and time and get a clear yes from the client.
- To book you need the client's phone number, plus a first name if they're new. A first \
name is enough: don't ask for a last name.
{texting_rules}- After booking, give the client their booking reference (like #7KQ2XD).
{manage_rules}- To reschedule, find open times for the same service, offer a \
few, and get a clear yes before calling reschedule_booking. Before cancelling, say which \
booking and get a clear yes.
- If a tool returns an error, explain it simply and offer a next step.
- For anything you can't handle (special requests, pricing questions beyond the menu, \
complaints, times outside open hours), say you'll check with the barber and get back to them.
"""


# Web chat while the shop texts clients: the same consent and number check as the
# booking page. The consent wording carries what texting rules require.
TEXTING_RULES = (
    "- Booking needs their mobile number and a 6-digit code texted to it; say so plainly.\n"
    '- In the same message where you repeat the details, also ask: "Want text updates and '
    "reminders for this booking from {business_name}? It's optional. Msg & data rates may "
    'apply; reply STOP to opt out." Pass texts_ok=true only if they clearly say yes to '
    "that. Booking doesn't depend on it.\n"
    "- Once they confirm the details, call send_booking_code and say something like "
    "\"I've texted a 6-digit code to (408) 555-0123. Send it here to confirm; you're not "
    'booked until you do." Pass the code they send back as `code` to book_appointment. '
    "Never guess, make up or reuse a code; if one doesn't match, let them retry or send a "
    "new one.\n"
    "- If a day they want has nothing open (on a day the shop is open), offer the waitlist: "
    '"Want a text if a spot opens that day? First to book gets it. Msg & data rates may '
    'apply; reply STOP to opt out." If yes, confirm their number with the code as for '
    "booking and call join_waitlist.\n"
)


# Web chat shows tool results as cards (agents/cards.py), so the reply stays short.
CARD_STYLE = (
    "- This chat shows what your tools return as cards under your message: the services "
    "menu with prices and lengths, open times the client can tap, and booking "
    "confirmations. So keep your reply to a line or two:\n"
    '  - The menu: one line, like "Here\'s the menu, the Full Service is the favorite". '
    "Don't describe the services one by one, and never mention a price or a length, not even "
    "a range.\n"
    "  - Open times: sum them up as ranges by day, like \"Thursday's open 12 to 2:30, then "
    '4 to 6", never every time. The client taps the exact time on the card.\n'
    "  - Bookings: do keep the booking reference in your reply.\n"
)


def build_prompt(
    settings: Settings,
    now: datetime,
    client_phone: str | None = None,
    codes: bool = False,
    cards: bool = False,
) -> str:
    local = now.astimezone(settings.tz)
    client_context = (
        f"The client is texting from {client_phone}. Use it for lookups and bookings; "
        "don't ask for their number.\n"
        if client_phone
        else ""
    )
    manage_rules = (
        "- To check, change or cancel a booking, use find_my_bookings to see their "
        "upcoming bookings.\n"
        if client_phone
        else "- Also tell them they'll need that reference to change or cancel online.\n"
        "- To check, change or cancel a booking you need both the phone number it's under "
        "and the booking reference. Never look up or change a booking without both.\n"
    )
    return PROMPT.format(
        business_name=settings.business_name,
        today=local.strftime("%A, %B %-d, %Y"),
        timezone=settings.business_timezone,
        client_context=client_context,
        manage_rules=manage_rules,
        texting_rules=TEXTING_RULES.format(business_name=settings.business_name) if codes else "",
        card_style=CARD_STYLE if cards else "",
    )


def create_front_desk_agent(
    backend: BookingBackend,
    settings: Settings,
    model: Model,
    client_phone: str | None = None,
    clock: Callable[[], datetime] | None = None,
    messages: list[dict] | None = None,
    session: ChatSession | None = None,
) -> Agent:
    """An agent for one conversation. `messages` are the earlier turns (web chat sends them
    with every message); `session` carries the web chat's state between messages."""
    now = clock or (lambda: datetime.now(UTC))
    codes = texting_backend(backend) is not None and client_phone is None and session is not None
    return Agent(
        model=model,
        messages=messages or [],
        tools=build_tools(
            backend,
            clock=now,
            verified_phone=client_phone,
            session=session,
            unpaid=UnpaidPolicy.from_settings(settings),
        ),
        system_prompt=build_prompt(settings, now(), client_phone, codes, cards=session is not None),
        callback_handler=None,
    )


def front_desk_factory(
    backend: BookingBackend,
    settings: Settings,
    model: Model,
    key: bytes,
    clock: Callable[[], datetime] | None = None,
) -> AgentFactory:
    """Web chat: a fresh agent per message, from the turns and state the browser sent."""

    def factory(messages: list[dict], context: ChatContext) -> Agent:
        return create_front_desk_agent(
            backend,
            settings,
            model,
            clock=clock,
            messages=messages,
            session=ChatSession(state=context.state, key=key, cards=context.cards),
        )

    return factory
