"""Whether each booking is paid, marking it paid or unpaid, reminding clients who
haven't paid, and stopping online booking for clients who owe for too many cuts.

Square keeps the money record, as it does bookings. A card taken in the Square app is
already there; cash, Venmo or Zelle the owner records as an "external" payment against the
booking, which Square files with the shop's sales at no fee. Nothing is stored anywhere else.

A booking counts as paid when Square holds a completed payment, not refunded in full, that
  - names the booking (its reference ID, which is what this app records), or
  - belongs to the booking's client and was taken on the day of the appointment (a card
    tapped in the Square app with the client attached to the sale).
"""

import logging
from dataclasses import dataclass
from datetime import date, datetime, timedelta

from agent_service.booking import BookingError, Clock, shop_bookings, utc_now
from agent_service.square.backend import BookingBackend
from agent_service.square.client import SquareError
from agent_service.square.models import Booking, Payment, Service
from agent_service.square.profiles import bookings_of
from agent_service.square.times import day_range

logger = logging.getLogger(__name__)

# What the owner can record. A card goes through the Square app, which records it itself.
METHODS = ("Venmo", "Zelle", "Apple Cash", "Cash", "Other")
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


TXN = " · txn "  # how a payment's note names the transaction it was paid with


def transaction_of(payment: Payment) -> str | None:
    """The transaction a recorded payment names in its note (payments_api.py), if any."""
    note = payment.note or ""
    return note.split(TXN, 1)[1].strip() or None if TXN in note else None


def mark_paid(
    backend: BookingBackend,
    booking: Booking,
    method: str,
    amount_cents: int,
    now: Clock = utc_now,
    transaction_id: str | None = None,
    idempotency_key: str | None = None,
) -> Payment:
    """Record that the client paid outside Square. Already paid: returns that payment, so a
    double tap records nothing twice. A `transaction_id` (Venmo's, say) goes in the note."""
    if method not in METHODS:
        raise PaymentError(f"Choose how they paid: {', '.join(METHODS)}.")
    if amount_cents <= 0:
        raise PaymentError("Enter how much they paid.")
    existing = (payments_for(backend, [booking], now) or {}).get(booking.id)
    if existing is not None:
        return existing
    note = f"{method} for booking #{booking.reference}"
    if transaction_id:
        note += f"{TXN}{transaction_id}"
    return backend.record_payment(booking, amount_cents, method, note, idempotency_key)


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


# --- the unpaid limit -------------------------------------------------------------------

DEFAULT_CONTACT = "DM us on Instagram"
# How far back unpaid cuts are looked for; older ones are the owner's to chase.
UNPAID_LOOKBACK = timedelta(days=120)
SEARCH_STEP = timedelta(days=31)  # Square lists at most 31 days of bookings per request


@dataclass(frozen=True)
class UnpaidPolicy:
    """How many unpaid cuts a client can owe and still book online; one more stops it.

    `since` is the first day the owner marked payments: earlier cuts were never marked, so
    they don't count. Without it nothing is checked.
    """

    allowed: int = 2
    since: date | None = None
    handles: str = ""  # how to pay, as in payment reminders
    contact: str = DEFAULT_CONTACT  # how a client who already paid gets it cleared

    @property
    def on(self) -> bool:
        return self.since is not None

    @classmethod
    def from_settings(cls, settings) -> "UnpaidPolicy":
        return cls(
            settings.unpaid_allowed,
            settings.payments_tracked_from,
            settings.payment_handles,
            settings.unpaid_contact.strip() or DEFAULT_CONTACT,
        )


@dataclass(frozen=True)
class OwedCut:
    booking: Booking
    service: Service | None

    def label(self, backend: BookingBackend) -> str:
        """'Sat, Dec 6 Full Haircut ($40.00)'."""
        day = self.booking.start_at.astimezone(backend.tz).strftime("%a, %b %-d")
        if self.service is None:
            return f"{day} appointment"
        price = f" ({self.service.price_display})" if self.service.price_cents else ""
        return f"{day} {self.service.name}{price}"


