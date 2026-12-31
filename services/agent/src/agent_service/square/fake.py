"""In-memory stand-in for Square, for local chat and tests (SQUARE_MODE=fake).

It follows the same rules as the real client: slots fit inside opening hours, never
overlap active bookings and never start in the past.
"""

import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from agent_service.square.client import SquareError, normalize_phone
from agent_service.square.models import Booking, Customer, Payment, Service, Slot
from agent_service.square.profiles import main_profile

TEAM_MEMBER = "TM_FAKE"

DEFAULT_SERVICES = [
    Service(
        name="Full Service",
        description="Scissor cut, clippers on the sides, straight razor line-up.",
        variation_id="SV_FULL",
        variation_version=1,
        duration_minutes=80,
        price_cents=4000,
        team_member_ids=[TEAM_MEMBER],
    ),
    Service(
        name="Clipper Cut",
        description="Clippers only, with a straight razor line-up.",
        variation_id="SV_CLIPPER",
        variation_version=1,
        duration_minutes=55,
        price_cents=3000,
        team_member_ids=[TEAM_MEMBER],
    ),
    Service(
        name="Beard Trim",
        description="Trim, straight razor edge-up, beard oil.",
        variation_id="SV_BEARD",
        variation_version=1,
        duration_minutes=15,
        price_cents=1000,
        team_member_ids=[TEAM_MEMBER],
    ),
]

# Weekday (Monday=0) -> opening windows in local time.
DEFAULT_HOURS: dict[int, list[tuple[time, time]]] = {
    3: [(time(12, 0), time(19, 0))],  # Thursday
    5: [(time(10, 0), time(16, 0))],  # Saturday
}

SLOT_STEP = timedelta(minutes=30)

_FAKE_IDS = uuid.UUID("0b6c2f7e-3a1d-4e5f-8a9b-1c2d3e4f5a6b")


