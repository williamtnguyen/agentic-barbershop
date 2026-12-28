"""Booking API for the web app: services, open days and times, booking, and managing a booking.

Managing a booking needs the client's phone number and the booking reference from their
confirmation. Phone numbers go in request bodies, never in URLs, so they stay out of logs.
"""

import calendar
import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field, field_validator

from agent_service import verification
from agent_service.appointment_texts import TextingBackend
from agent_service.booking import (
    BookingError,
    Clock,
    book,
    cancel,
    find_booking,
    next_opening,
    open_slots,
    opening_label,
    parse_local_time,
    reschedule,
    service_for,
)
from agent_service.human import HEADER as HUMAN_HEADER
from agent_service.human import NEEDED as HUMAN_NEEDED
from agent_service.human import valid_pass
from agent_service.payments import UnpaidLimit, UnpaidPolicy, check_unpaid, unpaid_heads_up
from agent_service.square.backend import BookingBackend
from agent_service.square.client import SquareError, normalize_phone
from agent_service.square.models import Booking, Service
from agent_service.texting import TextingError, textable
from agent_service.timing import in_context
from agent_service.waitlist import day_label, full_days

logger = logging.getLogger(__name__)
router = APIRouter()

SQUARE_DOWN = "Booking is unavailable right now. Try again in a moment."
# Upcoming bookings one phone number can hold online.
MAX_UPCOMING = 2

API_MESSAGES = {
    "slot_taken": "That time was just taken. Pick another time.",
    "name_required": "Add your first name to book.",
    "bad_time": "That time isn't valid. Pick a time from the list.",
    "not_found": "We couldn't find an upcoming booking with that phone number and reference.",
    "same_time": "Your booking is already at that time.",
    "too_many": f"This number already has {MAX_UPCOMING} upcoming bookings. "
    "Change or cancel one first.",
}
# Status for a client who owes for too many cuts (the message says what and how to pay).
UNPAID_STATUS = status.HTTP_402_PAYMENT_REQUIRED
VERIFY_FIRST = "verify_phone"
CODE_NOT_SENT = "We couldn't send a code just now. Try again in a minute."
NOT_US = "We can only text US mobile numbers. Enter a US number to book."
BAD_CODE = "That code didn't match or has expired. Check it, or send a new one."
OPTED_OUT = (
    "This number replied STOP to our texts, so we can't send a code. "
    "Text START to the number we texted from, then try again."
)
CANT_CHANGE = "This booking can't be changed online. Text or call the shop."


def get_backend(request: Request) -> BookingBackend:
    return request.app.state.get_backend()


def get_clock(request: Request) -> Clock:
    return request.app.state.clock


def get_texting(request: Request) -> TextingBackend | None:
    """The texting backend when texting is on: then bookings need a verified phone."""
    backend = request.app.state.get_backend()
    return backend if isinstance(backend, TextingBackend) else None


def get_unpaid_policy(request: Request) -> UnpaidPolicy:
    return request.app.state.get_unpaid_policy()


def get_verification_key(request: Request) -> bytes:
    return request.app.state.get_verification_key()


def require_human(request: Request) -> None:
    """A solved bot check (human.py), when TURNSTILE_SECRET_KEY is set."""
    state = request.app.state
    if not state.get_turnstile_secret():
        return
    key = state.get_verification_key()
    if not valid_pass(key, request.headers.get(HUMAN_HEADER), state.clock()):
        raise HTTPException(status.HTTP_428_PRECONDITION_REQUIRED, HUMAN_NEEDED)


Human = Depends(require_human)


Backend = Annotated[BookingBackend, Depends(get_backend)]
Texting = Annotated[TextingBackend | None, Depends(get_texting)]
VerificationKey = Annotated[bytes, Depends(get_verification_key)]
Now = Annotated[Clock, Depends(get_clock)]
Unpaid = Annotated[UnpaidPolicy, Depends(get_unpaid_policy)]


class ServiceOut(BaseModel):
    id: str
    name: str
    minutes: int
    price: str
    description: str | None = None


class TimeSlot(BaseModel):
    start: str  # YYYY-MM-DDTHH:MM, shop-local
    label: str


class OpenTimes(BaseModel):
    service_id: str
    date: date
    slots: list[TimeSlot]


class OpenDays(BaseModel):
    service_id: str
    month: str
    days: list[date]


