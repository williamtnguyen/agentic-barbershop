"""The shop leaderboard: most visits, longest client and longest streak, since the shop opened.

Every client is on it, as first name and last initial, unless they hide themselves from
Visits; that choice is a field on their Square profile ("Leaderboard": hidden), so Square
stays the record. A signed-in client also sees their own spot.

Counts come from every booking since the shop's Square location was made, one client per
phone number. Reading all of that from Square on every visit would be slow, so a daily job
(`freeze`) saves a snapshot (leaderboard_store.py) and the page reads only that:

- Settled months (before the start of the month two months back; on Dec 13 that's
  everything before Oct 1) are counted once and kept. Each run adds the months that
  settled since. A booking that old doesn't change the board, even if it's edited later.
- Recent months are counted again on every run, up to the run, so the board is as of the
  last run: once a day.
- Who's hidden is saved too. Hiding or showing yourself changes the snapshot at once.

The admin page can rebuild it all from Square at any time. Until a run has saved the recent
months (right after a release that adds them), they're read from Square on each count.

The same counts give the shop's own numbers (`shop_pulse`): cuts since the first visit and
cuts each week, saved as a count per day with no names, so hidden clients count too.

Each count is kept in memory for a minute: reading the snapshot is one small file.
"""

import re
import threading
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, time, timedelta
from typing import Literal

from agent_service.booking import Clock, utc_now
from agent_service.leaderboard_store import Store
from agent_service.square.backend import BookingBackend
from agent_service.square.client import normalize_phone
from agent_service.square.models import Booking, Customer

# The saved file's layout. Change it, or what counts as a visit, and bump this: a file with
# another version is rebuilt. Older versions are still read while the rebuild runs, so the
# board doesn't empty after a deploy: version 1 had no counts per day, version 2 no minutes,
# version 3 no visits per month for each client.
VERSION = 4
READABLE = (1, 2, 3, 4)
LIVE_MONTHS = 2  # whole months before this one that are counted again on every run
NO_HISTORY = timedelta(days=3 * 365)  # how far back to go if Square doesn't say when it opened
KEPT_FOR = timedelta(minutes=1)
SHOWN = 10
WEEKS = 52  # weeks of cuts in the shop's numbers, this one included

Board = Literal["visits", "tenure", "streak"]
BOARDS: tuple[Board, ...] = ("visits", "tenure", "streak")


@dataclass(frozen=True)
class ClientStats:
    name: str  # first name and last initial, from the profile they book with most
    visits: int
    first: date  # their first visit
    streak: int  # months in a row with a cut, up to this month (or last, if not in yet)
    # Visits in each month ("2026-03": 2), for the rank race; None until the saved counts
    # have them.
    by_month: dict[str, int] | None = field(default=None, compare=False)
    added: int = 0  # of `visits`, cuts the owner added by hand (booked outside the app)


@dataclass(frozen=True)
class RankRace:
    months: list[str]  # "2026-01", oldest first, this month last
    # The biggest climbers, biggest climb first, each with their rank on the visits board at
    # the end of each month (None before their first visit), by phone number.
    people: list[tuple[str, list[int | None]]]


@dataclass(frozen=True)
class ShopPulse:
    total: int  # cuts since the first one
    since: date | None  # the first cut
    weeks: list[tuple[date, int]]  # (Sunday the week starts on, cuts), oldest first
    years: list[tuple[int, int]]  # (year, cuts), every year since the first cut
    months: list[int]  # cuts in each calendar month, Jan to Dec, all years together
    minutes: int | None  # booked minutes in all; None until the saved counts have them


@dataclass(frozen=True)
class Counted:
    clients: dict[str, ClientStats]  # by phone number
    days: dict[str, int] | None  # cuts per shop-local day; None until the saved counts have them
    hidden: set[str] | None  # phone numbers hidden from the board; None if not saved yet
    minutes: int | None = None  # booked minutes in all; None until the saved counts have them
    # Cuts the owner added by hand, in the months they were spread over ("2024-03": 2).
    added_months: dict[str, int] = field(default_factory=dict)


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


# --- Months ------------------------------------------------------------------------------


