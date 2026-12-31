"""The booking operations the agents rely on, implemented by the live and fake Square clients."""

from datetime import date, datetime
from typing import Protocol
from zoneinfo import ZoneInfo

from agent_service.square.models import Booking, Customer, Payment, Service, Slot


class BookingBackend(Protocol):
    tz: ZoneInfo

    def list_services(self) -> list[Service]: ...

    def find_availability(
        self,
        service: Service,
        start: datetime,
        end: datetime,
        team_member_id: str | None = None,
    ) -> list[Slot]: ...

    def create_booking(
        self, slot: Slot, customer_id: str, customer_note: str | None = None
    ) -> Booking: ...

    def list_customer_bookings(
        self, customer_id: str, start: datetime, end: datetime
    ) -> list[Booking]: ...

    def list_bookings(self, start: datetime, end: datetime) -> list[Booking]: ...

    def get_booking(self, booking_id: str) -> Booking | None: ...

    def get_customers(self, customer_ids: list[str]) -> dict[str, Customer]: ...

    def cancel_booking(self, booking: Booking) -> Booking: ...

    def reschedule_booking(self, booking: Booking, slot: Slot) -> Booking: ...

    def find_customer_by_phone(self, phone: str) -> Customer | None:
        """The client's main profile (clients.main_profile) among those with this number."""
        ...

    def find_customers_by_phone(self, phone: str) -> list[Customer]:
        """Every profile with this number, oldest first: usually one."""
        ...

    def list_customers(self) -> list[Customer]:
        """Every client profile, oldest first."""
        ...

    def create_customer(
        self, phone: str, given_name: str | None = None, family_name: str | None = None
    ) -> Customer: ...

    def record_sms_consent(self, customer_id: str, record: str) -> None: ...

    def sms_consent(self, customer_id: str) -> str | None:
        """When and where the client agreed to texts, or None if they haven't."""
        ...

    def set_waitlist_day(self, customer_id: str, day: date | None) -> None: ...

    def waitlist_day(self, customer_id: str) -> date | None: ...

    def customers_waiting_on(self, day: date) -> list[Customer]: ...

    def set_hidden_from_leaderboard(self, customer_id: str, hidden: bool) -> None: ...

    def hidden_from_leaderboard(self) -> list[Customer]:
        """Profiles whose client asked to be left off the leaderboard."""
        ...

    def location_opened(self) -> date | None:
        """When the shop's Square location was created."""
        ...

    def open_weekdays(self) -> set[int]:
        """Weekdays the shop opens, Monday 0."""
        ...

    def list_payments(self, start: datetime, end: datetime) -> list[Payment]:
        """Payments at this location created in [start, end)."""
        ...

    def record_payment(
        self,
        booking: Booking,
        amount_cents: int,
        method: str,
        note: str,
        idempotency_key: str | None = None,
    ) -> Payment:
        """Record money the owner got outside Square (cash, Venmo, Zelle) against a booking.
        The same `idempotency_key` twice records it once."""
        ...

    def refund_payment(self, payment: Payment, reason: str) -> None:
        """Refund a payment in full: for a recorded one, this undoes it in Square's books."""
        ...
