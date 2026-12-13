"""Appointment texts: confirmations when a booking is made, moved or cancelled, a
reminder the day before, and a payment reminder the day after (payments.py).

`TextingBackend` wraps the Square backend, so every way a booking changes (the booking
page, the chat front desk, the owner's assistant) texts the client the same way, and only
after Square has accepted the change. Only clients with "Text consent" on their Square
profile are texted; anyone who replied STOP is skipped by AWS. A text that fails is
logged and never undoes the booking change.
"""

import logging
from datetime import datetime, timedelta

from agent_service.booking import Clock, shop_bookings, utc_now
from agent_service.square.backend import BookingBackend
from agent_service.square.models import Booking, Customer, Slot
from agent_service.texting import Texter
from agent_service.waitlist import WAITLIST_DAYS, tell_waiting_clients

logger = logging.getLogger(__name__)


def _when(start: datetime) -> str:
    """'Sun, Dec 6 at 2:00 PM'. `start` is shop-local."""
    return f"{start.strftime('%a, %b %-d')} at {start.strftime('%-I:%M %p')}"


class AppointmentTexts:
    """Writes and sends the texts. `site_url` is where clients manage bookings."""

    def __init__(self, backend: BookingBackend, texter: Texter, shop_name: str, site_url: str = ""):
        self._backend = backend
        self._texter = texter
        self._shop = shop_name
        self._site = site_url.rstrip("/")

    def _service_name(self, booking: Booking) -> str:
        for service in self._backend.list_services():
            if service.variation_id == booking.service_variation_id:
                return service.name
        return "appointment"

    def _client(self, booking: Booking, customer: Customer | None = None) -> Customer | None:
        """The booking's client, if they agreed to texts and have a phone number."""
        if not booking.customer_id:
            return None
        if customer is None or customer.id != booking.customer_id:
            customer = self._backend.get_customers([booking.customer_id]).get(booking.customer_id)
        if customer is None or not customer.phone_number:
            return None
        if not self._consented(customer):
            return None
        return customer

    def _consented(self, customer: Customer) -> bool:
        """Whether the client agreed to texts. Consent is for the number, so it counts from
        any of their profiles: a booking made on another one still gets its texts."""
        if self._backend.sms_consent(customer.id):
            return True
        others = self._backend.find_customers_by_phone(customer.phone_number or "")
        return any(self._backend.sms_consent(p.id) for p in others if p.id != customer.id)

    def _send(self, booking: Booking, body: str, customer: Customer | None = None) -> bool:
        try:
            client = self._client(booking, customer)
            if client is None:
                return False
            return self._texter.send(client.phone_number or "", f"{self._shop}: {body}")
        except Exception:
            logger.exception("appointment text failed")
            return False

    def booked(self, booking: Booking) -> bool:
        local = booking.start_at.astimezone(self._backend.tz)
        return self._send(
            booking,
            f"You're booked for {_when(local)} ({self._service_name(booking)}). "
            f"Ref #{booking.reference}. Reply STOP to opt out.",
        )

    def moved(self, booking: Booking) -> bool:
        local = booking.start_at.astimezone(self._backend.tz)
        return self._send(
            booking,
            f"Your {self._service_name(booking)} moved to {_when(local)}. "
            f"Ref #{booking.reference}.",
        )

    def cancelled(self, booking: Booking) -> bool:
        local = booking.start_at.astimezone(self._backend.tz)
        again = f" Book again anytime: {self._site}" if self._site else ""
        return self._send(
            booking, f"Your {self._service_name(booking)} on {_when(local)} is cancelled.{again}"
        )

    def reminder(self, booking: Booking, customer: Customer | None = None) -> bool:
        local = booking.start_at.astimezone(self._backend.tz)
        change = (
            f"Need to change it? {self._site}" if self._site else "Need to change it? Reply here."
        )
        return self._send(
            booking,
            f"Reminder, your {self._service_name(booking)} is tomorrow at "
            f"{local.strftime('%-I:%M %p')}. Ref #{booking.reference}. {change}",
            customer,
        )

    def payment_reminder(
        self, booking: Booking, handles: str, customer: Customer | None = None
    ) -> bool:
        """The day after: how to pay, for a client the owner hasn't marked paid."""
        service = next(
            (
                s
                for s in self._backend.list_services()
                if s.variation_id == booking.service_variation_id
            ),
            None,
        )
        what = f"your {service.name}" if service else "your appointment"
        if service and service.price_cents:
            what += f" ({service.price_display})"
        return self._send(
            booking,
            f"Thanks for coming in yesterday! If you haven't paid for {what} yet, you can "
            f"send it by {handles.strip()}. Ref #{booking.reference}. "
            "Already paid? Thank you, ignore this.",
            customer,
        )


