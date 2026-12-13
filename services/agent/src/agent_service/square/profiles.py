"""One client, however many Square profiles share their phone number.

Bookings made on this site find the client by phone and only create a profile for a new
number, so they never add duplicates. Square's own booking page matches by email, though,
so someone who booked there with two emails can have two profiles with one number. The
site treats those as one client: their bookings and unpaid cuts come from every profile,
and new bookings go on one main profile. The owner merges duplicates in Square when they
see them listed on the admin page.
"""

from collections.abc import Iterable
from datetime import datetime
from typing import Protocol

from agent_service.square.models import Booking, Customer


class _Consents(Protocol):
    def sms_consent(self, customer_id: str) -> str | None: ...


class _Bookings(Protocol):
    def list_customer_bookings(
        self, customer_id: str, start: datetime, end: datetime
    ) -> list[Booking]: ...


def main_profile(backend: _Consents, profiles: list[Customer]) -> Customer | None:
    """The profile new bookings go on: the oldest one with text consent, else the oldest.

    `profiles` are oldest first. Consent is only checked when there's more than one, so
    the usual single profile costs no extra Square calls.
    """
    if len(profiles) <= 1:
        return profiles[0] if profiles else None
    return next((p for p in profiles if backend.sms_consent(p.id)), profiles[0])


def bookings_of(
    backend: _Bookings, profiles: Iterable[Customer], start: datetime, end: datetime
) -> list[Booking]:
    """The bookings of all of a client's profiles starting in [start, end)."""
    found: dict[str, Booking] = {}
    for profile in profiles:
        for booking in backend.list_customer_bookings(profile.id, start, end):
            found.setdefault(booking.id, booking)
    return list(found.values())


def duplicate_groups(customers: Iterable[Customer]) -> list[list[Customer]]:
    """Profiles that share a phone number, grouped, in the order they're given."""
    from agent_service.square.client import normalize_phone  # client.py imports this module

    by_phone: dict[str, list[Customer]] = {}
    for customer in customers:
        if not customer.phone_number:
            continue
        try:
            phone = normalize_phone(customer.phone_number)
        except ValueError:  # not a number we can text or match
            continue
        by_phone.setdefault(phone, []).append(customer)
    return [group for group in by_phone.values() if len(group) > 1]
