"""The owner's assistant tools: the whole shop's schedule, and booking or changing any
appointment on a client's behalf. Only reachable from the signed-in admin page.
"""

from collections.abc import Callable
from datetime import date, datetime
from typing import Any

from strands import tool

from agent_service.agents.cards import booking_card, schedule_card
from agent_service.agents.tools import TOOL_MESSAGES, _label, build_tools, resolve_service
from agent_service.booking import (
    BookingError,
    book,
    find_shop_booking,
    move,
    parse_local_time,
    service_for,
    shop_bookings,
    utc_now,
)
from agent_service.square.backend import BookingBackend
from agent_service.square.client import SquareError
from agent_service.square.models import Booking, Customer

MAX_SCHEDULE_DAYS = 14


def build_owner_tools(
    backend: BookingBackend,
    clock: Callable[[], datetime] | None = None,
    cards: list[dict] | None = None,
) -> list[Any]:
    """`cards` collects what the admin chat shows under the reply (agents/cards.py)."""
    tz = backend.tz
    now = clock or utc_now
    # Services and open times work the same as for clients, cards included.
    shared = {t.tool_name: t for t in build_tools(backend, clock=now, cards=cards)}

    def show_booking(status: str, booking: Booking, customer: Customer | None = None) -> None:
        if cards is None:
            return
        service = service_for(backend, booking)
        if customer is None and booking.customer_id:
            customer = backend.get_customers([booking.customer_id]).get(booking.customer_id)
        cards.append(
            booking_card(
                status,
                service.name if service else "Appointment",
                booking.start_at.astimezone(tz),
                booking.reference,
                customer.display_name if customer else None,
            )
        )

    def describe(booking: Booking, customer: Customer | None = None) -> dict:
        service = service_for(backend, booking)
        local = booking.start_at.astimezone(tz)
        out = {
            "reference": booking.reference,
            "service": service.name if service else "Appointment",
            "start": local.strftime("%Y-%m-%dT%H:%M"),
            "when": _label(local),
        }
        if customer:
            out["client"] = customer.display_name
            out["phone"] = customer.phone_number
        if booking.customer_note:
            out["note"] = booking.customer_note
        return out

    @tool
    def schedule(start_date: str, end_date: str | None = None) -> dict:
        """The shop's booked appointments, with client names and phone numbers.

        Args:
            start_date: First day, YYYY-MM-DD local.
            end_date: Last day (inclusive), YYYY-MM-DD. Defaults to start_date. At most 14
                days after start_date.
        """
        try:
            first = date.fromisoformat(start_date)
            last = date.fromisoformat(end_date) if end_date else first
        except ValueError:
            return {"error": "Dates must be YYYY-MM-DD."}
        if last < first or (last - first).days >= MAX_SCHEDULE_DAYS:
            return {"error": f"Ask for at most {MAX_SCHEDULE_DAYS} days, in order."}
        try:
            rows = shop_bookings(backend, first, last)
        except (SquareError, ValueError) as error:
            return {"error": str(error)}
        if cards is not None:
            rows_for_card = []
            for b, c in rows:
                service = service_for(backend, b)
                rows_for_card.append(
                    (
                        b.start_at.astimezone(tz),
                        c.display_name if c else "Unknown client",
                        service.name if service else "Appointment",
                        b.reference,
                    )
                )
            cards.append(schedule_card(first, last, rows_for_card))
        return {"bookings": [describe(b, c) for b, c in rows]}

    @tool
    def find_client(phone: str) -> dict:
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
        return {"found": True, "name": customer.display_name, "phone": customer.phone_number}

    @tool
    def book_for_client(
        service: str,
        start: str,
        phone: str,
        first_name: str | None = None,
        last_name: str | None = None,
        note: str | None = None,
    ) -> dict:
        """Book an appointment for a client.

        Args:
            service: Service name, e.g. "Clipper Cut".
            start: Start time exactly as returned by find_open_slots, YYYY-MM-DDTHH:MM local.
            phone: The client's phone number.
            first_name: Needed if the client is new.
            last_name: Optional.
            note: Optional note on the booking.
        """
        found = resolve_service(backend.list_services(), service)
        if isinstance(found, str):
            return {"error": found}
        try:
            booking, customer = book(
                backend,
                found,
                parse_local_time(start, backend),
                phone,
                first_name,
                last_name,
                note,
                now=now,
            )
        except BookingError as error:
            return {"error": TOOL_MESSAGES[error.code]}
        except (SquareError, ValueError) as error:
            return {"error": str(error)}
        show_booking("booked", booking, customer)
        return {"booked": True} | describe(booking, customer)

    @tool
    def cancel_booking(reference: str) -> dict:
        """Cancel any upcoming booking. Confirm with the owner first.

        Args:
            reference: The booking reference, like 7KQ2XD (from schedule).
        """
        try:
            booking = backend.cancel_booking(find_shop_booking(backend, reference, now))
        except BookingError as error:
            return {"error": TOOL_MESSAGES[error.code]}
        except (SquareError, ValueError) as error:
            return {"error": str(error)}
        show_booking("cancelled", booking)
        return {"cancelled": True} | describe(booking)

    @tool
    def reschedule_booking(reference: str, new_start: str) -> dict:
        """Move any upcoming booking to another open time for the same service.

        Args:
            reference: The booking reference, like 7KQ2XD (from schedule).
            new_start: New start time as returned by find_open_slots, YYYY-MM-DDTHH:MM local.
        """
        try:
            booking = find_shop_booking(backend, reference, now)
            moved = move(backend, booking, parse_local_time(new_start, backend), now)
        except BookingError as error:
            return {"error": TOOL_MESSAGES[error.code]}
        except (SquareError, ValueError) as error:
            return {"error": str(error)}
        show_booking("moved", moved)
        return {"rescheduled": True} | describe(moved)

    return [
        shared["list_services"],
        shared["find_open_slots"],
        schedule,
        find_client,
        book_for_client,
        cancel_booking,
        reschedule_booking,
    ]
