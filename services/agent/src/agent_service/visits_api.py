"""The Visits tab: sign in with phone number and a booking reference, then see your visits."""

import logging
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, status
from pydantic import BaseModel, Field, field_validator

from agent_service.booking import service_for
from agent_service.booking_api import SQUARE_DOWN, Backend, Human, Now, Unpaid, VerificationKey
from agent_service.payments import payments_for
from agent_service.square.client import SquareError, normalize_phone
from agent_service.visits import SESSION_TTL, History, history, issue_session, session_phone

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/visits")

SESSION_HEADER = "X-Visits-Session"
NO_MATCH = (
    "No cut from the past year matches that phone number and reference. Use the reference "
    "of a cut you've already had, or ask us for a sign-in link."
)
SIGNED_OUT = "You're signed out. Sign in again to see your visits."
# Past visits listed, newest first; the count covers the whole year.
PAST_SHOWN = 20


class SignIn(BaseModel):
    phone: str
    reference: str = Field(min_length=1, max_length=64)

    @field_validator("phone")
    @classmethod
    def _valid_phone(cls, value: str) -> str:
        return normalize_phone(value)


class UpcomingVisit(BaseModel):
    reference: str
    service_id: str | None
    service: str
    start: str  # shop-local, YYYY-MM-DDTHH:MM
    when: str


class PastVisit(BaseModel):
    reference: str
    service_id: str | None
    service: str
    date: date
    note: str | None
    # Paid or not, only for visits since the shop started tracking payments, and only
    # when Square's payments can be read; otherwise None and nothing is shown.
    paid: bool | None


class Visits(BaseModel):
    first_name: str | None
    client_since: date | None
    visits_this_year: int
    upcoming: list[UpcomingVisit]
    past: list[PastVisit]


class Session(BaseModel):
    token: str
    expires_in: int
    visits: Visits


def _visits(backend: Backend, found: History, now: Now, unpaid: Unpaid) -> Visits:
    tz = backend.tz
    shown = found.past[:PAST_SHOWN]
    since = unpaid.since
    tracked = [b for b in shown if since and b.start_at.astimezone(tz).date() >= since]
    paid = payments_for(backend, tracked, now) if tracked else {}

    def name(booking):
        service = service_for(backend, booking)
        return service.name if service else "Appointment"

    def paid_state(booking) -> bool | None:
        if paid is None or booking.id not in paid:
            return None
        return paid[booking.id] is not None

    return Visits(
        first_name=found.main.given_name if found.main else None,
        client_since=found.client_since,
        visits_this_year=len(found.past),
        upcoming=[
            UpcomingVisit(
                reference=b.reference,
                service_id=b.service_variation_id,
                service=name(b),
                start=b.start_at.astimezone(tz).strftime("%Y-%m-%dT%H:%M"),
                when=b.start_at.astimezone(tz).strftime("%A, %B %-d at %-I:%M %p"),
            )
            for b in found.upcoming
        ],
        past=[
            PastVisit(
                reference=b.reference,
                service_id=b.service_variation_id,
                service=name(b),
                date=b.start_at.astimezone(tz).date(),
                note=b.customer_note,
                paid=paid_state(b),
            )
            for b in shown
        ],
    )


@router.post("/session", dependencies=[Human])
def sign_in(
    body: SignIn, backend: Backend, key: VerificationKey, now: Now, unpaid: Unpaid
) -> Session:
    """Sign in with a phone number and the reference of a cut from the past year."""
    try:
        found = history(backend, body.phone, now)
        if not found.has_past_reference(body.reference):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, NO_MATCH)
        visits = _visits(backend, found, now, unpaid)
    except SquareError as error:
        logger.exception("visits sign-in failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    return Session(
        token=issue_session(key, body.phone, now()),
        expires_in=int(SESSION_TTL.total_seconds()),
        visits=visits,
    )


@router.get("")
def your_visits(
    backend: Backend,
    key: VerificationKey,
    now: Now,
    unpaid: Unpaid,
    session: Annotated[str | None, Header(alias=SESSION_HEADER)] = None,
) -> Visits:
    """The signed-in client's upcoming bookings and past year of visits."""
    phone = session_phone(key, session, now())
    if phone is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, SIGNED_OUT)
    try:
        return _visits(backend, history(backend, phone, now), now, unpaid)
    except SquareError as error:
        logger.exception("reading visits failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
