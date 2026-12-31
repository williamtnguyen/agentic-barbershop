"""A small API for the owner's assistant to reconcile payments: list unpaid appointments,
mark one paid with the transaction it was paid with (Venmo, Zelle, Apple Cash, cash), and
undo a mark. docs/PAYMENTS_API.md shows the calls.

It takes its own key, not the admin sign-in, and the key can do these three things only.
The owner makes and revokes the key on the admin page; only its SHA-256 hash is kept (in
the data bucket), so a revoke takes effect on the next call. Calls are rate limited, every
change is logged, and nothing here texts or emails a client.

Square stays the record: a mark is an external payment against the booking, as on the admin
page, with the transaction named in its note. That note is how a repeated request is told
apart from a second payment, and how one transaction is kept from paying two appointments.
"""

import hashlib
import hmac
import json
import logging
import secrets
import uuid
from collections import deque
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal, Protocol

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field

from agent_service.booking import shop_bookings
from agent_service.booking_api import SQUARE_DOWN, Backend, Now
from agent_service.payments import PaymentError, mark_paid, payments_for, transaction_of
from agent_service.square.backend import BookingBackend
from agent_service.square.client import SquareError
from agent_service.square.models import Booking, Payment

logger = logging.getLogger(__name__)

KEY_PREFIX = "shop_pay_"
KEY_OBJECT = "payments-api/key.json"  # in the data bucket, outside anything served
CALLS_PER_MINUTE = 30  # per key: a reconciling run makes a few dozen calls at most
FAILURES_PER_MINUTE = 10  # wrong or revoked keys, per caller: slows guessing
MAX_DAYS = 120
REUSE_DAYS = 180  # how far back a transaction is looked for on another appointment
PAYMENTS_DOWN = "Square didn't answer about payments. Try again later."
BAD_KEY = "That key isn't valid. The owner can make a new one on the admin page."
SLOW_DOWN = "Too many requests. Wait a minute and try again."

# What a client can pay the owner with outside Square (payments.METHODS has the rest).
Method = Literal["Venmo", "Zelle", "Apple Cash", "Cash"]


# --- the key -----------------------------------------------------------------------------


class KeyStore(Protocol):
    def load(self) -> dict: ...

    def save(self, data: dict) -> None: ...


class MemoryKeyStore:
    def __init__(self) -> None:
        self.data: dict = {}

    def load(self) -> dict:
        return dict(self.data)

    def save(self, data: dict) -> None:
        self.data = dict(data)


class S3KeyStore:
    def __init__(self, bucket: str, client: Any = None) -> None:
        if client is None:
            import boto3

            client = boto3.client("s3")
        self._s3 = client
        self._bucket = bucket

    def load(self) -> dict:
        try:
            body = self._s3.get_object(Bucket=self._bucket, Key=KEY_OBJECT)["Body"].read()
            data = json.loads(body)
        except self._s3.exceptions.NoSuchKey:
            return {}
        return data if isinstance(data, dict) else {}

    def save(self, data: dict) -> None:
        self._s3.put_object(
            Bucket=self._bucket,
            Key=KEY_OBJECT,
            Body=json.dumps(data).encode(),
            ContentType="application/json",
        )


def _audit(action: str, hint: str, **fields: object) -> None:
    """One JSON line per change, for CloudWatch: what changed, on which booking, by which key
    (its last four characters). Search the API's logs for "payments-api-audit"."""
    line = {"action": action, "key": hint, **fields}
    # WARNING: Lambda drops INFO lines unless the log level is lowered.
    logger.warning("payments-api-audit %s", json.dumps(line, default=str, sort_keys=True))


