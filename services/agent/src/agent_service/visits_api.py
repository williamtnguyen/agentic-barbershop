"""The Visits tab: sign in with phone number and a booking reference, then see your visits."""

import logging
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from pydantic import BaseModel, Field, field_validator

from agent_service.booking import service_for
from agent_service.booking_api import SQUARE_DOWN, Backend, Human, Now, Unpaid, VerificationKey
from agent_service.leaderboard import (
    BOARDS,
    SHOWN,
    Board,
    client_stats,
    counts,
    display_name,
    hidden_phones,
    needs_rebuild,
    note_hidden,
    rank_race,
    ranked,
    shop_pulse,
    sort_key,
    value_label,
)
from agent_service.leaderboard_store import Store
from agent_service.payments import payments_for
from agent_service.square.client import SquareError, normalize_phone
from agent_service.square.profiles import main_profile
from agent_service.visits import SESSION_TTL, History, history, issue_session, session_phone

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/visits")

SESSION_HEADER = "X-Visits-Session"
NO_MATCH = (
    "No cut from the past year matches that phone number and reference. Use the reference "
    "of a cut you've already had, or ask us for a sign-in link."
)
SIGNED_OUT = "You're signed out. Sign in again to see your visits."
# Past visits listed, newest first; the count covers the whole year.
PAST_SHOWN = 20


class SignIn(BaseModel):
    phone: str
    reference: str = Field(min_length=1, max_length=64)

    @field_validator("phone")
    @classmethod
    def _valid_phone(cls, value: str) -> str:
        return normalize_phone(value)


class UpcomingVisit(BaseModel):
    reference: str
    service_id: str | None
    service: str
    start: str  # shop-local, YYYY-MM-DDTHH:MM
    when: str


class PastVisit(BaseModel):
    reference: str
    service_id: str | None
    service: str
    date: date
    note: str | None
    # Paid or not, only for visits since the shop started tracking payments, and only
    # when Square's payments can be read; otherwise None and nothing is shown.
    paid: bool | None


class Visits(BaseModel):
    first_name: str | None
    client_since: date | None
    visits_this_year: int
    upcoming: list[UpcomingVisit]
    past: list[PastVisit]


class Session(BaseModel):
    token: str
    expires_in: int
    visits: Visits


def _visits(backend: Backend, found: History, now: Now, unpaid: Unpaid) -> Visits:
    tz = backend.tz
    shown = found.past[:PAST_SHOWN]
    since = unpaid.since
    tracked = [b for b in shown if since and b.start_at.astimezone(tz).date() >= since]
    paid = payments_for(backend, tracked, now) if tracked else {}

    def name(booking):
        service = service_for(backend, booking)
        return service.name if service else "Appointment"

    def paid_state(booking) -> bool | None:
        if paid is None or booking.id not in paid:
            return None
        return paid[booking.id] is not None

    return Visits(
        first_name=found.main.given_name if found.main else None,
        client_since=found.client_since,
        visits_this_year=len(found.past),
        upcoming=[
            UpcomingVisit(
                reference=b.reference,
                service_id=b.service_variation_id,
                service=name(b),
                start=b.start_at.astimezone(tz).strftime("%Y-%m-%dT%H:%M"),
                when=b.start_at.astimezone(tz).strftime("%A, %B %-d at %-I:%M %p"),
            )
            for b in found.upcoming
        ],
        past=[
            PastVisit(
                reference=b.reference,
                service_id=b.service_variation_id,
                service=name(b),
                date=b.start_at.astimezone(tz).date(),
                note=b.customer_note,
                paid=paid_state(b),
            )
            for b in shown
        ],
    )


@router.post("/session", dependencies=[Human])
def sign_in(
    body: SignIn, backend: Backend, key: VerificationKey, now: Now, unpaid: Unpaid
) -> Session:
    """Sign in with a phone number and the reference of a cut from the past year."""
    try:
        found = history(backend, body.phone, now)
        if not found.has_past_reference(body.reference):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, NO_MATCH)
        visits = _visits(backend, found, now, unpaid)
    except SquareError as error:
        logger.exception("visits sign-in failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    return Session(
        token=issue_session(key, body.phone, now()),
        expires_in=int(SESSION_TTL.total_seconds()),
        visits=visits,
    )


