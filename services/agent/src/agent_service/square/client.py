"""Thin wrapper around the Square SDK for the agents.

Only buyer-level operations are used, so this works on the Square Appointments Free plan.
"""

import re
import uuid
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from square import Square
from square.core.api_error import ApiError
from square.environment import SquareEnvironment

from agent_service.settings import Settings
from agent_service.square.models import Booking, Customer, Payment, Service, Slot
from agent_service.square.profiles import main_profile
from agent_service.square.times import from_square_time, to_square_time

# Square requires availability searches to span at least 24 hours and at most 32 days.
MIN_SEARCH_WINDOW = timedelta(hours=24)
MAX_SEARCH_WINDOW = timedelta(days=31)

# Consent to appointment texts lives on the client's Square profile, as a custom field.
SMS_CONSENT_KEY = "sms_consent"
# The day a client is waiting on for an opening (YYYY-MM-DD), searchable by value.
WAITLIST_KEY = "waitlist_day"
# "hidden" when the client asked not to be on the site's leaderboard, searchable by value.
LEADERBOARD_KEY = "leaderboard"
LEADERBOARD_HIDDEN = "hidden"
_FIELDS = {
    SMS_CONSENT_KEY: ("Text consent", "When and where the client agreed to appointment texts."),
    WAITLIST_KEY: (
        "Waitlist day",
        "The day the client asked to be texted about if a spot opens (YYYY-MM-DD).",
    ),
    LEADERBOARD_KEY: (
        "Leaderboard",
        "hidden: the client asked to be left off the site's leaderboard.",
    ),
}
_WEEKDAYS = {"MON": 0, "TUE": 1, "WED": 2, "THU": 3, "FRI": 4, "SAT": 5, "SUN": 6}
_STRING_SCHEMA = {
    "$ref": "https://developer-production-s.squarecdn.com/schemas/v1/common.json#squareup.common.String"
}

_BOOKING_NAMESPACE = uuid.UUID("6f1c2a3e-7d5b-4c8e-9a0f-2b3c4d5e6f70")

# How Square files money taken outside it: peer-to-peer apps are "SOCIAL"
# (developer.squareup.com/reference/square/objects/ExternalPaymentDetails).
_EXTERNAL_TYPES = {"Venmo": "SOCIAL", "Zelle": "SOCIAL", "Apple Cash": "SOCIAL"}


class SquareError(Exception):
    """A Square API call failed. The message is safe to show an agent.

    `rejected` is True when Square refused the request itself (a 4xx, such as a booking
    outside the seller's cancellation window), as opposed to Square being unreachable.
    """

    def __init__(self, message: str, rejected: bool = False):
        super().__init__(message)
        self.rejected = rejected


def normalize_phone(phone: str) -> str:
    """Normalize a US phone number to E.164 (+1XXXXXXXXXX)."""
    digits = re.sub(r"\D", "", phone)
    if len(digits) == 10:
        return f"+1{digits}"
    if len(digits) == 11 and digits.startswith("1"):
        return f"+{digits}"
    if phone.strip().startswith("+") and 8 <= len(digits) <= 15:
        return f"+{digits}"
    raise ValueError(f"not a valid phone number: {phone!r}")


def _error_message(error: ApiError) -> str:
    body = error.body if isinstance(error.body, dict) else {}
    details = [e.get("detail") or e.get("code") for e in body.get("errors", [])]
    return "; ".join(d for d in details if d) or f"Square API error (HTTP {error.status_code})"


def _square_error(error: ApiError) -> SquareError:
    status_code = error.status_code or 0
    return SquareError(_error_message(error), rejected=400 <= status_code < 500)


# What the app asks Square for (infra/README.md, "Square's free Appointments plan").
# APPOINTMENTS_WRITE without APPOINTMENTS_ALL_WRITE makes booking writes "buyer-level", the
# only kind Square's free Appointments plan accepts; APPOINTMENTS_ALL_READ still lets it
# read the whole calendar. PAYMENTS_* let the owner mark a booking paid (cash, Venmo or
# Zelle, recorded in Square at no fee) and see card payments taken in the Square app.
OAUTH_SCOPES = (
    "APPOINTMENTS_READ",
    "APPOINTMENTS_ALL_READ",
    "APPOINTMENTS_WRITE",
    "APPOINTMENTS_BUSINESS_SETTINGS_READ",
    "CUSTOMERS_READ",
    "CUSTOMERS_WRITE",
    "ITEMS_READ",
    "MERCHANT_PROFILE_READ",
    "PAYMENTS_READ",
    "PAYMENTS_WRITE",
)