def _digest(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


class KeyInfo(BaseModel):
    active: bool
    hint: str | None = None  # the key's last four characters, to tell keys apart
    created: datetime | None = None


class NewKey(KeyInfo):
    key: str  # shown once: only its hash is kept


def key_info(store: KeyStore) -> KeyInfo:
    data = store.load()
    if not data.get("sha256"):
        return KeyInfo(active=False)
    return KeyInfo(active=True, hint=data.get("hint"), created=data.get("created"))


def make_key(store: KeyStore, now: datetime) -> NewKey:
    """A new key, replacing any old one (which stops working at once)."""
    key = KEY_PREFIX + secrets.token_urlsafe(32)
    created = now.replace(microsecond=0)
    store.save({"sha256": _digest(key), "hint": key[-4:], "created": created.isoformat()})
    _audit("key made", key[-4:])
    return NewKey(active=True, hint=key[-4:], created=created, key=key)


def revoke_key(store: KeyStore) -> None:
    hint = store.load().get("hint")
    store.save({})
    _audit("key revoked", hint or "?")


def key_matches(store: KeyStore, key: str) -> str | None:
    """The key's hint if it's the current key, else None."""
    data = store.load()
    expected = data.get("sha256")
    if not expected or not key.startswith(KEY_PREFIX):
        return None
    return data.get("hint") if hmac.compare_digest(_digest(key), expected) else None


# --- rate limits -------------------------------------------------------------------------


class RateLimiter:
    """At most `limit` events per caller in any minute. In memory: each running copy of the
    API counts its own (API Gateway's throttle caps them all together)."""

    def __init__(self, limit: int) -> None:
        self.limit = limit
        self._seen: dict[str, deque[datetime]] = {}

    def allow(self, who: str, now: datetime) -> bool:
        seen = self._seen.setdefault(who, deque())
        while seen and seen[0] <= now - timedelta(minutes=1):
            seen.popleft()
        if len(seen) >= self.limit:
            return False
        seen.append(now)
        return True


def get_key_store(request: Request) -> KeyStore:
    return request.app.state.get_payments_key_store()


Keys = Annotated[KeyStore, Depends(get_key_store)]


def _caller(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    return forwarded.split(",")[0].strip() or (request.client.host if request.client else "?")


def require_payments_key(
    request: Request, store: Keys, now: Now, authorization: Annotated[str, Header()] = ""
) -> str:
    """The key's hint, for the change log. 401 for a wrong key, 429 when too fast."""
    state = request.app.state
    at = now()
    scheme, _, key = authorization.partition(" ")
    hint = key_matches(store, key) if scheme.lower() == "bearer" else None
    if hint is None:
        if not state.payments_failures.allow(_caller(request), at):
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, SLOW_DOWN)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, BAD_KEY)
    if not state.payments_calls.allow(hint, at):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, SLOW_DOWN)
    return hint


KeyHint = Annotated[str, Depends(require_payments_key)]

router = APIRouter(prefix="/reconcile", tags=["payments API"])


# --- list unpaid -------------------------------------------------------------------------


class UnpaidAppointment(BaseModel):
    id: str  # the booking ID: what the other two calls take
    reference: str  # the booking ref the client sees, such as "#A1B2C3"
    client: str | None  # the name on the booking; no phone or email
    start: str  # YYYY-MM-DDTHH:MM, shop-local
    service: str | None
    price_cents: int | None


class UnpaidList(BaseModel):
    timezone: str
    appointments: list[UnpaidAppointment]  # oldest first


@router.get("/unpaid")
def list_unpaid(
    _: KeyHint,
    backend: Backend,
    now: Now,
    days: Annotated[int, Query(ge=1, le=MAX_DAYS)] = 60,
) -> UnpaidList:
    """Appointments from the last `days` days (today's that have started included) with no
    payment in Square."""
    at = now()
    today = at.astimezone(backend.tz).date()
    try:
        rows = [(b, c) for b, c in shop_bookings(backend, today - timedelta(days=days), today)]
        rows = [(b, c) for b, c in rows if b.start_at <= at]
        services = {s.variation_id: s for s in backend.list_services()}
    except SquareError as error:
        logger.exception("listing unpaid bookings failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    paid = payments_for(backend, [b for b, _ in rows], now)
    if paid is None:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, PAYMENTS_DOWN)
    unpaid = []
    for booking, customer in rows:
        if paid.get(booking.id) is not None:
            continue
        service = services.get(booking.service_variation_id)
        unpaid.append(
            UnpaidAppointment(
                id=booking.id,
                reference=f"#{booking.reference}",
                client=customer.display_name if customer else None,
                start=booking.start_at.astimezone(backend.tz).strftime("%Y-%m-%dT%H:%M"),
                service=service.name if service else None,
                price_cents=service.price_cents if service else None,
            )
        )
    unpaid.sort(key=lambda a: a.start)
    return UnpaidList(timezone=str(backend.tz), appointments=unpaid)


# --- mark paid ---------------------------------------------------------------------------


class MarkPaid(BaseModel):
    method: Method
    amount_cents: int = Field(gt=0, le=100_000)
    # The payment's ID in Venmo, Zelle or Apple Cash (for cash, anything unique, such as
    # "cash-2026-11-19-sam").
    transaction_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9._:\-]+$")
    # One transaction paying for more than one appointment (two cuts sent together).
    allow_shared: bool = False