@router.get("")
def your_visits(
    backend: Backend,
    key: VerificationKey,
    now: Now,
    unpaid: Unpaid,
    session: Annotated[str | None, Header(alias=SESSION_HEADER)] = None,
) -> Visits:
    """The signed-in client's upcoming bookings and past year of visits."""
    phone = session_phone(key, session, now())
    if phone is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, SIGNED_OUT)
    try:
        return _visits(backend, history(backend, phone, now), now, unpaid)
    except SquareError as error:
        logger.exception("reading visits failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error


# --- Leaderboard --------------------------------------------------------------------


def get_leaderboard_store(request: Request) -> Store:
    return request.app.state.get_leaderboard_store()


LeaderboardStore = Annotated[Store, Depends(get_leaderboard_store)]


class LeaderboardEntry(BaseModel):
    rank: int
    name: str  # first name and last initial
    value: str  # "31 visits", "since Mar 2024", "8 months"
    you: bool = False
    # The same numbers, for the charts: nothing the labels don't already show.
    visits: int
    streak: int  # months in a row
    since: date  # the month of their first visit


class LeaderboardBoard(BaseModel):
    board: Board
    entries: list[LeaderboardEntry]
    # The signed-in client's place, on the board or (if they've hidden) where they'd be.
    your_rank: int | None = None
    your_value: str | None = None


class ShopWeek(BaseModel):
    start: date  # the Sunday it starts on
    cuts: int


class ShopYear(BaseModel):
    year: int
    cuts: int


class ShopNumbers(BaseModel):
    total: int  # cuts since the first one
    since: date | None
    weeks: list[ShopWeek]  # the last 52, oldest first, this week last
    years: list[ShopYear]  # every year since the first cut
    months: list[int]  # cuts in each calendar month, Jan to Dec, all years together
    hours: int | None  # booked hours in all, rounded; None until saved


class RacePerson(BaseModel):
    name: str
    you: bool = False
    ranks: list[int | None]  # on the visits board at the end of each month; None before


class RankRaceOut(BaseModel):
    months: list[str]  # "2026-01", oldest first, this month (so far) last
    people: list[RacePerson]  # the 5 who climbed the most places, biggest climb first


class Leaderboard(BaseModel):
    boards: list[LeaderboardBoard]
    # The shop's own numbers, no names; None until the saved counts have them.
    shop: ShopNumbers | None = None
    # The biggest climbers on the visits board this year; None until the saved counts have
    # it, or if nobody climbed.
    race: RankRaceOut | None = None
    signed_in: bool
    # Signed in: whether they're shown (they've visits and haven't hidden), and as what.
    on_board: bool = False
    shown_as: str | None = None


class LeaderboardChoice(BaseModel):
    on: bool


def _leaderboard(backend: Backend, store: Store, now: Now, phone: str | None) -> Leaderboard:
    stats = client_stats(backend, store, now)
    hidden = hidden_phones(backend, store, now)
    shown = [p for p in stats if p not in hidden]
    you = stats.get(phone) if phone else None
    boards = []
    for board in BOARDS:
        rows = ranked([(p, stats[p]) for p in shown], board)
        entry = LeaderboardBoard(
            board=board,
            entries=[
                LeaderboardEntry(
                    rank=rank,
                    name=s.name,
                    value=value_label(s, board),
                    you=p == phone,
                    visits=s.visits,
                    streak=s.streak,
                    since=s.first.replace(day=1),
                )
                for rank, p, s in rows[:SHOWN]
            ],
        )
        if you and counts(you, board):
            mine = next((rank for rank, p, _ in rows if p == phone), None)
            better = sum(1 for _, _, s in rows if sort_key(s, board) > sort_key(you, board))
            entry.your_rank = mine or better + 1
            entry.your_value = value_label(you, board)
        boards.append(entry)
    shown_as = None
    if you:
        shown_as = you.name
    elif phone:
        main = main_profile(backend, backend.find_customers_by_phone(phone))
        shown_as = display_name(main) if main else None
    pulse = shop_pulse(backend, store, now)
    shop = None
    if pulse:
        weeks = [ShopWeek(start=start, cuts=cuts) for start, cuts in pulse.weeks]
        shop = ShopNumbers(
            total=pulse.total,
            since=pulse.since,
            weeks=weeks,
            years=[ShopYear(year=y, cuts=c) for y, c in pulse.years],
            months=pulse.months,
            hours=round(pulse.minutes / 60) if pulse.minutes is not None else None,
        )
    today = now().astimezone(backend.tz).date()
    race = rank_race({p: stats[p] for p in shown}, today)
    race_out = None
    if race:
        race_out = RankRaceOut(
            months=race.months,
            people=[
                RacePerson(name=stats[p].name, you=p == phone, ranks=ranks)
                for p, ranks in race.people
            ],
        )
    return Leaderboard(
        boards=boards,
        shop=shop,
        race=race_out,
        signed_in=phone is not None,
        on_board=you is not None and phone not in hidden,
        shown_as=shown_as,
    )


@router.get("/leaderboard")
def leaderboard(
    request: Request,
    backend: Backend,
    store: LeaderboardStore,
    key: VerificationKey,
    now: Now,
    session: Annotated[str | None, Header(alias=SESSION_HEADER)] = None,
) -> Leaderboard:
    """The shop leaderboard, open to all; signed in, it adds the client's own spot."""
    phone = session_phone(key, session, now())
    if needs_rebuild(store, now):
        # A release changed what's saved: rebuild now rather than at the daily run. The board
        # reads the older counts meanwhile.
        request.app.state.start_leaderboard_rebuild()
    try:
        return _leaderboard(backend, store, now, phone)
    except SquareError as error:
        logger.exception("reading the leaderboard failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error


@router.put("/leaderboard")
def choose_leaderboard(
    body: LeaderboardChoice,
    backend: Backend,
    store: LeaderboardStore,
    key: VerificationKey,
    now: Now,
    session: Annotated[str | None, Header(alias=SESSION_HEADER)] = None,
) -> Leaderboard:
    """Show or hide the client on the leaderboard, on every profile with their number."""
    phone = session_phone(key, session, now())
    if phone is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, SIGNED_OUT)
    try:
        for profile in backend.find_customers_by_phone(phone):
            backend.set_hidden_from_leaderboard(profile.id, not body.on)
        note_hidden(store, phone, not body.on)
        return _leaderboard(backend, store, now, phone)
    except SquareError as error:
        logger.exception("changing the leaderboard choice failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
