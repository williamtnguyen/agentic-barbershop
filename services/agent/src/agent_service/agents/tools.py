"""Front desk tools. Plain functions over a BookingBackend, wrapped for Strands.

Tools return small dicts. Problems come back as {"error": ...} so the agent can explain
or recover instead of crashing the conversation.

Identity is enforced here, not left to the prompt. On a channel that has verified the
client's number (SMS), `verified_phone` is used for every lookup and change. Elsewhere
(web chat) a booking can only be seen or changed with the phone number and the booking's
reference together, and while texting is on, booking needs the code texted to that number
(as on the booking page).
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any

from strands import tool

from agent_service import verification
from agent_service.agents.cards import booking_card, services_card, times_card
from agent_service.appointment_texts import TextingBackend
from agent_service.booking import (
    BookingError,
    book,
    cancel,
    find_booking,
    open_slots,
    parse_local_time,
    reschedule,
    service_for,
    upcoming_bookings,
    utc_now,
)
from agent_service.chat_session import ChatState, PendingCode, VerifiedPhone
from agent_service.payments import UnpaidLimit, UnpaidPolicy, check_unpaid, unpaid_heads_up
from agent_service.square.backend import BookingBackend
from agent_service.square.client import SquareError, normalize_phone
from agent_service.square.models import Booking, Service
from agent_service.texting import TextingError, textable
from agent_service.waitlist import day_label

MAX_SEARCH_DAYS = 14
MAX_SLOTS_RETURNED = 40
# Upcoming bookings one phone number can hold, as on the booking page.
MAX_UPCOMING = 2

# Error wording aimed at the agent, telling it what to do next.
TOOL_MESSAGES = {
    "slot_taken": "That time isn't open. Check find_open_slots again.",
    "name_required": "New client: ask for their first name before booking.",
    "bad_time": "start must be YYYY-MM-DDTHH:MM, as returned by find_open_slots.",
    "not_found": "No upcoming booking matches. Check the phone number and reference with "
    "the client.",
    "same_time": "The booking is already at that time.",
    "too_many": f"This number already has {MAX_UPCOMING} upcoming bookings. Offer to change "
    "or cancel one of them instead.",
}
UNPAID = (
    "Not booked: this client still owes for earlier cuts, so they can't book until they pay. "
    "Pass this on in your own words: {message}"
)
HEADS_UP = "Booked, but they owe for an earlier cut. Tell them: {message}"
NEED_CODE = (
    "Their number isn't confirmed yet. Call send_booking_code, tell them a 6-digit code is "
    "on its way by text, and pass the code they send back as `code`."
)
BAD_CODE = (
    "That code didn't match or has expired. Ask them to check it, or call send_booking_code "
    "again for a new one."
)
OPTED_OUT = (
    "This number replied STOP to the shop's texts, so no code can be sent. Ask them to text "
    "START to the number the shop texts from, then try again."
)
NEED_PHONE = "Ask the client for the phone number the booking is under."
NEED_REFERENCE = (
    "Ask for the booking reference from their confirmation (like #7KQ2XD). "
    "Bookings can't be looked up or changed here without it."
)


def _label(dt: datetime) -> str:
    return dt.strftime("%a %b %-d, %-I:%M %p")


def _clock(dt: datetime) -> str:
    return dt.strftime("%-I:%M %p").replace(":00 ", " ")


def open_by_day(starts: list[datetime]) -> list[dict]:
    """Open start times summed up day by day, as ranges ("11 AM to 1 PM"), so the desk can
    say what's open in a line ("Sunday's open 11 to 1, then 2 to 3"). Times in a run a
    regular step apart make one range; a gap starts the next. Each range is from the first
    start time to the last."""
    days: dict[date, list[datetime]] = {}
    for start in sorted(starts):
        days.setdefault(start.date(), []).append(start)
    summary = []
    for day, times in days.items():
        gaps = [b - a for a, b in zip(times, times[1:], strict=False)]
        step = min(gaps) if gaps else None
        runs = [[times[0]]]
        for previous, current in zip(times, times[1:], strict=False):
            if current - previous == step:
                runs[-1].append(current)
            else:
                runs.append([current])
        summary.append(
            {
                "day": day.strftime("%A %b %-d"),
                "date": day.isoformat(),
                "open_times": len(times),
                "ranges": [
                    _clock(run[0]) if len(run) == 1 else f"{_clock(run[0])} to {_clock(run[-1])}"
                    for run in runs
                ],
            }
        )
    return summary


def resolve_service(services: list[Service], name: str) -> Service | str:
    """Match a service by name. Returns the service, or an error message."""
    wanted = name.strip().lower()
    exact = [s for s in services if s.name.lower() == wanted]
    if exact:
        return exact[0]
    partial = [s for s in services if wanted in s.name.lower() or s.name.lower() in wanted]
    if len(partial) == 1:
        return partial[0]
    options = ", ".join(s.name for s in services)
    if partial:
        return f"'{name}' matches more than one service. Options: {options}"
    return f"No service called '{name}'. Options: {options}"


@dataclass
class ChatSession:
    """What a web chat carries between messages (see chat_session), the key that signs it,
    and the cards for this reply."""

    state: ChatState
    key: bytes
    cards: list[dict] = field(default_factory=list)


def texting_backend(backend: BookingBackend) -> TextingBackend | None:
    """The backend when it texts clients (a texting number is set up), else None."""
    return backend if isinstance(backend, TextingBackend) else None


def build_tools(
    backend: BookingBackend,
    clock: Callable[[], datetime] | None = None,
    verified_phone: str | None = None,
    session: ChatSession | None = None,
    cards: list[dict] | None = None,
    unpaid: UnpaidPolicy | None = None,
) -> list[Any]:
    """The front desk's tools. Cards for the reply go to `cards`, or the web chat session's
    (the owner's assistant passes its own list for the services and times it shares).

    `unpaid` stops booking for clients who owe for too many cuts; the owner's assistant
    leaves it out, so the owner can book anyone."""
    tz = backend.tz
    now = clock or utc_now
    card_sink = cards if cards is not None else (session.cards if session else None)
    texting = texting_backend(backend)
    # Web chat while texting is on: confirm the number with a code before booking.
    needs_code = texting is not None and verified_phone is None and session is not None

    def confirmed(number: str, code: str | None) -> str | None:
        """None when `number` is confirmed in this chat (now or earlier), else an error."""
        assert session is not None
        state, at = session.state, now()
        verified = state.verified
        if (
            verified
            and verified.phone == number
            and verification.proven(session.key, number, verified.proof, at)
        ):
            return None
        if not code:
            return NEED_CODE
        pending = state.pending
        if not (
            pending
            and pending.phone == number
            and verification.check(session.key, number, code, pending.token, at)
        ):
            return BAD_CODE
        state.pending = None
        state.verified = VerifiedPhone(
            phone=number, proof=verification.prove(session.key, number, at)
        )
        return None

    def describe(booking: Booking) -> dict:
        service = service_for(backend, booking)
        local = booking.start_at.astimezone(tz)
        return {
            "reference": booking.reference,
            "service": service.name if service else "Appointment",
            "start": local.strftime("%Y-%m-%dT%H:%M"),
            "when": _label(local),
        }

    def client_phone(given: str | None) -> str | None:
        return verified_phone or (given.strip() if given else None)

    def show(card: dict) -> None:
        """Add a card under the reply (web chat only)."""
        if card_sink is not None:
            card_sink.append(card)

    def show_booking(status: str, booking: Booking) -> None:
        if card_sink is None:
            return
        service = service_for(backend, booking)
        show(
            booking_card(
                status,
                service.name if service else "Appointment",
                booking.start_at.astimezone(tz),
                booking.reference,
            )
        )

    @tool
    def list_services() -> list[dict]:
        """List the services clients can book, with length and price."""
        services = backend.list_services()
        show(services_card(services))
        return [
            {
                "name": s.name,
                "minutes": s.duration_minutes,
                "price": s.price_display,
                "description": s.description,
            }
            for s in services
        ]

    @tool
    def find_open_slots(service: str, start_date: str, end_date: str | None = None) -> dict:
        """Find open appointment times for a service.

        Args:
            service: Service name, e.g. "Clipper Cut".
            start_date: First day to search, YYYY-MM-DD in the shop's local time.
            end_date: Last day to search (inclusive), YYYY-MM-DD. Defaults to start_date.
                At most 14 days after start_date.
        """
        found = resolve_service(backend.list_services(), service)
        if isinstance(found, str):
            return {"error": found}
        try:
            first = date.fromisoformat(start_date)
            last = date.fromisoformat(end_date) if end_date else first
        except ValueError:
            return {"error": "Dates must be YYYY-MM-DD."}
        if last < first:
            return {"error": "end_date is before start_date."}
        if (last - first).days >= MAX_SEARCH_DAYS:
            return {"error": f"Search at most {MAX_SEARCH_DAYS} days at a time."}

        try:
            slots = open_slots(backend, found, first, last, now)
        except (SquareError, ValueError) as error:
            return {"error": str(error)}
        show(times_card(found.name, [s.local_start(tz) for s in slots[:MAX_SLOTS_RETURNED]]))
        return {
            "service": found.name,
            "minutes": found.duration_minutes,
            # What's open each day as ranges of start times, for a reply like "Sunday's
            # open 11 to 1"; every day searched with something open, the truncated ones too.
            "days": open_by_day([s.local_start(tz) for s in slots]),
            "slots": [
                {
                    "start": s.local_start(tz).strftime("%Y-%m-%dT%H:%M"),
                    "label": _label(s.local_start(tz)),
                }
                for s in slots[:MAX_SLOTS_RETURNED]
            ],
            "truncated": len(slots) > MAX_SLOTS_RETURNED,
        }

    @tool
    def lookup_client(phone: str) -> dict:
        """Look up a client by phone number.

        Args:
            phone: The client's phone number.
        """
        try:
            customer = backend.find_customer_by_phone(phone)
        except (SquareError, ValueError) as error:
            return {"error": str(error)}
        if customer is None:
            return {"found": False}
        if not verified_phone:
            # Anyone can type a number into web chat; don't reveal whose it is.
            return {"found": True}
        return {"found": True, "name": customer.display_name}

    @tool
    def send_booking_code(phone: str) -> dict:
        """Text the client a 6-digit code to confirm their number before booking. Call it
        once you have their number; they type the code back in the chat.

        Args:
            phone: The client's mobile number.
        """
        assert session is not None and texting is not None
        try:
            number = normalize_phone(phone)
        except ValueError:
            return {"error": "That isn't a 10-digit US mobile number. Ask them to check it."}
        if not textable(number):
            return {"error": "Only US mobile numbers can get the code. Ask for a US number."}
        code, token = verification.issue(session.key, number, now())
        try:
            sent = texting.texter.send(
                number, verification.code_text(texting.shop_name, code, texting.site_url)
            )
        except TextingError:
            return {"error": "The code couldn't be sent just now. Ask them to try again shortly."}
        if not sent:
            return {"error": OPTED_OUT}
        session.state.pending = PendingCode(phone=number, token=token)
        return {"sent": True}

    @tool
    def join_waitlist(
        day: str, phone: str, code: str | None = None, first_name: str | None = None
    ) -> dict:
        """Put the client on the waitlist for a full day: they get one text if a spot opens
        that day, and the first to book gets it. Needs their number confirmed with the code,
        like booking.

        Args:
            day: The full day, YYYY-MM-DD local.
            phone: The client's mobile number.
            code: The 6-digit code they got by text, when send_booking_code was used.
            first_name: Needed if they're a new client.
        """
        try:
            wanted = date.fromisoformat(day)
            number = normalize_phone(phone)
        except ValueError:
            return {"error": "Use the day as YYYY-MM-DD and a 10-digit US mobile number."}
        problem = confirmed(number, code)
        if problem:
            return {"error": problem}
        today = now().astimezone(tz).date()
        window = texting.waitlist_days if texting else 0
        if not today <= wanted < today + timedelta(days=window):
            return {"error": f"The waitlist covers the next {window} days."}
        try:
            customer = backend.find_customer_by_phone(number)
            if customer is None:
                if not first_name:
                    return {"error": "Ask for their first name: they're a new client."}
                customer = backend.create_customer(number, first_name)
            backend.set_waitlist_day(customer.id, wanted)
        except SquareError as error:
            return {"error": str(error)}
        return {"waitlisted": True, "day": day_label(wanted)}

    @tool
    def book_appointment(
        service: str,
        start: str,
        phone: str,
        first_name: str | None = None,
        last_name: str | None = None,
        note: str | None = None,
        code: str | None = None,
        texts_ok: bool = False,
    ) -> dict:
        """Book an appointment. Only call this after the client has confirmed the details.

        Args:
            service: Service name, e.g. "Full Service".
            start: Start time exactly as returned by find_open_slots, YYYY-MM-DDTHH:MM local.
            phone: The client's phone number (ignored when the channel already knows it).
            first_name: Required for a new client; optional for a returning one.
            last_name: Optional.
            note: Optional note for the barber, e.g. "low fade, keep length on top".
            code: The 6-digit code the client got by text, when send_booking_code was used.
            texts_ok: True only if the client clearly said yes to a text confirmation and
                a reminder.
        """
        found = resolve_service(backend.list_services(), service)
        if isinstance(found, str):
            return {"error": found}
        number = client_phone(phone) or ""
        if needs_code:
            try:
                number = normalize_phone(number)
            except ValueError:
                return {"error": "That isn't a 10-digit US mobile number. Ask them to check it."}
            problem = confirmed(number, code)
            if problem:
                return {"error": problem}
        agreed = now().astimezone(UTC).strftime("%Y-%m-%dT%H:%MZ")
        try:
            wanted = parse_local_time(start, backend)
            owed = check_unpaid(backend, number, unpaid, now) if unpaid else []
            booking, customer = book(
                backend,
                found,
                wanted,
                number,
                first_name,
                last_name,
                note,
                now=now,
                sms_consent=f"{agreed} in chat" if texts_ok else None,
                max_upcoming=MAX_UPCOMING,
            )
        except UnpaidLimit as error:
            return {"error": UNPAID.format(message=error)}
        except BookingError as error:
            return {"error": TOOL_MESSAGES[error.code]}
        except (SquareError, ValueError) as error:
            return {"error": str(error)}

        show_booking("booked", booking)
        result = {
            "booked": True,
            "reference": booking.reference,
            "service": found.name,
            "when": _label(booking.start_at.astimezone(tz)),
            "client": customer.display_name,
        }
        if owed and unpaid:
            result["heads_up"] = HEADS_UP.format(message=unpaid_heads_up(owed, backend, unpaid))
        return result

    @tool
    def find_my_bookings(phone: str | None = None, reference: str | None = None) -> dict:
        """Look up a client's upcoming bookings, to tell them when they're booked or before
        changing one.

        Args:
            phone: The phone number the booking is under (ignored when the channel already
                knows it).
            reference: The booking reference from their confirmation, like 7KQ2XD. Needed
                unless the channel already knows the client's number.
        """
        number = client_phone(phone)
        if not number:
            return {"error": NEED_PHONE}
        try:
            if verified_phone:
                bookings = upcoming_bookings(backend, number, now)
                if reference:
                    bookings = [find_booking(backend, number, reference, now)]
                return {"bookings": [describe(b) for b in bookings]}
            if not reference:
                return {"error": NEED_REFERENCE}
            return {"bookings": [describe(find_booking(backend, number, reference, now))]}
        except BookingError as error:
            return {"error": TOOL_MESSAGES[error.code]}
        except (SquareError, ValueError) as error:
            return {"error": str(error)}

    @tool
    def cancel_booking(reference: str, phone: str | None = None) -> dict:
        """Cancel a booking. Only call this after the client has clearly confirmed which
        booking to cancel.

        Args:
            reference: The booking reference, like 7KQ2XD.
            phone: The phone number the booking is under (ignored when the channel already
                knows it).
        """
        number = client_phone(phone)
        if not number:
            return {"error": NEED_PHONE}
        try:
            booking = cancel(backend, number, reference, now)
        except BookingError as error:
            return {"error": TOOL_MESSAGES[error.code]}
        except (SquareError, ValueError) as error:
            return {"error": str(error)}
        show_booking("cancelled", booking)
        return {"cancelled": True} | describe(booking)

    @tool
    def reschedule_booking(reference: str, new_start: str, phone: str | None = None) -> dict:
        """Move a booking to another time for the same service. Only call this after
        checking the time with find_open_slots and getting a clear yes from the client.

        Args:
            reference: The booking reference, like 7KQ2XD.
            new_start: New start time exactly as returned by find_open_slots,
                YYYY-MM-DDTHH:MM local.
            phone: The phone number the booking is under (ignored when the channel already
                knows it).
        """
        number = client_phone(phone)
        if not number:
            return {"error": NEED_PHONE}
        try:
            wanted = parse_local_time(new_start, backend)
            booking = reschedule(backend, number, reference, wanted, now)
        except BookingError as error:
            return {"error": TOOL_MESSAGES[error.code]}
        except (SquareError, ValueError) as error:
            return {"error": str(error)}
        show_booking("moved", booking)
        return {"rescheduled": True} | describe(booking)

    tools = [
        list_services,
        find_open_slots,
        lookup_client,
        book_appointment,
        find_my_bookings,
        cancel_booking,
        reschedule_booking,
    ]
    return [send_booking_code, join_waitlist, *tools] if needs_code else tools