def refreshed_access_token(
    application_id: str,
    application_secret: str,
    refresh_token: str,
    environment: SquareEnvironment,
    client: Any = None,
) -> str:
    """A fresh access token (good for 30 days) from the long-lived refresh token."""
    if not application_id or not application_secret:
        raise SquareError(
            "SQUARE_REFRESH_TOKEN is set without SQUARE_APPLICATION_ID and "
            "SQUARE_APPLICATION_SECRET. Run `python -m agent_service.square.authorize`."
        )
    client = client or Square(environment=environment)
    try:
        response = client.o_auth.obtain_token(
            client_id=application_id,
            client_secret=application_secret,
            grant_type="refresh_token",
            refresh_token=refresh_token,
        )
    except ApiError as error:
        raise SquareError(
            f"Square refused the refresh token ({_error_message(error)}). Authorize again: "
            "`python -m agent_service.square.authorize`."
        ) from error
    return response.access_token


def resolve_location_id(client: Any, configured: str = "") -> str:
    """Check SQUARE_LOCATION_ID against the account, or pick its only active location.

    A token and a location ID from different Square accounts (for example a sandbox token
    with a production location) is a common setup mistake, so the error lists what exists.
    """
    try:
        locations = client.locations.list().locations or []
    except ApiError as error:
        raise _square_error(error) from error
    active = [loc for loc in locations if loc.status in (None, "ACTIVE")]
    options = ", ".join(f"{loc.name} ({loc.id})" for loc in active) or "none"

    if configured:
        if any(loc.id == configured for loc in active):
            return configured
        raise SquareError(
            f"SQUARE_LOCATION_ID {configured} isn't an active location for this access token. "
            f"Locations for this token: {options}. Check that the token and location come "
            "from the same Square account (sandbox vs production)."
        )
    if len(active) == 1:
        return active[0].id
    if not active:
        raise SquareError("This Square account has no active locations.")
    raise SquareError(
        f"This account has several locations. Set SQUARE_LOCATION_ID to one of: {options}"
    )