class NextOpening(BaseModel):
    service_id: str
    start: str | None  # YYYY-MM-DDTHH:MM, shop-local; None when nothing is open for a month
    label: str | None  # "Today, 3:30 PM"
    openings_this_week: int  # appointments that still fit, today and the next 6 days


class CodeRequest(BaseModel):
    phone: str

    @field_validator("phone")
    @classmethod
    def _phone(cls, value: str) -> str:
        return normalize_phone(value)


class CodeSent(BaseModel):
    required: bool  # False while texting is off: book without a code
    token: str | None = None  # send back with the code


class Verification(BaseModel):
    code: str = Field(max_length=12)
    token: str = Field(max_length=200)


class BookingRequest(BaseModel):
    service_id: str = Field(min_length=1)
    start: str = Field(min_length=1)
    phone: str
    first_name: str = Field(min_length=1, max_length=60)
    last_name: str | None = Field(default=None, max_length=60)
    note: str | None = Field(default=None, max_length=500)
    # Ticked "Text me updates and reminders" (optional, never pre-ticked). Recorded on the client's
    # Square profile; texts only go to clients who agreed.
    sms_consent: bool = False
    # The texted code and its slip from POST /bookings/code; needed while texting is on.
    verification: Verification | None = None

    @field_validator("phone")
    @classmethod
    def _valid_phone(cls, value: str) -> str:
        return normalize_phone(value)

    @field_validator("first_name", "last_name", "note")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None


class BookingOut(BaseModel):
    booking_id: str
    reference: str
    service: str
    start: str
    when: str
    client: str
    # Set when the client still owes for an earlier cut: what, and how to sort it out.
    heads_up: str | None = None


class ManageRequest(BaseModel):
    phone: str
    reference: str = Field(min_length=4, max_length=40)

    @field_validator("phone")
    @classmethod
    def _valid_phone(cls, value: str) -> str:
        return normalize_phone(value)


class RescheduleRequest(ManageRequest):
    start: str = Field(min_length=1)


class ManagedBooking(BaseModel):
    reference: str
    service_id: str | None
    service: str
    start: str
    when: str
    status: str  # "booked" or "cancelled"


def _service(backend: BookingBackend, service_id: str) -> Service:
    try:
        services = backend.list_services()
    except SquareError as error:
        logger.exception("listing services failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    for service in services:
        if service.variation_id == service_id:
            return service
    raise HTTPException(status.HTTP_404_NOT_FOUND, "That service isn't available.")


def _managed(backend: BookingBackend, booking: Booking) -> ManagedBooking:
    service = service_for(backend, booking)
    local = booking.start_at.astimezone(backend.tz)
    return ManagedBooking(
        reference=booking.reference,
        service_id=booking.service_variation_id,
        service=service.name if service else "Appointment",
        start=local.strftime("%Y-%m-%dT%H:%M"),
        when=local.strftime("%A, %B %-d at %-I:%M %p"),
        status="booked" if booking.is_active else "cancelled",
    )


def _booking_error(error: BookingError) -> HTTPException:
    code = {
        "slot_taken": status.HTTP_409_CONFLICT,
        "same_time": status.HTTP_409_CONFLICT,
        "not_found": status.HTTP_404_NOT_FOUND,
    }.get(error.code, status.HTTP_422_UNPROCESSABLE_CONTENT)
    return HTTPException(code, API_MESSAGES[error.code])


def _square_failure(error: SquareError, action: str) -> HTTPException:
    logger.exception("%s failed", action)
    if error.rejected:
        return HTTPException(status.HTTP_409_CONFLICT, CANT_CHANGE)
    return HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN)


def _time_label(slot_start) -> str:
    return slot_start.strftime("%-I:%M %p")


def by_price(services: list[Service]) -> list[Service]:
    """Priciest first (the full cut leads, so the page's soonest opening is for it); a
    service without a set price goes last. Ties keep Square's order."""
    return sorted(services, key=lambda s: (s.price_cents is None, -(s.price_cents or 0)))


@router.get("/services")
def list_services(backend: Backend) -> list[ServiceOut]:
    """The services, priciest first."""
    try:
        services = backend.list_services()
    except SquareError as error:
        logger.exception("listing services failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    return [
        ServiceOut(
            id=s.variation_id,
            name=s.name,
            minutes=s.duration_minutes,
            price=s.price_display,
            description=s.description,
        )
        for s in by_price(services)
    ]


