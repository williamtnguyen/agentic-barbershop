"""Booking rules shared by the agent's tools and the booking API.

Square stays the source of truth: availability is always read live, and a slot is
re-checked right before booking.
"""

import logging
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Literal

from agent_service.square.backend import BookingBackend
from agent_service.square.client import SquareError
from agent_service.square.models import Booking, Customer, Service, Slot, booking_reference
from agent_service.square.profiles import bookings_of
from agent_service.square.times import day_range

logger = logging.getLogger(__name__)

Clock = Callable[[], datetime]


def utc_now() -> datetime:
    return datetime.now(UTC)


class BookingError(Exception):
    """A problem the client can fix (not a Square or server failure)."""

    def __init__(
        self,
        code: Literal[
            "slot_taken", "name_required", "bad_time", "not_found", "same_time", "unpaid"
        ],
        message: str,
    ):
        super().__init__(message)
        self.code = code


def open_slots(
    backend: BookingBackend, service: Service, first: date, last: date, now: Clock = utc_now
) -> list[Slot]:
    """Open slots from the start of `first` to the end of `last` (local days), never in the past."""
    tz = backend.tz
    start = max(day_range(first, tz)[0], now().astimezone(tz))
    end = day_range(last, tz)[1]
    if end <= start:
        return []
    return backend.find_availability(service, start, end)


WEEK_DAYS = 7
"""How far ahead `next_opening` looks when the coming week is full."""
SOONEST_SEARCH_DAYS = 30


def fits_back_to_back(slots: list[Slot], minutes: int) -> int:
    """How many appointments still fit: Square lists every possible start time, and these
    overlap, so count the most that can be booked one after another (earliest first)."""
    count, free_from = 0, None
    for slot in sorted(slots, key=lambda s: s.start_at):
        if free_from is None or slot.start_at >= free_from:
            count += 1
            free_from = slot.start_at + timedelta(minutes=slot.duration_minutes or minutes)
    return count


def next_opening(
    backend: BookingBackend, service: Service, now: Clock = utc_now
) -> tuple[Slot | None, int]:
    """The soonest open slot for a service, and how many appointments still fit this week
    (today and the 6 days after). Past a full week it looks up to a month ahead."""
    today = now().astimezone(backend.tz).date()
    week_end = today + timedelta(days=WEEK_DAYS - 1)
    week = sorted(open_slots(backend, service, today, week_end, now), key=lambda s: s.start_at)
    if week:
        return week[0], fits_back_to_back(week, service.duration_minutes)
    later = open_slots(
        backend,
        service,
        week_end + timedelta(days=1),
        today + timedelta(days=SOONEST_SEARCH_DAYS),
        now,
    )
    return min(later, key=lambda s: s.start_at, default=None), 0


def opening_label(start: datetime, today: date) -> str:
    """'Today, 3:30 PM', 'Tomorrow, 10:00 AM', 'Thursday, 12:00 PM', or past a week
    'Mon, Dec 7, 10:00 AM'. `start` is shop-local."""
    days = (start.date() - today).days
    clock = start.strftime("%-I:%M %p")
    if days == 0:
        return f"Today, {clock}"
    if days == 1:
        return f"Tomorrow, {clock}"
    if days < WEEK_DAYS:
        return f"{start.strftime('%A')}, {clock}"
    return f"{start.strftime('%a, %b %-d')}, {clock}"


def parse_local_time(value: str, backend: BookingBackend) -> datetime:
    """Parse YYYY-MM-DDTHH:MM as shop-local time (an explicit offset is respected)."""
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError as error:
        raise BookingError("bad_time", "Times must look like 2026-11-28T11:30.") from error
    return parsed.astimezone(backend.tz) if parsed.tzinfo else parsed.replace(tzinfo=backend.tz)


def book(
    backend: BookingBackend,
    service: Service,
    start: datetime,
    phone: str,
    first_name: str | None = None,
    last_name: str | None = None,
    note: str | None = None,
    now: Clock = utc_now,
    sms_consent: str | None = None,
    max_upcoming: int | None = None,
) -> tuple[Booking, Customer]:
    """Re-check the slot, find or create the client, then book.

    `sms_consent` ("2026-12-03T06:50Z on the booking page") records that the client agreed
    to texts. It's saved before the booking, so the confirmation text can go out; if saving
    it fails, the booking still goes ahead and the client just isn't texted.

    `max_upcoming` caps how many upcoming bookings one phone number can hold, so nobody
    fills the day; the owner books without a cap.

    Asking again for a time the client already holds returns that booking instead of an
    error, so a repeated request (an agent retrying a tool call, a double-tapped button)
    never books twice.

    Raises BookingError for problems the client can fix, SquareError for Square failures
    and ValueError for an invalid phone number.
    """
    day = start.astimezone(backend.tz).date()
    slot = next(
        (s for s in open_slots(backend, service, day, day, now) if s.start_at == start), None
    )
    customer = backend.find_customer_by_phone(phone)
    if slot is None:
        held = customer and next(
            (
                b
                for b in upcoming_bookings(backend, phone, now)
                if b.start_at == start and b.service_variation_id == service.variation_id
            ),
            None,
        )
        if held:
            return held, customer
        raise BookingError("slot_taken", "That time isn't open.")

    if (
        customer is not None
        and max_upcoming is not None
        and len(upcoming_bookings(backend, phone, now)) >= max_upcoming
    ):
        raise BookingError("too_many", f"This number already has {max_upcoming} upcoming bookings.")
    if customer is None:
        if not first_name:
            raise BookingError("name_required", "A first name is needed for a new client.")
        customer = backend.create_customer(phone, first_name, last_name)
    if sms_consent:
        try:
            backend.record_sms_consent(customer.id, sms_consent)
        except SquareError:
            logger.exception("recording text consent failed")
    return backend.create_booking(slot, customer.id, note), customer


