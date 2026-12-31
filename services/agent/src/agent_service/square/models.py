"""Small, agent-friendly views of Square objects."""

from datetime import datetime
from zoneinfo import ZoneInfo

from pydantic import AwareDatetime, BaseModel


class Service(BaseModel):
    name: str
    description: str | None = None
    variation_id: str
    variation_version: int
    duration_minutes: int
    price_cents: int | None = None
    team_member_ids: list[str] = []

    @property
    def price_display(self) -> str:
        return "price varies" if self.price_cents is None else f"${self.price_cents / 100:.2f}"


class Slot(BaseModel):
    """A bookable time returned by Square. `start_at` is kept exactly as Square gave it."""

    start_at: AwareDatetime
    team_member_id: str
    service_variation_id: str
    service_variation_version: int
    duration_minutes: int | None = None

    def local_start(self, tz: ZoneInfo) -> datetime:
        return self.start_at.astimezone(tz)


class Customer(BaseModel):
    id: str
    given_name: str | None = None
    family_name: str | None = None
    phone_number: str | None = None
    email_address: str | None = None
    created_at: AwareDatetime | None = None

    @property
    def display_name(self) -> str:
        return " ".join(n for n in (self.given_name, self.family_name) if n) or "client"


ACTIVE_BOOKING_STATUSES = frozenset({"ACCEPTED", "PENDING"})


def booking_reference(booking_id: str) -> str:
    """The short code clients quote to change a booking: the ID's last 6 letters/digits."""
    return "".join(c for c in booking_id if c.isalnum())[-6:].upper()


class Booking(BaseModel):
    id: str
    version: int | None = None
    status: str | None = None
    start_at: AwareDatetime
    customer_id: str | None = None
    service_variation_id: str | None = None
    service_variation_version: int | None = None
    team_member_id: str | None = None
    duration_minutes: int | None = None
    customer_note: str | None = None

    @property
    def reference(self) -> str:
        return booking_reference(self.id)

    @property
    def is_active(self) -> bool:
        return self.status in ACTIVE_BOOKING_STATUSES


class Payment(BaseModel):
    """A payment Square holds for the shop: a card taken in the Square app, or cash,
    Venmo or Zelle recorded by the owner (an "external" payment, which costs nothing)."""

    id: str
    status: str | None = None
    created_at: AwareDatetime
    amount_cents: int = 0
    refunded_cents: int = 0
    customer_id: str | None = None
    # The booking ID, for payments this app records against a booking.
    reference_id: str | None = None
    # How it was paid: "Card", "Cash", or the app it came through ("Venmo").
    method: str = "Card"
    # The note on the payment: this app's say which booking, and the transaction it was
    # paid with when the reconciling API recorded it (payments_api.py).
    note: str | None = None

    @property
    def counts(self) -> bool:
        """Completed and not refunded in full."""
        return self.status == "COMPLETED" and self.refunded_cents < self.amount_cents