class TextingBackend:
    """The Square backend, texting the client after each booking change Square accepts,
    and the waitlist when a cancellation or move frees a time (waitlist.py).

    Everything else passes straight through to the wrapped backend.
    """

    def __init__(
        self,
        inner: BookingBackend,
        texter: Texter,
        shop_name: str,
        site_url: str = "",
        clock: Clock = utc_now,
        waitlist_days: int = WAITLIST_DAYS,
        cancellations_by_webhook: bool = False,
    ):
        self._inner = inner
        # Square's webhook (square_webhook.py) announces every cancellation, the Square
        # app's included; then cancelling here leaves the announcing to it.
        self.cancellations_by_webhook = cancellations_by_webhook
        self.waitlist_days = waitlist_days  # how far ahead full days are offered
        self.texter = texter
        self.shop_name = shop_name
        self.site_url = site_url
        self._now = clock
        self.texts = AppointmentTexts(inner, texter, shop_name, site_url)

    def _freed(self, start: datetime, skip: str | None) -> None:
        tell_waiting_clients(
            self._inner, self.texter, self.shop_name, start, self.site_url, skip, self._now
        )

    def _off_waitlist_if_booked(self, booking: Booking) -> None:
        """Booked on the day they were waiting on: they've got their spot."""
        if not booking.customer_id:
            return
        try:
            day = booking.start_at.astimezone(self._inner.tz).date()
            if self._inner.waitlist_day(booking.customer_id) == day:
                self._inner.set_waitlist_day(booking.customer_id, None)
        except Exception:
            logger.exception("clearing a waitlist day failed")

    def __getattr__(self, name: str):
        return getattr(self._inner, name)

    def create_booking(self, slot: Slot, customer_id: str, note: str | None = None) -> Booking:
        booking = self._inner.create_booking(slot, customer_id, note)
        self.texts.booked(booking)
        self._off_waitlist_if_booked(booking)
        return booking

    def reschedule_booking(self, booking: Booking, slot: Slot) -> Booking:
        moved = self._inner.reschedule_booking(booking, slot)
        self.texts.moved(moved)
        self._off_waitlist_if_booked(moved)
        if moved.start_at != booking.start_at:
            self._freed(booking.start_at, booking.customer_id)
        return moved

    def cancel_booking(self, booking: Booking) -> Booking:
        cancelled = self._inner.cancel_booking(booking)
        if not self.cancellations_by_webhook:
            self.announce_cancellation(cancelled)
        return cancelled

    def announce_cancellation(self, cancelled: Booking) -> None:
        """Tell the client their booking is cancelled, and the day's waitlist that a time
        opened (but not the client who cancelled)."""
        self.texts.cancelled(cancelled)
        self._freed(cancelled.start_at, cancelled.customer_id)


def send_reminders(texts: AppointmentTexts, backend: BookingBackend, now: Clock = utc_now) -> int:
    """Text tomorrow's clients (shop-local days) a reminder. Returns how many were sent.

    Reads the day's bookings from Square at the time it runs, so cancelled or moved
    bookings are never reminded.
    """
    tomorrow = now().astimezone(backend.tz).date() + timedelta(days=1)
    return sum(
        texts.reminder(booking, customer)
        for booking, customer in shop_bookings(backend, tomorrow, tomorrow)
    )