# Square lists at most 31 days of bookings per request, which is also as far ahead as
# clients can manage their bookings online.
UPCOMING_WINDOW = timedelta(days=31)


def normalize_reference(reference: str) -> str:
    """Accept '#7kq2xd', '7KQ2XD ' or the full booking ID."""
    return booking_reference(reference)


def upcoming_bookings(backend: BookingBackend, phone: str, now: Clock = utc_now) -> list[Booking]:
    """The client's active bookings from now on, soonest first, from every profile with
    their number (square/profiles.py). Empty for an unknown phone."""
    profiles = backend.find_customers_by_phone(phone)
    if not profiles:
        return []
    start = now()
    bookings = bookings_of(backend, profiles, start, start + UPCOMING_WINDOW)
    return sorted((b for b in bookings if b.is_active), key=lambda b: b.start_at)


def find_booking(
    backend: BookingBackend, phone: str, reference: str, now: Clock = utc_now
) -> Booking:
    """The client's upcoming booking with this reference.

    Both must match: the phone finds the client, the reference picks one of their bookings.
    Someone who only knows a phone number can't see or change that person's bookings.
    """
    wanted = normalize_reference(reference)
    for booking in upcoming_bookings(backend, phone, now):
        if wanted and booking.reference == wanted:
            return booking
    raise BookingError("not_found", "No upcoming booking matches that phone number and reference.")


def service_for(backend: BookingBackend, booking: Booking) -> Service | None:
    return next(
        (s for s in backend.list_services() if s.variation_id == booking.service_variation_id),
        None,
    )


def cancel(backend: BookingBackend, phone: str, reference: str, now: Clock = utc_now) -> Booking:
    return backend.cancel_booking(find_booking(backend, phone, reference, now))


def reschedule(
    backend: BookingBackend,
    phone: str,
    reference: str,
    new_start: datetime,
    now: Clock = utc_now,
) -> Booking:
    """Move a client's booking to another open time for the same service."""
    return move(backend, find_booking(backend, phone, reference, now), new_start, now)


# --- For the owner: any booking at the shop, no client check ------------------------


# Days per Square booking search; its limit is 31 days, and a day can span a DST change.
SHOP_SEARCH_DAYS = 30


def shop_bookings(
    backend: BookingBackend, first: date, last: date
) -> list[tuple[Booking, Customer | None]]:
    """Active bookings from the start of `first` to the end of `last` (local days), with
    their clients, soonest first. Square searches at most 31 days at a time, so a longer
    range (a month view) is read in pieces."""
    found: dict[str, Booking] = {}
    piece = first
    while piece <= last:
        piece_end = min(piece + timedelta(days=SHOP_SEARCH_DAYS - 1), last)
        start, end = day_range(piece, backend.tz)[0], day_range(piece_end, backend.tz)[1]
        for b in backend.list_bookings(start, end):
            if b.is_active:
                found[b.id] = b
        piece = piece_end + timedelta(days=1)
    bookings = sorted(found.values(), key=lambda b: b.start_at)
    customers = backend.get_customers([b.customer_id for b in bookings if b.customer_id])
    return [(b, customers.get(b.customer_id or "")) for b in bookings]


def find_shop_booking(backend: BookingBackend, reference: str, now: Clock = utc_now) -> Booking:
    """Any upcoming booking at the shop with this reference."""
    wanted = normalize_reference(reference)
    start = now()
    for booking in backend.list_bookings(start, start + UPCOMING_WINDOW):
        if wanted and booking.is_active and booking.reference == wanted:
            return booking
    raise BookingError("not_found", "No upcoming booking has that reference.")


def move(
    backend: BookingBackend, booking: Booking, new_start: datetime, now: Clock = utc_now
) -> Booking:
    """Move a booking to another open time for the same service."""
    if booking.start_at == new_start:
        raise BookingError("same_time", "The booking is already at that time.")
    service = service_for(backend, booking)
    if service is None:
        raise BookingError("not_found", "That booking's service is no longer offered.")
    day = new_start.astimezone(backend.tz).date()
    slot = next(
        (s for s in open_slots(backend, service, day, day, now) if s.start_at == new_start), None
    )
    if slot is None:
        raise BookingError("slot_taken", "That time isn't open.")
    return backend.reschedule_booking(booking, slot)
