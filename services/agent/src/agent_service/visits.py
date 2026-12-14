"""A client's visits: their upcoming bookings and the last year of cuts, read from Square.

Clients sign in with their phone number and the reference of a cut they've had in the past
year, so someone who only knows a phone number can't see when that person gets their cuts.
It has to be a past visit: anyone can book with someone else's number and get a reference for
that new booking, but nobody can make one in the past. Clients without a reference get a
sign-in link from the owner (the admin page makes one), and once texting is on, a texted code
can take the reference's place.

The sign-in is a signed token holding the phone number and when it expires; nothing is
stored. Square stays the record: every visit is read from it each time.
"""

import hashlib
import hmac
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, datetime, timedelta

from agent_service.booking import UPCOMING_WINDOW, Clock, normalize_reference, utc_now
from agent_service.square.backend import BookingBackend
from agent_service.square.client import normalize_phone
from agent_service.square.models import Booking, Customer
from agent_service.square.profiles import bookings_of, main_profile

# How far back visits are listed and a sign-in reference can come from.
LOOKBACK = timedelta(days=365)
# Square lists at most 31 days of bookings per request.
SEARCH_STEP = timedelta(days=31)
SESSION_TTL = timedelta(days=30)


@dataclass
class History:
    profiles: list[Customer]
    main: Customer | None
    upcoming: list[Booking]  # active, soonest first
    past: list[Booking]  # active (so kept, not cancelled or missed), newest first

    @property
    def client_since(self) -> date | None:
        """When the earliest profile was made, else the earliest visit we can see."""
        made = [p.created_at.date() for p in self.profiles if p.created_at]
        seen = [b.start_at.date() for b in self.past]
        return min(made or seen, default=None)

    def has_past_reference(self, reference: str) -> bool:
        """Whether `reference` is one of their past visits (see the module docstring)."""
        wanted = normalize_reference(reference)
        return bool(wanted) and any(b.reference == wanted for b in self.past)


def history(backend: BookingBackend, phone: str, now: Clock = utc_now) -> History:
    """Everything a client sees on Visits, from every profile with their number.

    The year back is read in 31-day pieces, a few at a time, so it takes about as long as
    three Square calls rather than twelve.
    """
    profiles = backend.find_customers_by_phone(phone)
    if not profiles:
        return History([], None, [], [])
    at = now()
    windows: list[tuple[datetime, datetime]] = []
    start = at - LOOKBACK
    while start < at + UPCOMING_WINDOW:
        stop = min(start + SEARCH_STEP, at + UPCOMING_WINDOW)
        windows.append((start, stop))
        start = stop
    with ThreadPoolExecutor(max_workers=6) as pool:
        pieces = pool.map(lambda w: bookings_of(backend, profiles, *w), windows)
    found = {b.id: b for piece in pieces for b in piece if b.is_active}
    bookings = sorted(found.values(), key=lambda b: b.start_at)
    return History(
        profiles=profiles,
        main=main_profile(backend, profiles),
        upcoming=[b for b in bookings if b.start_at >= at],
        past=[b for b in reversed(bookings) if b.start_at < at],
    )


def _signature(key: bytes, phone: str, expires: int) -> str:
    return hmac.new(key, f"visits|{phone}|{expires}".encode(), hashlib.sha256).hexdigest()


def issue_session(key: bytes, phone: str, now: datetime) -> str:
    """A sign-in for `phone`, good for 30 days: "<phone>.<expires>.<signature>"."""
    number = normalize_phone(phone)
    expires = int((now + SESSION_TTL).timestamp())
    return f"{number}.{expires}.{_signature(key, number, expires)}"


def session_phone(key: bytes, token: str | None, now: datetime) -> str | None:
    """The phone number a sign-in is for, or None if it's not valid or has expired."""
    phone, _, rest = (token or "").partition(".")
    expires_text, _, signature = rest.partition(".")
    if not phone or not expires_text.isdigit() or not signature:
        return None
    if now.timestamp() > int(expires_text):
        return None
    expected = _signature(key, phone, int(expires_text))
    return phone if hmac.compare_digest(expected, signature) else None