class UnpaidLimit(BookingError):
    def __init__(self, cuts: list[OwedCut], message: str):
        super().__init__("unpaid", message)
        self.cuts = cuts


def owed_cuts(
    backend: BookingBackend, phone: str, policy: UnpaidPolicy, now: Clock = utc_now
) -> list[OwedCut]:
    """The client's unpaid cuts from earlier days (shop-local), oldest first.

    Cancelled bookings and no-shows owe nothing. Empty when the policy is off, the client is
    new, or Square's payments can't be read: better to let someone book than to block a
    client who paid.
    """
    if not policy.on or policy.since is None:
        return []
    profiles = backend.find_customers_by_phone(phone)  # all of them: one client
    if not profiles:
        return []
    tz = backend.tz
    at = now()
    start = max(day_range(policy.since, tz)[0], at - UNPAID_LOOKBACK)
    end = day_range(at.astimezone(tz).date(), tz)[0]
    bookings: list[Booking] = []
    while start < end:
        stop = min(start + SEARCH_STEP, end)
        bookings += bookings_of(backend, profiles, start, stop)
        start = stop
    past = sorted((b for b in bookings if b.is_active), key=lambda b: b.start_at)
    paid = payments_for(backend, past, now)
    if paid is None:
        return []
    services = {s.variation_id: s for s in backend.list_services()}
    return [
        OwedCut(b, services.get(b.service_variation_id)) for b in past if paid.get(b.id) is None
    ]


def _listed(cuts: list[OwedCut], backend: BookingBackend) -> str:
    labels = [c.label(backend) for c in cuts]
    return labels[0] if len(labels) == 1 else ", ".join(labels[:-1]) + " and " + labels[-1]


def _owed(cuts: list[OwedCut], backend: BookingBackend) -> str:
    """'your Sat, Nov 21 Beard Trim ($10.00)' or '2 cuts: ... and ...'."""
    if len(cuts) == 1:
        return f"your {_listed(cuts, backend)}"
    return f"{len(cuts)} cuts: {_listed(cuts, backend)}"


def _how_to_pay(policy: UnpaidPolicy) -> str:
    return f" ({policy.handles.strip()})" if policy.handles.strip() else ""


def _up_to(policy: UnpaidPolicy) -> str:
    if policy.allowed == 0:
        return "Each cut needs to be paid before you book the next one."
    cuts = "cut" if policy.allowed == 1 else "cuts"
    return f"You can owe for up to {policy.allowed} {cuts} at a time."


def _already_paid(policy: UnpaidPolicy) -> str:
    contact = policy.contact[0].upper() + policy.contact[1:]
    return f"Already paid? {contact} to get it cleared."


def check_unpaid(
    backend: BookingBackend, phone: str, policy: UnpaidPolicy, now: Clock = utc_now
) -> list[OwedCut]:
    """Before a client books online: raises UnpaidLimit when they owe for more cuts than
    the policy allows, else returns what they owe (for a heads-up once they're booked)."""
    cuts = owed_cuts(backend, phone, policy, now)
    if cuts and len(cuts) > policy.allowed:
        raise UnpaidLimit(
            cuts,
            f"You can't book online yet: you still owe for {_owed(cuts, backend)}. "
            f"{_up_to(policy)} Please pay{_how_to_pay(policy)}, then book. "
            f"{_already_paid(policy)}",
        )
    return cuts


def unpaid_heads_up(cuts: list[OwedCut], backend: BookingBackend, policy: UnpaidPolicy) -> str:
    """For a client who booked while owing: what's unpaid, the rule if they're at it, and
    how to sort it out."""
    if not cuts:
        return ""
    if len(cuts) >= policy.allowed:
        ask = f"{_up_to(policy)} Please pay{_how_to_pay(policy)} before your next booking."
    else:
        ask = f"Please pay{_how_to_pay(policy)} when you can."
    return (
        f"You're booked. Heads up: you still owe for {_owed(cuts, backend)}. {ask} "
        f"{_already_paid(policy)}"
    )