class FakeSquareGateway:
    def __init__(
        self,
        tz: ZoneInfo,
        services: list[Service] | None = None,
        hours: dict[int, list[tuple[time, time]]] | None = None,
        clock: Callable[[], datetime] | None = None,
    ):
        self.tz = tz
        self.services = list(services or DEFAULT_SERVICES)
        self.hours = hours if hours is not None else DEFAULT_HOURS
        self._clock = clock or (lambda: datetime.now(UTC))
        self.bookings: list[Booking] = []
        self.customers: dict[str, Customer] = {}  # phone -> the profile this site made
        # More profiles with a number already in `customers`, as Square's own booking page
        # makes when a client books with another email (add_profile).
        self.other_profiles: list[Customer] = []
        self.consents: dict[str, str] = {}  # customer ID -> when and where they agreed to texts
        self.waitlist: dict[str, date] = {}  # customer ID -> the day they're waiting on
        self.hidden: set[str] = set()  # customer IDs that asked to be left off the leaderboard
        self.opened = date(2024, 1, 1)  # when the location was made
        self.payments: list[Payment] = []
        self.payment_keys: dict[str, str] = {}  # idempotency key -> payment ID

    # --- services and availability -----------------------------------------

    def list_services(self) -> list[Service]:
        return list(self.services)

    def _service(self, variation_id: str) -> Service:
        for service in self.services:
            if service.variation_id == variation_id:
                return service
        raise SquareError(f"unknown service variation {variation_id}")

    def _is_free(self, start: datetime, minutes: int) -> bool:
        end = start + timedelta(minutes=minutes)
        for booking in self.bookings:
            if not booking.is_active:
                continue
            b_end = booking.start_at + timedelta(minutes=booking.duration_minutes or 0)
            if start < b_end and booking.start_at < end:
                return False
        return True

    def find_availability(
        self,
        service: Service,
        start: datetime,
        end: datetime,
        team_member_id: str | None = None,
    ) -> list[Slot]:
        if end <= start:
            raise ValueError("end must be after start")
        now = self._clock()
        duration = timedelta(minutes=service.duration_minutes)
        slots = []
        day = start.astimezone(self.tz).date()
        while datetime.combine(day, time.min, tzinfo=self.tz) < end:
            for open_at, close_at in self.hours.get(day.weekday(), []):
                t = datetime.combine(day, open_at, tzinfo=self.tz)
                close = datetime.combine(day, close_at, tzinfo=self.tz)
                while t + duration <= close:
                    if start <= t < end and t > now and self._is_free(t, service.duration_minutes):
                        slots.append(
                            Slot(
                                start_at=t.astimezone(UTC),
                                team_member_id=TEAM_MEMBER,
                                service_variation_id=service.variation_id,
                                service_variation_version=service.variation_version,
                                duration_minutes=service.duration_minutes,
                            )
                        )
                    t += SLOT_STEP
            day += timedelta(days=1)
        return slots

    # --- bookings -----------------------------------------------------------

    def create_booking(
        self, slot: Slot, customer_id: str, customer_note: str | None = None
    ) -> Booking:
        service = self._service(slot.service_variation_id)
        if not self._is_free(slot.start_at, service.duration_minutes):
            raise SquareError("That time is no longer available.", rejected=True)
        booking = Booking(
            # Random-looking like Square's IDs, but repeatable, so references are stable.
            id=uuid.uuid5(_FAKE_IDS, str(len(self.bookings) + 1)).hex[:13],
            version=0,
            status="ACCEPTED",
            start_at=slot.start_at.astimezone(UTC),
            customer_id=customer_id,
            service_variation_id=service.variation_id,
            service_variation_version=service.variation_version,
            team_member_id=slot.team_member_id,
            duration_minutes=service.duration_minutes,
            customer_note=customer_note,
        )
        self.bookings.append(booking)
        return booking

    def list_customer_bookings(
        self, customer_id: str, start: datetime, end: datetime
    ) -> list[Booking]:
        if end - start > timedelta(days=31):  # Square's limit, as in the real client
            raise ValueError("booking search is limited to 31 days")
        return sorted(
            (
                b
                for b in self.bookings
                if b.customer_id == customer_id and start <= b.start_at < end
            ),
            key=lambda b: b.start_at,
        )

    def list_bookings(self, start: datetime, end: datetime) -> list[Booking]:
        return sorted(
            (b for b in self.bookings if start <= b.start_at < end), key=lambda b: b.start_at
        )

    def get_booking(self, booking_id: str) -> Booking | None:
        return next((b for b in self.bookings if b.id == booking_id), None)

    def get_customers(self, customer_ids: list[str]) -> dict[str, Customer]:
        by_id = {c.id: c for c in self.list_customers()}
        return {i: by_id[i] for i in customer_ids if i in by_id}

    def _replace(self, booking: Booking, **changes: object) -> Booking:
        index = next(i for i, b in enumerate(self.bookings) if b.id == booking.id)
        current = self.bookings[index]
        if booking.version != current.version:
            raise SquareError(
                "The booking changed since it was read. Look it up again.", rejected=True
            )
        updated = current.model_copy(update=changes | {"version": (current.version or 0) + 1})
        self.bookings[index] = updated
        return updated

    def cancel_booking(self, booking: Booking) -> Booking:
        return self._replace(booking, status="CANCELLED_BY_CUSTOMER")

    def reschedule_booking(self, booking: Booking, slot: Slot) -> Booking:
        service = self._service(slot.service_variation_id)
        others = [b for b in self.bookings if b.id != booking.id]
        saved, self.bookings = self.bookings, others
        try:
            free = self._is_free(slot.start_at, service.duration_minutes)
        finally:
            self.bookings = saved
        if not free:
            raise SquareError("That time is no longer available.", rejected=True)
        return self._replace(
            booking, start_at=slot.start_at.astimezone(UTC), team_member_id=slot.team_member_id
        )

    # --- customers ----------------------------------------------------------

    def find_customer_by_phone(self, phone: str) -> Customer | None:
        return main_profile(self, self.find_customers_by_phone(phone))

    def find_customers_by_phone(self, phone: str) -> list[Customer]:
        number = normalize_phone(phone)
        return [c for c in self.list_customers() if c.phone_number == number]

    def list_customers(self) -> list[Customer]:
        return list(self.customers.values()) + self.other_profiles

    def add_profile(
        self, phone: str, given_name: str, email_address: str | None = None
    ) -> Customer:
        """Another profile for a number: what Square's booking page makes for a new email."""
        profile = Customer(
            id=f"CU_{len(self.customers) + len(self.other_profiles) + 1}",
            given_name=given_name,
            phone_number=normalize_phone(phone),
            email_address=email_address,
        )
        if profile.phone_number in self.customers:
            self.other_profiles.append(profile)
        else:
            self.customers[profile.phone_number or ""] = profile
        return profile

    def create_customer(
        self, phone: str, given_name: str | None = None, family_name: str | None = None
    ) -> Customer:
        phone_number = normalize_phone(phone)
        if phone_number not in self.customers:
            self.customers[phone_number] = Customer(
                id=f"CU_{len(self.customers) + len(self.other_profiles) + 1}",
                given_name=given_name,
                family_name=family_name,
                phone_number=phone_number,
            )
        return self.customers[phone_number]

    def record_sms_consent(self, customer_id: str, record: str) -> None:
        self.consents[customer_id] = record

    def sms_consent(self, customer_id: str) -> str | None:
        return self.consents.get(customer_id)

    def set_waitlist_day(self, customer_id: str, day: date | None) -> None:
        if day is None:
            self.waitlist.pop(customer_id, None)
        else:
            self.waitlist[customer_id] = day

    def waitlist_day(self, customer_id: str) -> date | None:
        return self.waitlist.get(customer_id)

    def customers_waiting_on(self, day: date) -> list[Customer]:
        by_id = {c.id: c for c in self.list_customers()}
        return [by_id[cid] for cid, d in self.waitlist.items() if d == day and cid in by_id]

    def set_hidden_from_leaderboard(self, customer_id: str, hidden: bool) -> None:
        if hidden:
            self.hidden.add(customer_id)
        else:
            self.hidden.discard(customer_id)

    def hidden_from_leaderboard(self) -> list[Customer]:
        return [c for c in self.list_customers() if c.id in self.hidden]

    def location_opened(self) -> date | None:
        return self.opened

    def open_weekdays(self) -> set[int]:
        return {weekday for weekday, periods in self.hours.items() if periods}

    # --- payments -----------------------------------------------------------

    def list_payments(self, start: datetime, end: datetime) -> list[Payment]:
        return [p for p in self.payments if start <= p.created_at < end]

    def _add_payment(self, **fields: object) -> Payment:
        payment = Payment(
            id=f"PAY_{len(self.payments) + 1}",
            status="COMPLETED",
            created_at=self._clock().astimezone(UTC),
            **fields,  # type: ignore[arg-type]
        )
        self.payments.append(payment)
        return payment

    def record_payment(
        self,
        booking: Booking,
        amount_cents: int,
        method: str,
        note: str,
        idempotency_key: str | None = None,
    ) -> Payment:
        if idempotency_key and idempotency_key in self.payment_keys:
            return next(p for p in self.payments if p.id == self.payment_keys[idempotency_key])
        payment = self._add_payment(
            amount_cents=amount_cents,
            customer_id=booking.customer_id,
            reference_id=booking.id,
            method=method,
            note=note,
        )
        if idempotency_key:
            self.payment_keys[idempotency_key] = payment.id
        return payment

    def take_card_payment(self, customer_id: str | None, amount_cents: int) -> Payment:
        """A card tapped in the Square app (for tests): no booking reference."""
        return self._add_payment(amount_cents=amount_cents, customer_id=customer_id)

    def refund_payment(self, payment: Payment, reason: str) -> None:
        index = next(i for i, p in enumerate(self.payments) if p.id == payment.id)
        current = self.payments[index]
        self.payments[index] = current.model_copy(update={"refunded_cents": current.amount_cents})