class Marked(BaseModel):
    id: str
    payment_id: str
    method: str
    amount_cents: int
    transaction_id: str | None
    recorded: bool  # False: it was already marked with this transaction, nothing new


def _booking(backend: BookingBackend, booking_id: str) -> Booking:
    try:
        booking = backend.get_booking(booking_id)
    except SquareError as error:
        logger.exception("reading a booking failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    if booking is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No appointment has that ID.")
    return booking


def _payment_of(backend: BookingBackend, booking: Booking, now) -> Payment | None:
    paid = payments_for(backend, [booking], now)
    if paid is None:  # unreadable: never guess it's unpaid
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, PAYMENTS_DOWN)
    return paid.get(booking.id)


def _marked(booking: Booking, payment: Payment, recorded: bool) -> Marked:
    return Marked(
        id=booking.id,
        payment_id=payment.id,
        method=payment.method,
        amount_cents=payment.amount_cents,
        transaction_id=transaction_of(payment),
        recorded=recorded,
    )


def _recent_payments(backend: BookingBackend, at: datetime) -> list[Payment]:
    try:
        return backend.list_payments(at - timedelta(days=REUSE_DAYS), at + timedelta(minutes=1))
    except SquareError as error:
        logger.exception("reading payments failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, PAYMENTS_DOWN) from error


def _idempotency_key(booking: Booking, transaction_id: str, recent: list[Payment]) -> str:
    """The same for the same booking and transaction, so Square records a retry once. A
    mark undone and made again gets a new one (Square would hand back the refunded one)."""
    undone = sum(
        1
        for p in recent
        if p.reference_id == booking.id and transaction_of(p) == transaction_id and not p.counts
    )
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"reconcile:{booking.id}:{transaction_id}:{undone}"))


@router.put("/appointments/{booking_id}/payment")
def mark_appointment_paid(
    booking_id: str, body: MarkPaid, hint: KeyHint, backend: Backend, now: Now
) -> Marked:
    """Mark an appointment paid. The same request again changes nothing. 409 when it's
    already paid another way, or when the transaction already paid another appointment
    (unless `allow_shared`)."""
    booking = _booking(backend, booking_id)
    existing = _payment_of(backend, booking, now)
    if existing is not None:
        if transaction_of(existing) == body.transaction_id:
            return _marked(booking, existing, recorded=False)
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Already paid ({existing.method}, {existing.amount_cents} cents"
            + (f", transaction {transaction_of(existing)}" if transaction_of(existing) else "")
            + "). Undo that first to record a different payment.",
        )
    recent = _recent_payments(backend, now())
    others = [
        p.reference_id
        for p in recent
        if p.counts and p.reference_id != booking.id and transaction_of(p) == body.transaction_id
    ]
    if others and not body.allow_shared:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Transaction {body.transaction_id} already paid appointment {others[0]}. "
            "Send allow_shared: true if it paid for both.",
        )
    try:
        payment = mark_paid(
            backend,
            booking,
            body.method,
            body.amount_cents,
            now,
            transaction_id=body.transaction_id,
            idempotency_key=_idempotency_key(booking, body.transaction_id, recent),
        )
    except PaymentError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except SquareError as error:
        logger.exception("recording a payment failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, PAYMENTS_DOWN) from error
    _audit(
        "marked paid",
        hint,
        booking=booking.id,
        payment=payment.id,
        method=body.method,
        amount_cents=body.amount_cents,
        transaction=body.transaction_id,
        shared=bool(others),
    )
    return _marked(booking, payment, recorded=True)


# --- undo --------------------------------------------------------------------------------


@router.delete("/appointments/{booking_id}/payment")
def undo_appointment_payment(
    booking_id: str, hint: KeyHint, backend: Backend, now: Now
) -> Response:
    """Undo a mark this API made (Square shows it refunded). Nothing to undo: 204 anyway.
    A payment recorded another way (card, or on the admin page) is left alone: 409."""
    booking = _booking(backend, booking_id)
    payment = _payment_of(backend, booking, now)
    if payment is None:
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    if payment.reference_id != booking.id or transaction_of(payment) is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "That payment wasn't marked through this API. The owner can undo it in the app.",
        )
    try:
        backend.refund_payment(payment, "Mark undone by the owner's assistant")
    except SquareError as error:
        logger.exception("undoing a payment failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, PAYMENTS_DOWN) from error
    _audit(
        "undid mark",
        hint,
        booking=booking.id,
        payment=payment.id,
        transaction=transaction_of(payment),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
