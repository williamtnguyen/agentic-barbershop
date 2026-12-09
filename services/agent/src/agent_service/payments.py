"""Whether each booking is paid, marking it paid or unpaid, and reminding clients who
haven't paid.

Square keeps the money record, as it does bookings. A card taken in the Square app is
already there; cash, Venmo or Zelle the owner records as an "external" payment against the
booking, which Square files with the shop's sales at no fee. Nothing is stored anywhere else.

A booking counts as paid when Square holds a completed payment, not refunded in full, that
  - names the booking (its reference ID, which is what this app records), or
  - belongs to the booking's client and was taken on the day of the appointment (a card
    tapped in the Square app with the client attached to the sale).
"""

import logging
from datetime import datetime, timedelta

from agent_service.booking import Clock, shop_bookings, utc_now
from agent_service.square.backend import BookingBackend
from agent_service.square.client import SquareError
from agent_service.square.models import Booking, Payment
from agent_service.square.times import day_range

logger = logging.getLogger(__name__)

# What the owner can record. A card goes through the Square app, which records it itself.
METHODS = ("Venmo", "Zelle", "Cash", "Other")
UNDO_REASON = "Marked unpaid by the owner"


class PaymentError(Exception):
    """Something the owner can sort out (not a Square failure)."""


def _window(bookings: list[Booking], backend: BookingBackend, now: datetime):
    """From the first booking's day to now (or the last booking's day, if later): a
    payment is recorded on the day or after, and sometimes in advance."""
    tz = backend.tz
    first = min(b.start_at for b in bookings).astimezone(tz).date()
    last = max(b.start_at for b in bookings).astimezone(tz).date()
    start = day_range(first - timedelta(days=1), tz)[0]
    end = max(day_range(last, tz)[1], now + timedelta(minutes=1))
    return start, end


def _matches(payment: Payment, booking: Booking, backend: BookingBackend) -> bool:
    if not payment.counts:
        return False
    if payment.reference_id == booking.id:
        return True
    tz = backend.tz
    return (
        payment.reference_id is None
        and booking.customer_id is not None
        and payment.customer_id == booking.customer_id
        and payment.created_at.astimezone(tz).date() == booking.start_at.astimezone(tz).date()
    )


def payments_for(
    backend: BookingBackend, bookings: list[Booking], now: Clock = utc_now
) -> dict[str, Payment | None] | None:
    """Each booking's payment (None if unpaid), by booking ID. None overall if Square's
    payments can't be read, such as before the owner reconnects Square with payment access."""
    if not bookings:
        return {}
    try:
        payments = backend.list_payments(*_window(bookings, backend, now()))
    except SquareError:
        logger.warning("couldn't read payments", exc_info=True)
        return None
    return {b.id: next((p for p in payments if _matches(p, b, backend)), None) for b in bookings}


def mark_paid(
    backend: BookingBackend,
    booking: Booking,
    method: str,
    amount_cents: int,
    now: Clock = utc_now,
) -> Payment:
    """Record that the client paid outside Square. Already paid: returns that payment, so a
    double tap records nothing twice."""
    if method not in METHODS:
        raise PaymentError(f"Choose how they paid: {', '.join(METHODS)}.")
    if amount_cents <= 0:
        raise PaymentError("Enter how much they paid.")
    existing = (payments_for(backend, [booking], now) or {}).get(booking.id)
    if existing is not None:
        return existing
    return backend.record_payment(
        booking, amount_cents, method, f"{method} for booking #{booking.reference}"
    )


def mark_unpaid(backend: BookingBackend, booking: Booking, now: Clock = utc_now) -> None:
    """Undo payments recorded against this booking (Square shows them as refunded)."""
    payment = (payments_for(backend, [booking], now) or {}).get(booking.id)
    if payment is None:
        return
    if payment.reference_id != booking.id:
        raise PaymentError(
            "This was paid by card in the Square app. Refund it there if you need to."
        )
    backend.refund_payment(payment, UNDO_REASON)


def send_payment_reminders(
    texts, backend: BookingBackend, handles: str, now: Clock = utc_now
) -> int:
    """Text yesterday's clients (shop-local days) who haven't paid how to pay. Returns how
    many were sent. Each booking gets one reminder: only yesterday's are ever checked.

    If Square's payments can't be read, nobody is texted: better no reminder than one to a
    client who already paid.
    """
    if not handles.strip():
        return 0
    yesterday = now().astimezone(backend.tz).date() - timedelta(days=1)
    rows = shop_bookings(backend, yesterday, yesterday)
    paid = payments_for(backend, [b for b, _ in rows], now)
    if paid is None:
        return 0
    return sum(
        texts.payment_reminder(booking, handles, customer)
        for booking, customer in rows
        if paid.get(booking.id) is None
    )