def month_start(day: date) -> date:
    return day.replace(day=1)


def add_months(day: date, months: int) -> date:
    index = day.year * 12 + day.month - 1 + months
    return date(index // 12, index % 12 + 1, 1)


def settled_before(today: date) -> date:
    """The first day that's still read live: the start of the month two months back."""
    return add_months(month_start(today), -LIVE_MONTHS)


def _midnight(day: date, backend: BookingBackend) -> datetime:
    return datetime.combine(day, time(), backend.tz)


def _windows(
    start: date, end: datetime, backend: BookingBackend
) -> list[tuple[datetime, datetime]]:
    """Whole shop-local months from `start` until `end`, the last one cut at `end`. A month
    is at most 31 days, which is as much as Square lists in one request."""
    windows = []
    day = month_start(start)
    while _midnight(day, backend) < end:
        stop = min(_midnight(add_months(day, 1), backend), end)
        windows.append((_midnight(day, backend), stop))
        day = add_months(day, 1)
    return windows


def _read(backend: BookingBackend, windows: list[tuple[datetime, datetime]]) -> list[list[Booking]]:
    """Each window's bookings, six requests at a time, in window order."""
    with ThreadPoolExecutor(max_workers=6) as pool:
        return list(pool.map(lambda w: backend.list_bookings(*w), windows))


# --- Tallies: per Square profile, so a merge or a new phone number is picked up on reading.


def _tally(
    clients: dict[str, dict], days: dict[str, int], bookings: list[Booking], before: datetime, tz
) -> int:
    """Add the visits among `bookings` (kept, and started before `before`) to `clients`, and
    to the shop's cuts per day in `days`. Returns their booked minutes."""
    minutes = 0
    for booking in bookings:
        if not (booking.is_active and booking.customer_id and booking.start_at < before):
            continue
        minutes += booking.duration_minutes or 0
        day = booking.start_at.astimezone(tz).date()
        days[day.isoformat()] = days.get(day.isoformat(), 0) + 1
        entry = clients.setdefault(
            booking.customer_id, {"visits": 0, "first": day.isoformat(), "months": []}
        )
        entry["visits"] += 1
        entry["first"] = min(entry["first"], day.isoformat())
        month = day.strftime("%Y-%m")
        if month not in entry["months"]:
            entry["months"].append(month)
        per_month = entry.setdefault("per_month", {})
        per_month[month] = per_month.get(month, 0) + 1
    return minutes


def _people(backend: BookingBackend, ids: list[str]) -> dict[str, dict]:
    """Each profile's phone number and name for the board ({} for profiles Square doesn't
    have any more, whose visits then drop off)."""
    found = backend.get_customers(ids)
    people = {}
    for customer_id, customer in found.items():
        people[customer_id] = {
            "phone": _phone(customer),
            "name": display_name(customer) if (customer.given_name or "").strip() else None,
        }
    return people


def _phone(customer: Customer) -> str | None:
    try:
        return normalize_phone(customer.phone_number) if customer.phone_number else None
    except ValueError:
        return None


def _usable(data: dict | None) -> dict | None:
    """Saved counts that can be read, older layouts included."""
    return data if data and data.get("version") in READABLE and "until" in data else None


def _current(data: dict | None) -> dict | None:
    """Saved counts the daily job can add to; anything else is rebuilt."""
    return data if (data := _usable(data)) and data["version"] == VERSION else None


# --- Saving settled months: the daily job -----------------------------------------------


def freeze(
    backend: BookingBackend, store: Store, now: Clock = utc_now, rebuild: bool = False
) -> dict:
    """Bring the saved counts up to the settled line: count each month that has settled
    since the last run (or, the first time or on `rebuild`, every month since the shop
    opened), and refresh the phone numbers and names. Returns a summary.

    Safe to stop at any point and run again: a first build saves after every few months
    and carries on from there. A rebuild works on a copy and only replaces the saved counts
    when it's done, so the board keeps working meanwhile.
    """
    at = now()
    today = at.astimezone(backend.tz).date()
    line = settled_before(today)
    saved = store.load()
    if not rebuild and _usable(saved) and not _current(saved):
        rebuild = True  # an older layout: rebuild it, reading the old one meanwhile
    data = None if rebuild else _current(saved)
    first_build = data is None
    if data is None or date.fromisoformat(data["until"]) < line:
        # There's counting to do: say so in the saved file, so the admin page knows a
        # recount is running even after a reload (until it's done or RUNNING_FOR passes).
        marked = dict(saved or {"version": VERSION})
        marked["running_since"] = _stamp(at)
        store.save(marked)
    if data is None:
        opened = backend.location_opened() or (today - NO_HISTORY)
        data = {
            "version": VERSION,
            "until": month_start(opened).isoformat(),
            "clients": {},
            "days": {},
            "minutes": 0,
            "people": {},
        }
        if not rebuild:
            data["running_since"] = _stamp(at)  # kept on the partial saves below

    until = date.fromisoformat(data["until"])
    windows = _windows(until, _midnight(line, backend), backend) if until < line else []
    added = 0
    for i in range(0, len(windows), 6):
        batch = windows[i : i + 6]
        for (_, stop), bookings in zip(batch, _read(backend, batch), strict=True):
            data["minutes"] += _tally(data["clients"], data["days"], bookings, stop, backend.tz)
            data["until"] = stop.astimezone(backend.tz).date().isoformat()
            added += 1
        if first_build and not rebuild:
            store.save(data)  # a long first build can resume from here

    # The months since: counted again each run, up to now, so the page reads only this file.
    upto = now()
    recent_clients: dict[str, dict] = {}
    recent_days: dict[str, int] = {}
    recent_minutes = 0
    start = date.fromisoformat(data["until"])
    for bookings in _read(backend, _windows(start, upto, backend)):
        recent_minutes += _tally(recent_clients, recent_days, bookings, upto, backend.tz)
    data["recent"] = {
        "at": _stamp(upto),
        "clients": recent_clients,
        "days": recent_days,
        "minutes": recent_minutes,
    }

    data["people"] = _people(backend, sorted(set(data["clients"]) | set(recent_clients)))
    data["hidden"] = _hidden(backend)  # read last, so a choice made meanwhile is kept
    data.pop("running_since", None)
    data["built_at"] = _stamp(now())
    store.save(data)
    forget()
    return {"until": data["until"], "months_added": added, "clients": len(data["clients"])}


def _hidden(backend: BookingBackend) -> list[str]:
    return sorted({p for c in backend.hidden_from_leaderboard() if (p := _phone(c))})


def note_hidden(store: Store, phone: str, hidden: bool) -> None:
    """Put a client's choice to hide or show themselves into the snapshot, so it shows now
    rather than after the next run. (Square has it already; the run reads it from there.)"""
    data = _usable(store.load())
    if data is None or "hidden" not in data:
        return  # nothing saved to change: it's read from Square until a run saves it
    phones = set(data["hidden"])
    phones = phones | {phone} if hidden else phones - {phone}
    if phones != set(data["hidden"]):
        data["hidden"] = sorted(phones)
        store.save(data)
    forget()


def _stamp(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat(timespec="seconds")


# A run that said it started longer ago than this has stopped (the job's limit is 10 minutes).
RUNNING_FOR = timedelta(minutes=15)


_asked_at: dict[int, datetime] = {}


def needs_rebuild(store: Store, now: Clock = utc_now) -> bool:
    """Whether the saved counts are missing or in an older layout, so the page should start
    a rebuild rather than wait for the daily run (after a release that changes the layout).
    Asked at most once every RUNNING_FOR per store and API instance, and not while one runs."""
    if store.inline:
        return False  # counted on the spot here (_count)
    at = now()
    with _lock:
        asked = _asked_at.get(id(store))
        if asked and timedelta(0) <= at - asked < RUNNING_FOR:
            return False
    if _current(store.load()) is not None or saved_summary(store, now)["running_since"]:
        return False
    with _lock:
        _asked_at[id(store)] = at
    return True


def saved_summary(store: Store, now: Clock = utc_now) -> dict:
    """What's saved, for the admin page: counted up to which day, when it was last brought
    up to date, for how many profiles, and since when a count has been running (if one is)."""
    raw = store.load() or {}
    started = raw.get("running_since")
    running = None
    if isinstance(started, str):
        try:
            since = datetime.fromisoformat(started)
        except ValueError:
            since = None
        if since and timedelta(0) <= now() - since < RUNNING_FOR:
            running = started
    data = _usable(raw)
    if data is None:
        return {"until": None, "built_at": None, "clients": 0, "running_since": running}
    return {
        "until": data["until"],
        "built_at": data.get("built_at"),
        "clients": len(data["clients"]),
        "running_since": running,
    }


# --- Reading: saved months plus the live ones -------------------------------------------


def _count(backend: BookingBackend, store: Store, at: datetime) -> Counted:
    today = at.astimezone(backend.tz).date()
    line = settled_before(today)
    data = _usable(store.load())
    if store.inline and _stale(data, today, line, backend):
        freeze(backend, store, lambda: at)  # nothing else keeps them up to date here
        data = _usable(store.load())

    clients: dict[str, dict] = {k: dict(v) for k, v in (data or {}).get("clients", {}).items()}
    people: dict[str, dict] = dict((data or {}).get("people", {}))
    recent = (data or {}).get("recent")
    hidden = set(data["hidden"]) if data and "hidden" in data else None
    if recent:
        live, live_days = recent["clients"], recent["days"]
        live_minutes = recent.get("minutes", 0)
    else:
        # Not saved yet: read the months since the settled line from Square. If the daily
        # job is behind, the months between what's saved and the line are missing until it
        # catches up: better a short gap than a slow page.
        live, live_days, live_minutes = {}, {}, 0
        for bookings in _read(backend, _windows(line, at, backend)):
            live_minutes += _tally(live, live_days, bookings, at, backend.tz)
    # The shop's numbers need every day since the first cut, so only once they're saved.
    days = None
    if data and "days" in data:
        days = dict(data["days"])
        for day, cuts in live_days.items():
            days[day] = days.get(day, 0) + cuts
    minutes = data["minutes"] + live_minutes if data and "minutes" in data else None
    for customer_id, entry in live.items():
        saved = clients.get(customer_id)
        if saved is None:
            clients[customer_id] = entry
        else:
            clients[customer_id] = {
                "visits": saved["visits"] + entry["visits"],
                "first": min(saved["first"], entry["first"]),
                "months": sorted(set(saved["months"]) | set(entry["months"])),
            }
            if "per_month" in saved and "per_month" in entry:
                per_month = dict(saved["per_month"])
                for month, n in entry["per_month"].items():
                    per_month[month] = per_month.get(month, 0) + n
                clients[customer_id]["per_month"] = per_month
    unknown = [c for c in clients if c not in people]
    if unknown:
        people.update(_people(backend, unknown))

    # One client per phone number: add up their profiles.
    by_phone: dict[str, list[str]] = defaultdict(list)
    for customer_id in clients:
        phone = (people.get(customer_id) or {}).get("phone")
        if phone:
            by_phone[phone].append(customer_id)
    stats = {}
    for phone, ids in by_phone.items():
        named = [c for c in ids if people[c].get("name")]
        if not named:  # nothing to show them as
            continue
        main = max(named, key=lambda c: clients[c]["visits"])
        months = {tuple(int(x) for x in m.split("-")) for c in ids for m in clients[c]["months"]}
        by_month: dict[str, int] | None = None
        if all("per_month" in clients[c] for c in ids):
            by_month = {}
            for c in ids:
                for month, n in clients[c]["per_month"].items():
                    by_month[month] = by_month.get(month, 0) + n
        stats[phone] = ClientStats(
            name=capitalized(people[main]["name"]),  # saved before names were tidied
            visits=sum(clients[c]["visits"] for c in ids),
            first=date.fromisoformat(min(clients[c]["first"] for c in ids)),
            streak=streak_months(months, today),  # type: ignore[arg-type]
            by_month=by_month,
        )
    added_months = _add_by_hand(stats, _added(store), days, today)
    return Counted(
        clients=stats, days=days, hidden=hidden, minutes=minutes, added_months=added_months
    )


# --- Cuts added by hand -----------------------------------------------------------------
#
# Clients who book by text or in person have cuts Square never saw. The owner adds
# them by hand, per client (by phone number): they count on the boards and in the shop's
# numbers, spread over the months from the client's first booked visit to now in step with
# how busy the shop was each month. They don't count toward streaks or the week grid, and
# don't move anyone's first visit. Kept in their own file (Store.added), never rebuilt.
#
# A client who has never booked through the app can be added too, with the name to show
# (they get a Square profile, admin_api.py) and, if known, when they started coming: their
# cuts are spread from then (or from the shop's first booked month) and they're on the
# boards like anyone else.

MAX_ADDED = 999
NOTE_LENGTH = 120
NAME_LENGTH = 40


def spread(cuts: int, weights: list[int]) -> list[int]:
    """`cuts` shared out in proportion to `weights`, as whole cuts that add up to exactly
    `cuts`: each share is the running total rounded, less the one before, so every share is
    within one of its fair part and the leftovers fall evenly along the way rather than in a
    clump. Equal shares if the weights are all zero. Integers throughout: same answer every
    time."""
    if cuts <= 0 or not weights:
        return [0] * len(weights)
    weights = [max(0, w) for w in weights]
    if sum(weights) == 0:
        weights = [1] * len(weights)
    total = sum(weights)
    shares, running, before = [], 0, 0
    for weight in weights:
        running += weight
        upto = (2 * cuts * running + total) // (2 * total)  # cuts * running / total, rounded
        shares.append(upto - before)
        before = upto
    return shares


def months_from(first: date, today: date) -> list[str]:
    """Every month from `first`'s to `today`'s, as "2026-03", oldest first."""
    months, y, m = [], first.year, first.month
    while (y, m) <= (today.year, today.month):
        months.append(f"{y:04d}-{m:02d}")
        y, m = (y, m + 1) if m < 12 else (y + 1, 1)
    return months


def _added(store: Store) -> dict[str, dict]:
    """The cuts added by hand, by phone number ({"cuts": 20, "note": "..."}, and for someone
    who never booked, "name" and maybe "since"), anything unreadable left out."""
    raw = store.added().load() or {}
    clients = raw.get("clients") if isinstance(raw.get("clients"), dict) else {}
    added = {}
    for phone, entry in clients.items():
        cuts = entry.get("cuts") if isinstance(entry, dict) else None
        if isinstance(cuts, int) and not isinstance(cuts, bool) and 0 < cuts <= MAX_ADDED:
            note = entry.get("note")
            added[phone] = {"cuts": cuts, "note": note if isinstance(note, str) else ""}
            name, since = entry.get("name"), entry.get("since")
            if isinstance(name, str) and name.strip():
                added[phone]["name"] = name.strip()[:NAME_LENGTH]
                try:
                    added[phone]["since"] = (
                        date.fromisoformat(since) if isinstance(since, str) else None
                    )
                except ValueError:
                    added[phone]["since"] = None
    return added


def _add_by_hand(
    stats: dict[str, ClientStats],
    added: dict[str, dict],
    days: dict[str, int] | None,
    today: date,
) -> dict[str, int]:
    """Put each client's added cuts into `stats` (in place), spread by the shop's booked
    cuts each month; returns the added cuts per month, all clients together."""
    shop_months: dict[str, int] = defaultdict(int)
    for day, cuts in (days or {}).items():
        shop_months[day[:7]] += cuts
    opened = date.fromisoformat(min(days)) if days else today
    all_added: dict[str, int] = defaultdict(int)
    for phone in sorted(added):  # sorted: the same result whatever order they were saved in
        client = stats.get(phone)
        if client is None and "name" in added[phone]:
            # Never booked through the app: on the boards from when they started coming.
            first = added[phone].get("since") or opened
            client = ClientStats(
                name=added[phone]["name"],
                visits=0,
                first=min(first, today),
                streak=0,
                by_month={} if days is not None else None,
            )
        if client is None:
            continue  # no booked visit to spread from (or no profile any more)
        cuts = added[phone]["cuts"]
        months = months_from(min(client.first, today), today)
        shares = dict(zip(months, spread(cuts, [shop_months[m] for m in months]), strict=True))
        by_month = None
        if client.by_month is not None:
            by_month = dict(client.by_month)
            for month, n in shares.items():
                if n:
                    by_month[month] = by_month.get(month, 0) + n
        for month, n in shares.items():
            if n:
                all_added[month] += n
        stats[phone] = replace(client, visits=client.visits + cuts, by_month=by_month, added=cuts)
    return dict(all_added)


def added_by_hand(store: Store) -> dict[str, dict]:
    """The cuts added by hand, by phone number, for the admin page."""
    return _added(store)


def set_added(
    store: Store,
    phone: str,
    cuts: int,
    note: str,
    at: datetime,
    *,
    name: str | None = None,
    since: date | None = None,
) -> None:
    """Add `cuts` by hand for a client, replacing what was added before; 0 takes them off.
    For someone who never booked through the app, `name` is how the boards show them and
    `since` when they started coming (kept from before if not given again)."""
    if not 0 <= cuts <= MAX_ADDED:
        raise ValueError(f"cuts must be 0 to {MAX_ADDED}")
    target = store.added()
    raw = target.load() or {}
    clients = dict(raw.get("clients") or {}) if isinstance(raw.get("clients"), dict) else {}
    if cuts:
        before = clients.get(phone) if isinstance(clients.get(phone), dict) else {}
        entry = {"cuts": cuts, "note": note.strip()[:NOTE_LENGTH], "at": _stamp(at)}
        name = name or before.get("name")
        if isinstance(name, str) and name.strip():
            entry["name"] = name.strip()[:NAME_LENGTH]
            kept = since.isoformat() if since else before.get("since")
            if kept:
                entry["since"] = kept
        clients[phone] = entry
    else:
        clients.pop(phone, None)
    target.save({"version": 1, "clients": clients})
    forget()


def _stale(data: dict | None, today: date, line: date, backend: BookingBackend) -> bool:
    """Whether a run is due: no current snapshot, months to add, or not run yet today."""
    if _current(data) is None or date.fromisoformat(data["until"]) < line or "recent" not in data:
        return True
    ran = datetime.fromisoformat(data["recent"]["at"]).astimezone(backend.tz).date()
    return ran < today


_kept: dict[tuple[int, int], tuple[datetime, Counted]] = {}
_lock = threading.Lock()


def _counted(backend: BookingBackend, store: Store, at: datetime) -> Counted:
    """The counts, read at most once a minute."""
    key = (id(backend), id(store))
    with _lock:
        held = _kept.get(key)
        if held and timedelta(0) <= at - held[0] < KEPT_FOR:
            return held[1]
    counted = _count(backend, store, at)
    with _lock:
        _kept[key] = (at, counted)
    return counted


def client_stats(
    backend: BookingBackend, store: Store, now: Clock = utc_now
) -> dict[str, ClientStats]:
    """Every client's stats by phone number."""
    return _counted(backend, store, now()).clients


def hidden_phones(backend: BookingBackend, store: Store, now: Clock = utc_now) -> set[str]:
    """Phone numbers hidden from the board: from the snapshot, or Square if not saved yet."""
    hidden = _counted(backend, store, now()).hidden
    return hidden if hidden is not None else set(_hidden(backend))


RACE_PEOPLE = 5
RACE_MONTHS = 12
RACE_WITHIN = 25  # climbers who are now this high on the visits board, or higher


def rank_race(
    stats: dict[str, ClientStats], today: date, people: int = RACE_PEOPLE
) -> RankRace | None:
    """The biggest climbers on the visits board: the `people` (now within RACE_WITHIN) who
    rose the most places over the last RACE_MONTHS months, with their rank at the end of
    each month (this one so far), among the clients in `stats` (pass only those shown).
    Someone new climbs from where they first came in. At the top, where a small shop's
    regulars keep their places, the ranks barely move; further down they do.

    None until the saved counts have visits per month, or if nobody climbed."""
    if not stats or any(s.by_month is None for s in stats.values()):
        return None
    y, m = today.year, today.month
    months = []
    for _ in range(RACE_MONTHS):
        months.append(f"{y:04d}-{m:02d}")
        y, m = (y, m - 1) if m > 1 else (y - 1, 12)
    months.reverse()
    ranks: dict[str, list[int | None]] = {phone: [] for phone in stats}
    for month in months:
        upto = {
            phone: sum(n for k, n in (s.by_month or {}).items() if k <= month)
            for phone, s in stats.items()
        }
        rows = sorted(
            (p for p in stats if upto[p] > 0),
            key=lambda p: (upto[p], -stats[p].first.toordinal()),
            reverse=True,
        )
        place: dict[str, int] = {}
        for i, phone in enumerate(rows):
            prev = rows[i - 1] if i else None
            tied = prev and (upto[prev], stats[prev].first) == (upto[phone], stats[phone].first)
            place[phone] = place[prev] if tied and prev else i + 1
        for phone in stats:
            ranks[phone].append(place.get(phone))

    def climb(phone: str) -> int:
        seen = [r for r in ranks[phone] if r is not None]
        return seen[0] - seen[-1]

    climbers = [p for p in stats if (now := ranks[p][-1]) and now <= RACE_WITHIN and climb(p) > 0]
    top = sorted(climbers, key=lambda p: (-climb(p), ranks[p][-1]))[:people]
    if not top:
        return None
    return RankRace(months=months, people=[(p, ranks[p]) for p in top])


def week_start(day: date) -> date:
    """The Sunday a week starts on."""
    return day - timedelta(days=(day.weekday() + 1) % 7)


def shop_pulse(backend: BookingBackend, store: Store, now: Clock = utc_now) -> ShopPulse | None:
    """The shop's numbers: cuts in all, in each of the last WEEKS weeks, each year and each
    calendar month, and booked minutes. None until the saved counts have cuts per day."""
    at = now()
    counted = _counted(backend, store, at)
    days = counted.days
    if days is None:
        return None
    this_week = week_start(at.astimezone(backend.tz).date())
    first = this_week - timedelta(weeks=WEEKS - 1)
    weeks = {first + timedelta(weeks=i): 0 for i in range(WEEKS)}
    for day, cuts in days.items():
        start = week_start(date.fromisoformat(day))
        if start in weeks:
            weeks[start] += cuts
    years: dict[int, int] = {}
    months = [0] * 12
    for day, cuts in [*days.items(), *counted.added_months.items()]:  # "2026-03-01" or "2026-03"
        years[int(day[:4])] = years.get(int(day[:4]), 0) + cuts
        months[int(day[5:7]) - 1] += cuts
    # Added cuts take the booked ones' average length.
    booked, added = sum(days.values()), sum(counted.added_months.values())
    minutes = counted.minutes
    if minutes is not None and booked and added:
        minutes += round(minutes / booked * added)
    if years:  # every year from the first, even one with no cuts
        years = {y: years.get(y, 0) for y in range(min(years), at.astimezone(backend.tz).year + 1)}
    return ShopPulse(
        total=sum(days.values()) + added,
        since=date.fromisoformat(min(days)) if days else None,
        weeks=sorted(weeks.items()),
        years=sorted(years.items()),
        months=months,
        minutes=minutes,
    )


def forget() -> None:
    """Drop the counts kept in memory, so the next read counts again."""
    with _lock:
        _kept.clear()
        _asked_at.clear()


def display_name(customer: Customer) -> str:
    """First name and last initial: "Marcus T."."""
    first = capitalized((customer.given_name or "").strip()) or "Client"
    last = (customer.family_name or "").strip()
    return f"{first} {last[0].upper()}." if last else first


def capitalized(name: str) -> str:
    """A name as typed into Square, with each part starting in a capital: "haider" and
    "HAIDER" become "Haider", "jean-luc" "Jean-Luc". Capitals inside a part stay ("DeShawn")."""
    if len(name) > 1 and name.isupper():
        name = name.lower()
    return re.sub(r"(^|[\s\-'])(\w)", lambda m: m.group(1) + m.group(2).upper(), name)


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