@router.get("/availability/next")
def next_openings(backend: Backend, now: Now) -> list[NextOpening]:
    """For each service, the soonest opening and how many appointments still fit this week."""
    try:
        services = backend.list_services()
        with ThreadPoolExecutor(max_workers=4) as pool:
            # Each in the request's context, so its Square time counts (timing.py).
            look = in_context(lambda s: next_opening(backend, s, now))
            found = list(pool.map(look, services))
    except SquareError as error:
        logger.exception("availability overview failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    tz = backend.tz
    today = now().astimezone(tz).date()
    out = []
    for service, (slot, count) in zip(services, found, strict=True):
        local = slot.local_start(tz) if slot else None
        out.append(
            NextOpening(
                service_id=service.variation_id,
                start=local.strftime("%Y-%m-%dT%H:%M") if local else None,
                label=opening_label(local, today) if local else None,
                openings_this_week=count,
            )
        )
    return out


class WaitlistDay(BaseModel):
    date: date
    label: str  # "Sun, Dec 13"


class WaitlistDays(BaseModel):
    available: bool  # the waitlist needs texting, which needs the shop's number
    days: list[WaitlistDay]


class WaitlistRequest(BaseModel):
    phone: str
    day: date
    first_name: str | None = Field(default=None, max_length=50)
    verification: Verification | None = None

    @field_validator("phone")
    @classmethod
    def _phone(cls, value: str) -> str:
        return normalize_phone(value)


WAITLIST_OFF = "The waitlist needs texting, which isn't set up yet."
NOT_FULL = "That day isn't full, so there's nothing to wait for. Pick a time instead."
WAITLIST_NAME = "Add your first name to join the waitlist."


@router.get("/waitlist/days")
def waitlist_days(service_id: str, backend: Backend, texting: Texting, now: Now) -> WaitlistDays:
    """Full days in the coming weeks for a service, to offer the waitlist on."""
    if texting is None:
        return WaitlistDays(available=False, days=[])
    try:
        days = full_days(backend, _service(backend, service_id), now, texting.waitlist_days)
    except SquareError as error:
        logger.exception("waitlist days failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    return WaitlistDays(
        available=True, days=[WaitlistDay(date=d, label=day_label(d)) for d in days]
    )


@router.post("/waitlist", status_code=status.HTTP_201_CREATED, dependencies=[Human])
def join_waitlist(
    body: WaitlistRequest, backend: Backend, texting: Texting, key: VerificationKey, now: Now
) -> WaitlistDay:
    """Text the client if a spot opens on `day`. Needs the texted code, like booking."""
    if texting is None:
        raise HTTPException(status.HTTP_409_CONFLICT, WAITLIST_OFF)
    if body.verification is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, VERIFY_FIRST)
    if not verification.check(
        key, body.phone, body.verification.code, body.verification.token, now()
    ):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, BAD_CODE)
    today = now().astimezone(backend.tz).date()
    if not today <= body.day < today + timedelta(days=texting.waitlist_days):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, NOT_FULL)
    try:
        customer = backend.find_customer_by_phone(body.phone)
        if customer is None:
            if not (body.first_name or "").strip():
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, WAITLIST_NAME)
            customer = backend.create_customer(body.phone, body.first_name.strip())
        backend.set_waitlist_day(customer.id, body.day)
    except SquareError as error:
        logger.exception("joining the waitlist failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    return WaitlistDay(date=body.day, label=day_label(body.day))


@router.get("/availability/days")
def open_days(
    backend: Backend,
    now: Now,
    service_id: str,
    month: Annotated[str, Query(pattern=r"^\d{4}-\d{2}$")],
) -> OpenDays:
    """Days in a month (YYYY-MM) that have at least one open time."""
    service = _service(backend, service_id)
    try:
        year, mon = (int(part) for part in month.split("-"))
        first = date(year, mon, 1)
    except ValueError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid month.") from error
    last = date(year, mon, calendar.monthrange(year, mon)[1])
    try:
        slots = open_slots(backend, service, first, last, now)
    except SquareError as error:
        logger.exception("availability failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    days = sorted({s.local_start(backend.tz).date() for s in slots})
    return OpenDays(service_id=service_id, month=month, days=days)


@router.get("/availability")
def open_times(backend: Backend, now: Now, service_id: str, date: date) -> OpenTimes:
    """Open start times for a service on one day."""
    service = _service(backend, service_id)
    try:
        slots = open_slots(backend, service, date, date, now)
    except SquareError as error:
        logger.exception("availability failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    tz = backend.tz
    return OpenTimes(
        service_id=service_id,
        date=date,
        slots=[
            TimeSlot(
                start=s.local_start(tz).strftime("%Y-%m-%dT%H:%M"),
                label=_time_label(s.local_start(tz)),
            )
            for s in slots
        ],
    )


@router.get("/bookings/code")
def code_needed(texting: Texting) -> CodeSent:
    """Whether booking needs a texted code right now, so the form can say so up front."""
    return CodeSent(required=texting is not None)


@router.post("/bookings/code", dependencies=[Human])
def send_code(body: CodeRequest, texting: Texting, key: VerificationKey, now: Now) -> CodeSent:
    """Text a code that proves the client holds this phone. Not needed while texting is off."""
    if texting is None:
        return CodeSent(required=False)
    if not textable(body.phone):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, NOT_US)
    code, token = verification.issue(key, body.phone, now())
    try:
        sent = texting.texter.send(
            body.phone, verification.code_text(texting.shop_name, code, texting.site_url)
        )
    except TextingError as error:
        logger.exception("sending a code failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, CODE_NOT_SENT) from error
    if not sent:
        raise HTTPException(status.HTTP_409_CONFLICT, OPTED_OUT)
    return CodeSent(required=True, token=token)


@router.post("/bookings", status_code=status.HTTP_201_CREATED, dependencies=[Human])
def create_booking(
    body: BookingRequest,
    backend: Backend,
    texting: Texting,
    key: VerificationKey,
    now: Now,
    unpaid: Unpaid,
) -> BookingOut:
    if texting is not None:
        if body.verification is None:
            raise HTTPException(status.HTTP_403_FORBIDDEN, VERIFY_FIRST)
        if not verification.check(
            key, body.phone, body.verification.code, body.verification.token, now()
        ):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, BAD_CODE)
    service = _service(backend, body.service_id)
    try:
        start = parse_local_time(body.start, backend)
        owed = check_unpaid(backend, body.phone, unpaid, now)
        booking, customer = book(
            backend,
            service,
            start,
            body.phone,
            body.first_name,
            body.last_name,
            body.note,
            now=now,
            sms_consent=(
                f"{now().astimezone(UTC).strftime('%Y-%m-%dT%H:%MZ')} on the booking page"
                if body.sms_consent
                else None
            ),
            max_upcoming=MAX_UPCOMING,
        )
    except UnpaidLimit as error:
        raise HTTPException(UNPAID_STATUS, str(error)) from error
    except BookingError as error:
        raise _booking_error(error) from error
    except SquareError as error:
        logger.exception("booking failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error

    local = booking.start_at.astimezone(backend.tz)
    return BookingOut(
        booking_id=booking.id,
        reference=booking.reference,
        service=service.name,
        start=local.strftime("%Y-%m-%dT%H:%M"),
        when=local.strftime("%A, %B %-d at %-I:%M %p"),
        client=customer.display_name,
        heads_up=unpaid_heads_up(owed, backend, unpaid) or None,
    )


@router.post("/bookings/lookup")
def lookup_booking(body: ManageRequest, backend: Backend, now: Now) -> ManagedBooking:
    """Find an upcoming booking by phone number and reference."""
    try:
        return _managed(backend, find_booking(backend, body.phone, body.reference, now))
    except BookingError as error:
        raise _booking_error(error) from error
    except SquareError as error:
        raise _square_failure(error, "booking lookup") from error


@router.post("/bookings/cancel")
def cancel_booking(body: ManageRequest, backend: Backend, now: Now) -> ManagedBooking:
    try:
        return _managed(backend, cancel(backend, body.phone, body.reference, now))
    except BookingError as error:
        raise _booking_error(error) from error
    except SquareError as error:
        raise _square_failure(error, "cancel") from error


@router.post("/bookings/reschedule")
def reschedule_booking(body: RescheduleRequest, backend: Backend, now: Now) -> ManagedBooking:
    """Move a booking to another open time for the same service."""
    try:
        start = parse_local_time(body.start, backend)
        return _managed(backend, reschedule(backend, body.phone, body.reference, start, now))
    except BookingError as error:
        raise _booking_error(error) from error
    except SquareError as error:
        raise _square_failure(error, "reschedule") from error
