"""The shop leaderboard: most visits, longest client and longest streak.

Every client is on it, as first name and last initial, unless they hide themselves from
Visits; that choice is a field on their Square profile ("Leaderboard": hidden), so Square
stays the record. A signed-in client also sees their own spot.

Everything comes from the shop's bookings over the last three years, one client per phone
number (square/profiles.py). Reading them takes a few dozen Square calls, so the counts are
kept for an hour; who's hidden is read fresh each time, so hiding shows at once."""

import threading
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Literal

from agent_service.booking import Clock, utc_now
from agent_service.square.backend import BookingBackend
from agent_service.square.client import normalize_phone
from agent_service.square.models import Booking, Customer

LOOKBACK = timedelta(days=3 * 365)
SEARCH_STEP = timedelta(days=31)  # Square lists at most 31 days of bookings per request
KEPT_FOR = timedelta(hours=1)
SHOWN = 10

Board = Literal["visits", "tenure", "streak"]
BOARDS: tuple[Board, ...] = ("visits", "tenure", "streak")


@dataclass(frozen=True)
class ClientStats:
    name: str  # first name and last initial, from the profile they book with most
    visits: int
    first: date  # their first visit, or when their profile was made if that's earlier
    streak: int  # months in a row with a cut, up to this month (or last, if not in yet)


def streak_months(months: set[tuple[int, int]], today: date) -> int:
    """Months in a row with a visit, counting back from this month, or from last month when
    this month's cut hasn't happened yet."""
    year, month = today.year, today.month

    def back(y: int, m: int) -> tuple[int, int]:
        return (y, m - 1) if m > 1 else (y - 1, 12)

    if (year, month) not in months:
        year, month = back(year, month)
    count = 0
    while (year, month) in months:
        count += 1
        year, month = back(year, month)
    return count


def _phone(customer: Customer) -> str | None:
    try:
        return normalize_phone(customer.phone_number) if customer.phone_number else None
    except ValueError:
        return None


def _scan(backend: BookingBackend, now: datetime) -> dict[str, ClientStats]:
    """Every client's stats from the shop's past bookings, by phone number."""
    windows = []
    start = now - LOOKBACK
    while start < now:
        windows.append((start, min(start + SEARCH_STEP, now)))
        start += SEARCH_STEP
    with ThreadPoolExecutor(max_workers=6) as pool:
        pieces = list(pool.map(lambda w: backend.list_bookings(*w), windows))
    kept: dict[str, Booking] = {}
    for piece in pieces:
        for booking in piece:
            if booking.is_active and booking.customer_id and booking.start_at < now:
                kept[booking.id] = booking
    customers = backend.get_customers(sorted({b.customer_id or "" for b in kept.values()}))

    dates: dict[str, list[date]] = defaultdict(list)
    made: dict[str, list[date]] = defaultdict(list)
    profiles: dict[str, list[Customer]] = defaultdict(list)
    used: dict[str, int] = defaultdict(int)  # bookings per profile
    tz = backend.tz
    for booking in kept.values():
        customer = customers.get(booking.customer_id or "")
        phone = _phone(customer) if customer else None
        if phone:
            dates[phone].append(booking.start_at.astimezone(tz).date())
            used[booking.customer_id or ""] += 1
    for customer in customers.values():
        phone = _phone(customer)
        if phone:
            profiles[phone].append(customer)
            if customer.created_at:
                made[phone].append(customer.created_at.astimezone(tz).date())

    def name(phone: str) -> str | None:
        """From the profile with a name they book with most; None if none has a first name."""
        named = [c for c in profiles[phone] if (c.given_name or "").strip()]
        best = max(named, key=lambda c: (used[c.id], bool(c.family_name)), default=None)
        return display_name(best) if best else None

    today = now.astimezone(tz).date()
    stats = {}
    for phone, days in dates.items():
        shown = name(phone)
        if shown is None:  # nothing to show them as
            continue
        stats[phone] = ClientStats(
            name=shown,
            visits=len(days),
            first=min(days + made[phone]),
            streak=streak_months({(d.year, d.month) for d in days}, today),
        )
    return stats


_kept: dict[int, tuple[datetime, dict[str, ClientStats]]] = {}
_lock = threading.Lock()


def client_stats(backend: BookingBackend, now: Clock = utc_now) -> dict[str, ClientStats]:
    """Every client's stats by phone number, read at most once an hour."""
    at = now()
    with _lock:
        held = _kept.get(id(backend))
        if held and at - held[0] < KEPT_FOR:
            return held[1]
    stats = _scan(backend, at)
    with _lock:
        _kept[id(backend)] = (at, stats)
    return stats


def forget() -> None:
    """Drop the kept stats (tests, and after a change that should show at once)."""
    with _lock:
        _kept.clear()


def display_name(customer: Customer) -> str:
    """First name and last initial: "Marcus T."."""
    first = (customer.given_name or "").strip() or "Client"
    last = (customer.family_name or "").strip()
    return f"{first} {last[0].upper()}." if last else first


def sort_key(stats: ClientStats, board: Board) -> tuple:
    """Bigger is better on every board (an earlier first visit is a longer client)."""
    if board == "visits":
        return (stats.visits, -stats.first.toordinal())
    if board == "tenure":
        return (-stats.first.toordinal(), stats.visits)
    return (stats.streak, stats.visits)


def value_label(stats: ClientStats, board: Board) -> str:
    if board == "visits":
        return f"{stats.visits} {'visit' if stats.visits == 1 else 'visits'}"
    if board == "tenure":
        return f"since {stats.first.strftime('%b %Y')}"
    return f"{stats.streak} {'month' if stats.streak == 1 else 'months'}"


def counts(stats: ClientStats, board: Board) -> bool:
    """Whether a client belongs on a board: a streak board of zeros says nothing."""
    return board != "streak" or stats.streak > 0


def ranked(rows: list[tuple[str, ClientStats]], board: Board) -> list[tuple[int, str, ClientStats]]:
    """Rows best first with their rank; ties share a rank (1, 2, 2, 4)."""
    rows = sorted(
        (r for r in rows if counts(r[1], board)), key=lambda r: sort_key(r[1], board), reverse=True
    )
    out: list[tuple[int, str, ClientStats]] = []
    for i, (key, stats) in enumerate(rows):
        same = out and sort_key(out[-1][2], board) == sort_key(stats, board)
        out.append((out[-1][0] if same else i + 1, key, stats))
    return out