class SquareGateway:
    def __init__(self, client: Any, location_id: str, tz: ZoneInfo):
        self._client = client
        self.location_id = location_id
        self.tz = tz
        self._fields_ready: set[str] = set()
        self._open_weekdays: set[int] | None = None

    @classmethod
    def from_settings(cls, settings: Settings) -> "SquareGateway":
        environment = (
            SquareEnvironment.PRODUCTION
            if settings.square_environment == "production"
            else SquareEnvironment.SANDBOX
        )
        if settings.square_refresh_token:
            token = refreshed_access_token(
                settings.square_application_id,
                settings.square_application_secret,
                settings.square_refresh_token,
                environment,
            )
        elif settings.square_access_token:
            token = settings.square_access_token
        else:
            raise SquareError(
                "SQUARE_ACCESS_TOKEN isn't set. Add it as a Codespaces secret or in .env, "
                "or use SQUARE_MODE=fake for the practice shop."
            )
        client = Square(token=token, environment=environment)
        location_id = resolve_location_id(client, settings.square_location_id)
        return cls(client, location_id, settings.tz)

    def list_services(self) -> list[Service]:
        """Bookable appointment services at this location."""
        services: list[Service] = []
        cursor = None
        while True:
            try:
                response = self._client.catalog.search_items(
                    product_types=["APPOINTMENTS_SERVICE"],
                    enabled_location_ids=[self.location_id],
                    **({"cursor": cursor} if cursor else {}),
                )
            except ApiError as error:
                raise _square_error(error) from error
            for item in response.items or []:
                services.extend(self._services_from_item(item))
            cursor = response.cursor
            if not cursor:
                return services

    @staticmethod
    def _services_from_item(item: Any) -> list[Service]:
        data = item.item_data
        variations = [
            v
            for v in (data.variations or [])
            if v.item_variation_data and v.item_variation_data.available_for_booking is not False
        ]
        services = []
        for variation in variations:
            vdata = variation.item_variation_data
            name = data.name or "Service"
            if len(variations) > 1 and vdata.name:
                name = f"{name} ({vdata.name})"
            services.append(
                Service(
                    name=name,
                    description=data.description,
                    variation_id=variation.id,
                    variation_version=variation.version,
                    duration_minutes=(vdata.service_duration or 0) // 60_000,
                    price_cents=vdata.price_money.amount if vdata.price_money else None,
                    team_member_ids=vdata.team_member_ids or [],
                )
            )
        return services

    def find_availability(
        self,
        service: Service,
        start: datetime,
        end: datetime,
        team_member_id: str | None = None,
    ) -> list[Slot]:
        """Open slots for a service that start within [start, end)."""
        if end <= start:
            raise ValueError("end must be after start")
        if end - start > MAX_SEARCH_WINDOW:
            raise ValueError("search window is limited to 31 days")
        query_end = max(end, start + MIN_SEARCH_WINDOW)

        segment_filter: dict[str, Any] = {"service_variation_id": service.variation_id}
        if team_member_id:
            segment_filter["team_member_id_filter"] = {"any": [team_member_id]}
        query = {
            "filter": {
                "start_at_range": {
                    "start_at": to_square_time(start),
                    "end_at": to_square_time(query_end),
                },
                "location_id": self.location_id,
                "segment_filters": [segment_filter],
            }
        }
        try:
            response = self._client.bookings.search_availability(query=query)
        except ApiError as error:
            raise _square_error(error) from error

        slots = []
        for availability in response.availabilities or []:
            segment = (availability.appointment_segments or [None])[0]
            if not availability.start_at or segment is None:
                continue
            slot_start = from_square_time(availability.start_at)
            if not start <= slot_start < end:
                continue
            slots.append(
                Slot(
                    start_at=slot_start,
                    team_member_id=segment.team_member_id,
                    service_variation_id=segment.service_variation_id or service.variation_id,
                    service_variation_version=(
                        segment.service_variation_version or service.variation_version
                    ),
                    duration_minutes=segment.duration_minutes,
                )
            )
        return slots

    def create_booking(
        self, slot: Slot, customer_id: str, customer_note: str | None = None
    ) -> Booking:
        """Book a slot for a customer.

        Each request gets a fresh idempotency key, which the SDK reuses for its own retries
        of that request. A key derived from the client, time and service would make Square
        replay an earlier response: after a cancellation, rebooking the same time would
        "succeed" with the cancelled booking. Repeated requests are handled by
        `booking.book` instead, which returns a booking the client already holds.
        """
        start_at = to_square_time(slot.start_at)
        key = uuid.uuid4()
        booking: dict[str, Any] = {
            "location_id": self.location_id,
            "start_at": start_at,
            "customer_id": customer_id,
            "appointment_segments": [
                {
                    "team_member_id": slot.team_member_id,
                    "service_variation_id": slot.service_variation_id,
                    "service_variation_version": slot.service_variation_version,
                }
            ],
        }
        if customer_note:
            booking["customer_note"] = customer_note
        try:
            response = self._client.bookings.create(booking=booking, idempotency_key=str(key))
        except ApiError as error:
            raise _square_error(error) from error
        return self._booking_from_square(response.booking)

    def list_customer_bookings(
        self, customer_id: str, start: datetime, end: datetime
    ) -> list[Booking]:
        """A client's bookings at this location starting in [start, end), any status.

        Square limits the range to 31 days.
        """
        return self._list_bookings(start, end, customer_id=customer_id)

    def list_bookings(self, start: datetime, end: datetime) -> list[Booking]:
        """Every booking at this location starting in [start, end), any status.

        Needs a token that can read the seller's bookings (APPOINTMENTS_ALL_READ), which a
        personal access token can. Square limits the range to 31 days.
        """
        return self._list_bookings(start, end)

    def get_booking(self, booking_id: str) -> Booking | None:
        try:
            response = self._client.bookings.get(booking_id)
        except ApiError as error:
            if error.status_code == 404:
                return None
            raise _square_error(error) from error
        return self._booking_from_square(response.booking) if response.booking else None

    def _list_bookings(
        self, start: datetime, end: datetime, customer_id: str | None = None
    ) -> list[Booking]:
        if end - start > MAX_SEARCH_WINDOW:
            raise ValueError("booking search is limited to 31 days")
        filters = {"customer_id": customer_id} if customer_id else {}
        try:
            pager = self._client.bookings.list(
                **filters,
                location_id=self.location_id,
                start_at_min=to_square_time(start),
                start_at_max=to_square_time(end),
            )
            return [self._booking_from_square(b) for b in pager]
        except ApiError as error:
            raise _square_error(error) from error

    def get_customers(self, customer_ids: list[str]) -> dict[str, Customer]:
        """Customers by ID. IDs Square can't find are left out."""
        found: dict[str, Customer] = {}
        ids = list(dict.fromkeys(customer_ids))
        for i in range(0, len(ids), 100):  # Square's limit per request
            try:
                response = self._client.customers.bulk_retrieve_customers(
                    customer_ids=ids[i : i + 100]
                )
            except ApiError as error:
                raise _square_error(error) from error
            for customer_id, result in (response.responses or {}).items():
                if result.customer:
                    found[customer_id] = self._customer_from_square(result.customer)
        return found

    def cancel_booking(self, booking: Booking) -> Booking:
        key = uuid.uuid5(_BOOKING_NAMESPACE, f"cancel|{booking.id}|{booking.version}")
        try:
            response = self._client.bookings.cancel(
                booking_id=booking.id,
                booking_version=booking.version,
                idempotency_key=str(key),
            )
        except ApiError as error:
            raise _square_error(error) from error
        return self._booking_from_square(response.booking)

    def reschedule_booking(self, booking: Booking, slot: Slot) -> Booking:
        """Move a booking to another open slot for the same service."""
        start_at = to_square_time(slot.start_at)
        key = uuid.uuid5(_BOOKING_NAMESPACE, f"move|{booking.id}|{booking.version}|{start_at}")
        update: dict[str, Any] = {
            "version": booking.version,
            "start_at": start_at,
            "appointment_segments": [
                {
                    "team_member_id": slot.team_member_id,
                    "service_variation_id": slot.service_variation_id,
                    "service_variation_version": slot.service_variation_version,
                }
            ],
        }
        try:
            response = self._client.bookings.update(
                booking_id=booking.id, booking=update, idempotency_key=str(key)
            )
        except ApiError as error:
            raise _square_error(error) from error
        return self._booking_from_square(response.booking)

    @staticmethod
    def _booking_from_square(booking: Any) -> Booking:
        segment = (booking.appointment_segments or [None])[0]
        return Booking(
            id=booking.id,
            version=booking.version,
            status=booking.status,
            start_at=from_square_time(booking.start_at),
            customer_id=booking.customer_id,
            service_variation_id=segment.service_variation_id if segment else None,
            service_variation_version=segment.service_variation_version if segment else None,
            team_member_id=segment.team_member_id if segment else None,
            duration_minutes=segment.duration_minutes if segment else None,
            customer_note=booking.customer_note,
        )

    # --- payments -------------------------------------------------------------

    def list_payments(self, start: datetime, end: datetime) -> list[Payment]:
        try:
            pager = self._client.payments.list(
                begin_time=to_square_time(start),
                end_time=to_square_time(end),
                location_id=self.location_id,
                sort_order="ASC",
            )
            return [self._payment_from_square(p) for p in pager]
        except ApiError as error:
            raise _square_error(error) from error

    def record_payment(
        self,
        booking: Booking,
        amount_cents: int,
        method: str,
        note: str,
        idempotency_key: str | None = None,
    ) -> Payment:
        money = {"amount": amount_cents, "currency": "USD"}
        if method == "Cash":
            source: dict[str, Any] = {
                "source_id": "CASH",
                "cash_details": {"buyer_supplied_money": money},
            }
        else:
            source = {
                "source_id": "EXTERNAL",
                "external_details": {
                    "type": _EXTERNAL_TYPES.get(method, "OTHER"),
                    "source": method,
                },
            }
        try:
            response = self._client.payments.create(
                # The same key twice records one payment (Square answers with the first).
                idempotency_key=idempotency_key or str(uuid.uuid4()),
                amount_money=money,
                location_id=self.location_id,
                reference_id=booking.id,
                note=note,
                autocomplete=True,
                **({"customer_id": booking.customer_id} if booking.customer_id else {}),
                **source,
            )
        except ApiError as error:
            raise _square_error(error) from error
        return self._payment_from_square(response.payment)

    def refund_payment(self, payment: Payment, reason: str) -> None:
        try:
            self._client.refunds.refund_payment(
                idempotency_key=str(uuid.uuid5(_BOOKING_NAMESPACE, f"refund|{payment.id}")),
                payment_id=payment.id,
                amount_money={"amount": payment.amount_cents, "currency": "USD"},
                reason=reason,
            )
        except ApiError as error:
            raise _square_error(error) from error

    @staticmethod
    def _payment_from_square(payment: Any) -> Payment:
        source = payment.source_type or ""
        if source == "EXTERNAL":
            details = payment.external_details
            method = (details.source if details else None) or "Other"
        elif source == "CASH":
            method = "Cash"
        else:
            method = "Card"
        return Payment(
            id=payment.id,
            status=payment.status,
            created_at=from_square_time(payment.created_at),
            amount_cents=payment.amount_money.amount if payment.amount_money else 0,
            refunded_cents=payment.refunded_money.amount if payment.refunded_money else 0,
            customer_id=payment.customer_id,
            reference_id=payment.reference_id,
            method=method,
            note=payment.note,
        )

    def find_customer_by_phone(self, phone: str) -> Customer | None:
        return main_profile(self, self.find_customers_by_phone(phone))

    def find_customers_by_phone(self, phone: str) -> list[Customer]:
        try:
            response = self._client.customers.search(
                query={
                    "filter": {"phone_number": {"exact": normalize_phone(phone)}},
                    "sort": {"field": "CREATED_AT", "order": "ASC"},
                },
                limit=100,
            )
        except ApiError as error:
            raise _square_error(error) from error
        return [self._customer_from_square(c) for c in response.customers or []]

    def list_customers(self) -> list[Customer]:
        try:
            pager = self._client.customers.list(
                limit=100, sort_field="CREATED_AT", sort_order="ASC"
            )
            return [self._customer_from_square(c) for c in pager]
        except ApiError as error:
            raise _square_error(error) from error

    def create_customer(
        self, phone: str, given_name: str | None = None, family_name: str | None = None
    ) -> Customer:
        phone_number = normalize_phone(phone)
        try:
            names = {"given_name": given_name, "family_name": family_name}
            response = self._client.customers.create(
                idempotency_key=str(uuid.uuid5(_BOOKING_NAMESPACE, f"customer|{phone_number}")),
                phone_number=phone_number,
                **{k: v for k, v in names.items() if v},
            )
        except ApiError as error:
            raise _square_error(error) from error
        return self._customer_from_square(response.customer)

    def record_sms_consent(self, customer_id: str, record: str) -> None:
        """Note on the client's Square profile that they agreed to appointment texts.

        `record` says when and where ("2026-12-03T06:50Z on the booking page"). The field
        ("Text consent") is created the first time it's needed and shows on the profile.
        """
        self._set_field(customer_id, SMS_CONSENT_KEY, record)

    def sms_consent(self, customer_id: str) -> str | None:
        return self._get_field(customer_id, SMS_CONSENT_KEY)

    def set_waitlist_day(self, customer_id: str, day: date | None) -> None:
        """Put the client on the waitlist for `day`, or take them off (None)."""
        if day is not None:
            self._set_field(customer_id, WAITLIST_KEY, day.isoformat())
        else:
            self._clear_field(customer_id, WAITLIST_KEY)

    def waitlist_day(self, customer_id: str) -> date | None:
        value = self._get_field(customer_id, WAITLIST_KEY)
        try:
            return date.fromisoformat(value) if value else None
        except ValueError:
            return None

    def customers_waiting_on(self, day: date) -> list[Customer]:
        """Clients on the waitlist for `day` (Square searches profiles by the field's value)."""
        return self._customers_with(WAITLIST_KEY, day.isoformat())

    def set_hidden_from_leaderboard(self, customer_id: str, hidden: bool) -> None:
        if hidden:
            self._set_field(customer_id, LEADERBOARD_KEY, LEADERBOARD_HIDDEN)
        else:
            self._clear_field(customer_id, LEADERBOARD_KEY)

    def hidden_from_leaderboard(self) -> list[Customer]:
        """Profiles whose client asked to be left off the leaderboard."""
        return self._customers_with(LEADERBOARD_KEY, LEADERBOARD_HIDDEN)

    def _clear_field(self, customer_id: str, key: str) -> None:
        try:
            self._client.customers.custom_attributes.delete(customer_id, key)
        except ApiError as error:
            if error.status_code != 404:  # not set: nothing to clear
                raise _square_error(error) from error

    def _customers_with(self, key: str, value: str) -> list[Customer]:
        """Profiles whose custom field `key` is exactly `value`."""
        query = {
            "filter": {
                "custom_attribute": {
                    "filters": [{"key": key, "filter": {"text": {"exact": value}}}]
                }
            }
        }
        found: list[Customer] = []
        cursor = None
        try:
            while True:
                response = self._client.customers.search(
                    query=query, limit=100, **({"cursor": cursor} if cursor else {})
                )
                found += [self._customer_from_square(c) for c in response.customers or []]
                cursor = response.cursor
                if not cursor:
                    return found
        except ApiError as error:
            if error.status_code == 404:  # the field doesn't exist yet: nobody has it
                return []
            raise _square_error(error) from error

    def location_opened(self) -> date | None:
        """When the shop's Square location was created: the earliest any booking can be."""
        try:
            location = self._client.locations.get(self.location_id).location
        except ApiError as error:
            raise _square_error(error) from error
        created = getattr(location, "created_at", None) if location else None
        return from_square_time(created).date() if created else None

    def open_weekdays(self) -> set[int]:
        """Weekdays the shop opens (Monday is 0), from the location's business hours. All
        days if none are set."""
        if self._open_weekdays is None:
            try:
                location = self._client.locations.get(self.location_id).location
            except ApiError as error:
                raise _square_error(error) from error
            hours = getattr(location, "business_hours", None)
            periods = getattr(hours, "periods", None) or []
            days = {_WEEKDAYS[p.day_of_week] for p in periods if p.day_of_week in _WEEKDAYS}
            self._open_weekdays = days or set(range(7))
        return self._open_weekdays

    def _set_field(self, customer_id: str, key: str, value: str) -> None:
        try:
            self._ensure_field(key)
            self._client.customers.custom_attributes.upsert(
                customer_id, key, custom_attribute={"value": value}
            )
        except ApiError as error:
            raise _square_error(error) from error

    def _get_field(self, customer_id: str, key: str) -> str | None:
        try:
            response = self._client.customers.custom_attributes.get(customer_id, key)
        except ApiError as error:
            if error.status_code == 404:  # not set, or the field doesn't exist yet
                return None
            raise _square_error(error) from error
        attribute = response.custom_attribute
        value = getattr(attribute, "value", None) if attribute else None
        return value if isinstance(value, str) and value else None

    def _ensure_field(self, key: str) -> None:
        """Create the custom field the first time it's needed; it shows on the profile."""
        if key in self._fields_ready:
            return
        try:
            self._client.customers.custom_attribute_definitions.get(key)
        except ApiError as error:
            if error.status_code != 404:
                raise
            name, description = _FIELDS[key]
            self._client.customers.custom_attribute_definitions.create(
                custom_attribute_definition={
                    "key": key,
                    "name": name,
                    "description": description,
                    "visibility": "VISIBILITY_READ_ONLY",
                    "schema": _STRING_SCHEMA,
                },
                idempotency_key=f"define-{key}",
            )
        self._fields_ready.add(key)

    @staticmethod
    def _customer_from_square(customer: Any) -> Customer:
        return Customer(
            id=customer.id,
            given_name=customer.given_name,
            family_name=customer.family_name,
            phone_number=customer.phone_number,
            email_address=customer.email_address,
            created_at=from_square_time(customer.created_at) if customer.created_at else None,
        )
