"""Admin API for the owner: sign-in, the shop's schedule, and the owner's assistant.

Sign-in checks the password against ADMIN_PASSWORD_HASH, a salted scrypt hash
(admin_password.py), and gives a session token that expires after 30 minutes. The token
is an HMAC keyed by the stored secret, so changing the password signs everyone out, and
nothing needs storing server-side. Admin is off until a hash, or a plain ADMIN_PASSWORD of
12+ characters, is set.
"""

import base64
import binascii
import hashlib
import hmac
import logging
import time
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field, field_validator

from agent_service import admin_password as password_hash
from agent_service.agents.cards import Card, latest_per_type
from agent_service.booking import service_for, shop_bookings
from agent_service.booking_api import SQUARE_DOWN, Backend, Human, Now, VerificationKey
from agent_service.chat_session import ChatTurn, run_chat
from agent_service.instagram import (
    InstagramError,
    NoAccountShared,
    Post,
    bring_over,
    check_connection,
    connect_url,
    connection,
    disconnect,
    finish_connect,
    list_posts,
    state_is_valid,
)
from agent_service.leaderboard import (
    MAX_ADDED,
    NOTE_LENGTH,
    added_by_hand,
    capitalized,
    client_stats,
    display_name,
    hidden_phones,
    note_hidden,
    saved_summary,
    set_added,
    sort_key,
)
from agent_service.payments import METHODS, PaymentError, mark_paid, mark_unpaid, payments_for
from agent_service.payments_api import KeyInfo, Keys, NewKey, key_info, make_key, revoke_key
from agent_service.square.client import SquareError, normalize_phone
from agent_service.square.models import Customer, Payment
from agent_service.square.profiles import duplicate_groups, main_profile
from agent_service.style_catalog import (
    ASK_FOR_LENGTH,
    BUILT_IN,
    NAME_LENGTH,
    NOTES_LENGTH,
    CatalogError,
    add_cut,
    catalog,
    cut_ids,
    delete_cut,
    deleted_cuts,
    reset_cut,
    update_cut,
)
from agent_service.style_photos import (
    CACHE_FOREVER,
    MAX_BYTES,
    MemoryPhotoStore,
    Photo,
    PhotoError,
    PhotoStore,
    add_photo,
    finish_video,
    photos_by_cut,
    remove_all,
    remove_photo,
    reorder_photos,
    start_video,
)
from agent_service.usage import record_model_call
from agent_service.visits import SESSION_TTL, issue_session
from agent_service.visits_api import LeaderboardStore

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/admin")

MIN_PASSWORD_LENGTH = 12
SESSION_SECONDS = 30 * 60
NOT_SET_UP = (
    "Admin isn't set up. Set ADMIN_PASSWORD_HASH (or ADMIN_PASSWORD, 12+ characters) and restart."
)
SIGNED_OUT = "Your admin session ended. Sign in again."
# A wrong password waits this long before answering, so guessing is about one try a second
# (on top of the bot check, and the hash's own cost).
WRONG_PASSWORD_DELAY = 1.0


@dataclass(frozen=True)
class AdminSecret:
    """What signs the owner in: the password's hash (or, without one, the password), which
    also keys the session tokens, so changing it signs everyone out."""

    stored: str
    hashed: bool

    def matches(self, typed: str) -> bool:
        if self.hashed:
            return password_hash.verify(typed, self.stored)
        return hmac.compare_digest(typed.encode(), self.stored.encode())

    def key(self) -> bytes:
        return hashlib.sha256(f"admin-session|{self.stored}".encode()).digest()


def issue_token(secret: AdminSecret, now: float) -> tuple[str, int]:
    expires = int(now) + SESSION_SECONDS
    signature = hmac.new(secret.key(), str(expires).encode(), hashlib.sha256).hexdigest()
    return f"{expires}.{signature}", expires


def token_is_valid(secret: AdminSecret, token: str, now: float) -> bool:
    expires, _, signature = token.partition(".")
    if not expires.isdigit() or int(expires) <= now:
        return False
    expected = hmac.new(secret.key(), expires.encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(signature, expected)


def admin_secret(request: Request) -> AdminSecret:
    hashed = request.app.state.get_admin_password_hash()
    if password_hash.is_hash(hashed):
        return AdminSecret(hashed, hashed=True)
    password = request.app.state.get_admin_password()
    if len(password) < MIN_PASSWORD_LENGTH:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_SET_UP)
    return AdminSecret(password, hashed=False)


Secret = Annotated[AdminSecret, Depends(admin_secret)]


def require_admin(secret: Secret, authorization: Annotated[str, Header()] = "") -> None:
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token_is_valid(secret, token, time.time()):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, SIGNED_OUT)


Admin = Depends(require_admin)


class SignIn(BaseModel):
    password: str = Field(min_length=1, max_length=200)


class Session(BaseModel):
    token: str
    expires_at: int


@router.post("/session", dependencies=[Human])
def sign_in(body: SignIn, secret: Secret) -> Session:
    """Sign the owner in for SESSION_SECONDS. Behind the bot check, so guessing takes a
    browser per try."""
    if not secret.matches(body.password):
        time.sleep(WRONG_PASSWORD_DELAY)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "That password isn't right.")
    token, expires = issue_token(secret, time.time())
    return Session(token=token, expires_at=expires)


# Square refused a payment write: most likely the app was authorized before it asked for
# payment access (docs/DEVELOPING.md, "Square sign-in").
PAYMENTS_DOWN = (
    "Square didn't record that. Try again; if it keeps failing, run the Square sign-in "
    "step again so the app can record payments."
)


class PaymentView(BaseModel):
    method: str  # "Venmo", "Cash", "Card"...
    amount_cents: int
    # Recorded from here against this booking, so it can be undone here. A card payment
    # from the Square app is refunded in the Square app.
    undoable: bool


def _payment_view(payment: Payment | None, booking_id: str) -> PaymentView | None:
    if payment is None:
        return None
    return PaymentView(
        method=payment.method,
        amount_cents=payment.amount_cents,
        undoable=payment.reference_id == booking_id,
    )


class ScheduledBooking(BaseModel):
    id: str
    reference: str
    start: str  # YYYY-MM-DDTHH:MM, shop-local
    time: str  # "12:00 PM – 12:55 PM"
    service: str
    client: str
    phone: str | None
    note: str | None
    price_cents: int | None
    payment: PaymentView | None


class ScheduleDay(BaseModel):
    date: date
    bookings: list[ScheduledBooking]


class Schedule(BaseModel):
    days: list[ScheduleDay]
    # False when Square's payments couldn't be read: paid or not is unknown.
    payments_tracked: bool


def _clock(value) -> str:
    return value.strftime("%-I:%M %p")


@router.get("/schedule", dependencies=[Admin])
def schedule(
    backend: Backend, now: Now, start: date, days: Annotated[int, Query(ge=1, le=42)] = 1
) -> Schedule:
    """Booked appointments for `days` days from `start` (up to 42: a month view's six
    weeks), grouped by day, each with its payment if paid."""
    last = start + timedelta(days=days - 1)
    try:
        rows = shop_bookings(backend, start, last)
    except SquareError as error:
        logger.exception("schedule failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error

    paid = payments_for(backend, [b for b, _ in rows], now)
    by_day: dict[date, list[ScheduledBooking]] = {start + timedelta(i): [] for i in range(days)}
    tz = backend.tz
    for booking, customer in rows:
        local = booking.start_at.astimezone(tz)
        service = service_for(backend, booking)
        minutes = booking.duration_minutes or (service.duration_minutes if service else 0)
        by_day.setdefault(local.date(), []).append(
            ScheduledBooking(
                id=booking.id,
                reference=booking.reference,
                start=local.strftime("%Y-%m-%dT%H:%M"),
                time=f"{_clock(local)} – {_clock(local + timedelta(minutes=minutes))}",
                service=service.name if service else "Appointment",
                client=customer.display_name if customer else "Unknown client",
                phone=customer.phone_number if customer else None,
                note=booking.customer_note,
                price_cents=service.price_cents if service else None,
                payment=_payment_view((paid or {}).get(booking.id), booking.id),
            )
        )
    return Schedule(
        days=[ScheduleDay(date=d, bookings=b) for d, b in sorted(by_day.items())],
        payments_tracked=paid is not None,
    )


class MarkPaid(BaseModel):
    method: Literal[METHODS]  # type: ignore[valid-type]
    amount_cents: int = Field(gt=0, le=100_000)


def _booking(backend: Backend, booking_id: str):
    try:
        booking = backend.get_booking(booking_id)
    except SquareError as error:
        logger.exception("reading a booking failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    if booking is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That booking isn't in Square.")
    return booking


@router.put("/bookings/{booking_id}/payment", dependencies=[Admin])
def record_payment(booking_id: str, body: MarkPaid, backend: Backend, now: Now) -> PaymentView:
    """Mark a booking paid: records cash, Venmo or Zelle in Square against the booking."""
    booking = _booking(backend, booking_id)
    try:
        payment = mark_paid(backend, booking, body.method, body.amount_cents, now)
    except PaymentError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except SquareError as error:
        logger.exception("recording a payment failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, PAYMENTS_DOWN) from error
    view = _payment_view(payment, booking.id)
    assert view is not None
    return view


@router.delete("/bookings/{booking_id}/payment", dependencies=[Admin])
def undo_payment(booking_id: str, backend: Backend, now: Now) -> Response:
    """Mark a booking unpaid: Square shows the recorded payment as refunded."""
    booking = _booking(backend, booking_id)
    try:
        mark_unpaid(backend, booking, now)
    except PaymentError as error:
        raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from error
    except SquareError as error:
        logger.exception("undoing a payment failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, PAYMENTS_DOWN) from error
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/payments-api-key", dependencies=[Admin])
def payments_api_key(store: Keys) -> KeyInfo:
    """Whether the assistant's payments API key is on (never the key itself)."""
    return key_info(store)


@router.post("/payments-api-key", dependencies=[Admin])
def new_payments_api_key(store: Keys, now: Now) -> NewKey:
    """A new key for the payments API, shown this once. Any old key stops working."""
    return make_key(store, now())


@router.delete("/payments-api-key", dependencies=[Admin])
def revoke_payments_api_key(store: Keys) -> KeyInfo:
    """Turn the payments API off: the key stops working at once."""
    revoke_key(store)
    return key_info(store)


class ProfileView(BaseModel):
    id: str
    name: str
    email: str | None = None
    # Shop-local day the profile was made, when Square says.
    created: date | None = None
    # Where new bookings go (square/profiles.py): the profile to keep when merging.
    main: bool = False


class DuplicateClient(BaseModel):
    phone: str
    profiles: list[ProfileView]


class DuplicateClients(BaseModel):
    clients: list[DuplicateClient]


def _profile_view(backend: Backend, customer: Customer, main: bool) -> ProfileView:
    return ProfileView(
        id=customer.id,
        name=customer.display_name,
        email=customer.email_address,
        created=customer.created_at.astimezone(backend.tz).date() if customer.created_at else None,
        main=main,
    )


@router.get("/clients/duplicates", dependencies=[Admin])
def duplicate_clients(backend: Backend) -> DuplicateClients:
    """Clients with more than one Square profile for one phone number, main profile first.

    The site already treats them as one client; merging them in Square tidies it up.
    """
    try:
        groups = duplicate_groups(backend.list_customers())
        clients = []
        for group in groups:
            main = main_profile(backend, group)
            ordered = sorted(group, key=lambda p: p is not main)
            clients.append(
                DuplicateClient(
                    phone=group[0].phone_number or "",
                    profiles=[_profile_view(backend, p, p is main) for p in ordered],
                )
            )
    except SquareError as error:
        logger.exception("listing duplicate clients failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error
    return DuplicateClients(clients=clients)


class VisitsLinkRequest(BaseModel):
    phone: str

    @field_validator("phone")
    @classmethod
    def _valid_phone(cls, value: str) -> str:
        return normalize_phone(value)


class VisitsLink(BaseModel):
    # The page adds it to the site's /visits link; opening that signs the client in.
    token: str
    expires_in: int


@router.post("/visits-link", dependencies=[Admin])
def visits_link(body: VisitsLinkRequest, key: VerificationKey, now: Now) -> VisitsLink:
    """A sign-in for a client's Visits, for the owner to send them (they have no reference)."""
    return VisitsLink(
        token=issue_session(key, body.phone, now()),
        expires_in=int(SESSION_TTL.total_seconds()),
    )


class LeaderboardCounts(BaseModel):
    # Settled months are counted up to (not including) this day; None before the first build.
    until: date | None
    built_at: str | None  # when the saved counts were last brought up to date (UTC)
    clients: int
    running_since: str | None = None  # when the count that's running now started (UTC)


ALREADY_RECOUNTING = "A recount is already running. It's usually done within a minute."


@router.get("/leaderboard", dependencies=[Admin])
def leaderboard_counts(store: LeaderboardStore, now: Now) -> LeaderboardCounts:
    """What the leaderboard has saved (leaderboard.py), for the admin page."""
    return LeaderboardCounts(**saved_summary(store, now))


@router.post("/leaderboard/rebuild", dependencies=[Admin], status_code=status.HTTP_202_ACCEPTED)
def rebuild_leaderboard(request: Request, store: LeaderboardStore, now: Now) -> dict[str, bool]:
    """Recount the leaderboard from scratch in the background (usually under a minute),
    such as after fixing old bookings in Square. The board keeps its old counts until it's
    done. Refused while a count is already running."""
    if saved_summary(store, now)["running_since"]:
        raise HTTPException(status.HTTP_409_CONFLICT, ALREADY_RECOUNTING)
    request.app.state.start_leaderboard_rebuild()
    return {"started": True}


BOARD_CLIENTS = 25  # the clients the owner can hide: the top of the board and the climbers


class BoardClient(BaseModel):
    phone: str
    name: str  # as the board shows it
    visits: int
    hidden: bool


class BoardClients(BaseModel):
    # The top BOARD_CLIENTS by visits, hidden or not, then anyone else hidden.
    clients: list[BoardClient]


class HideChoice(BaseModel):
    phone: str = Field(min_length=7, max_length=20)
    hidden: bool


def _board_clients(backend, store, now) -> BoardClients:
    stats = client_stats(backend, store, now)
    hidden = hidden_phones(backend, store, now)
    order = sorted(stats, key=lambda p: sort_key(stats[p], "visits"), reverse=True)
    shown = order[:BOARD_CLIENTS] + [p for p in order[BOARD_CLIENTS:] if p in hidden]
    return BoardClients(
        clients=[
            BoardClient(phone=p, name=stats[p].name, visits=stats[p].visits, hidden=p in hidden)
            for p in shown
        ]
    )


@router.get("/leaderboard/clients", dependencies=[Admin])
def board_clients(backend: Backend, store: LeaderboardStore, now: Now) -> BoardClients:
    """Who's at the top of the leaderboard, and who's hidden, for hiding someone by hand."""
    try:
        return _board_clients(backend, store, now)
    except SquareError as error:
        logger.exception("listing the leaderboard's clients failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error


@router.put("/leaderboard/hidden", dependencies=[Admin])
def hide_client(
    body: HideChoice, backend: Backend, store: LeaderboardStore, now: Now
) -> BoardClients:
    """Hide a client from the leaderboard, or show them again, the same as they can
    themselves (on every profile with their number, at once). They can change it back."""
    try:
        phone = normalize_phone(body.phone)
    except ValueError as error:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "That isn't a phone number."
        ) from error
    try:
        for profile in backend.find_customers_by_phone(phone):
            backend.set_hidden_from_leaderboard(profile.id, body.hidden)
        note_hidden(store, phone, body.hidden)
        return _board_clients(backend, store, now)
    except SquareError as error:
        logger.exception("hiding a client from the leaderboard failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error


class AddedClient(BaseModel):
    phone: str
    name: str | None  # as the board shows it; None if they no longer have a booked visit
    booked: int  # visits Square has
    added: int  # cuts added by hand
    note: str


class AddedCuts(BaseModel):
    clients: list[AddedClient]  # most added first


class AddCuts(BaseModel):
    phone: str = Field(min_length=7, max_length=20)
    cuts: int = Field(ge=0, le=MAX_ADDED)  # replaces what was added before; 0 takes them off
    note: str = Field(default="", max_length=NOTE_LENGTH)
    # Only for someone who has never booked through the app: their name (they get a Square
    # profile with it) and, if known, the year they started coming.
    name: str | None = Field(default=None, max_length=60)
    since_year: int | None = Field(default=None, ge=2000, le=2100)


def _added_cuts(backend, store, now) -> AddedCuts:
    stats = client_stats(backend, store, now)
    rows = []
    for phone, entry in added_by_hand(store).items():
        client = stats.get(phone)
        rows.append(
            AddedClient(
                phone=phone,
                name=client.name if client else None,
                booked=client.visits - client.added if client else 0,
                added=entry["cuts"],
                note=entry["note"],
            )
        )
    rows.sort(key=lambda r: (-r.added, r.name or "", r.phone))
    return AddedCuts(clients=rows)


@router.get("/leaderboard/added", dependencies=[Admin])
def added_cuts(backend: Backend, store: LeaderboardStore, now: Now) -> AddedCuts:
    """Cuts added by hand for clients, for cuts booked outside the app."""
    try:
        return _added_cuts(backend, store, now)
    except SquareError as error:
        logger.exception("listing the added cuts failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error


@router.put("/leaderboard/added", dependencies=[Admin])
def add_cuts(body: AddCuts, backend: Backend, store: LeaderboardStore, now: Now) -> AddedCuts:
    """Add cuts by hand for a client, by the number they book with (replacing what was added
    before; 0 takes them off). They count on the boards and in the shop's numbers, spread
    over the months since the client's first booked visit (leaderboard.py)."""
    try:
        phone = normalize_phone(body.phone)
    except ValueError as error:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "That isn't a phone number."
        ) from error
    try:
        known = phone in client_stats(backend, store, now)
        already = phone in added_by_hand(store)  # added before as someone new
        name = (body.name or "").strip()
        if body.cuts and not known and not already and not name:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND,
                "They haven't booked through the app. Add their name to add them as a new client.",
            )
        shown, since = None, None
        if body.cuts and not known and name:
            if body.since_year and body.since_year > now().year:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT, "The year they started can't be ahead."
                )
            # Square keeps the client: their profile, or a new one with this name.
            profile = backend.find_customer_by_phone(phone)
            if profile is None:
                first, _, rest = name.partition(" ")
                profile = backend.create_customer(phone, first, rest.strip() or None)
            given, _, family = name.partition(" ")
            typed = (
                f"{capitalized(given)} {family.strip()[0].upper()}."
                if family.strip()
                else capitalized(given)
            )
            shown = display_name(profile) if (profile.given_name or "").strip() else typed
            since = date(body.since_year, 1, 1) if body.since_year else None
        set_added(store, phone, body.cuts, body.note, now(), name=shown, since=since)
        return _added_cuts(backend, store, now)
    except SquareError as error:
        logger.exception("adding cuts failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, SQUARE_DOWN) from error


class AdminChat(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    # The conversation before this message, oldest first (chat is stateless; chat_session).
    history: list[ChatTurn] = Field(default_factory=list, max_length=60)

    @field_validator("message")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("message is blank")
        return value


class AdminReply(BaseModel):
    reply: str
    # The schedule, open times or a booking, shown under the reply (agents/cards.py).
    cards: list[Card] = Field(default_factory=list)


@router.post("/chat", dependencies=[Admin])
async def chat(body: AdminChat, request: Request) -> AdminReply:
    # Counted, but never paused: the owner is signed in, and may need it most then.
    record_model_call("owner_chat")
    try:
        reply, context = await run_chat(
            request.app.state.get_owner_desk(), body.message, body.history, None
        )
    except Exception as error:
        logger.exception("owner chat failed")
        raise HTTPException(502, "The assistant couldn't respond. Try again.") from error
    return AdminReply(reply=reply, cards=latest_per_type(context.cards))


class StylePhotos(BaseModel):
    """A cut in the shop's catalog (style_catalog.py), with the shop's photos of it."""

    id: str
    name: str
    photos: list[Photo]
    on: bool  # the consult picks it
    custom: bool  # added by the owner
    like: str | None  # a custom cut's built-in starting point
    edited: bool  # a built-in cut the owner changed
    ask_for: str
    barber_notes: str
    effects: dict[str, float]  # on each face dimension, -2 to 2 (style_catalog.DIMENSIONS)


class DeletedStyle(BaseModel):
    id: str
    name: str


class AdminStyles(BaseModel):
    styles: list[StylePhotos]  # the built-in cuts in catalog order, then the owner's
    deleted: list[DeletedStyle]  # built-in cuts the owner deleted, to bring back


class NewVideo(BaseModel):
    content_type: Literal["video/mp4", "video/quicktime"]


class VideoUpload(BaseModel):
    video_id: str
    upload_url: str  # PUT the file here within 15 minutes...
    headers: dict[str, str]  # ...with exactly these headers (the link is signed with them)


class FinishedVideo(NewVideo):
    video_id: str = Field(min_length=8, max_length=40)
    # A still from the video, as a base64 JPEG, shown before it plays.
    poster: str | None = Field(default=None, max_length=MAX_BYTES * 4 // 3 + 4)
    consent: Literal[True]


class InstagramStatus(BaseModel):
    ready: bool  # the Meta app is set up (docs/INSTAGRAM.md), so connecting can work
    connected: bool
    username: str | None  # the connected Instagram account


class InstagramCheck(BaseModel):
    connected: bool
    working: bool  # Instagram still accepts the saved connection
    problem: str | None  # what Instagram said, when it doesn't


class InstagramConnect(BaseModel):
    url: str  # send the owner here to sign in with Meta


class InstagramPosts(BaseModel):
    connected: bool  # False until the owner connects the shop's Instagram
    posts: list[Post]
    next: str | None  # pass as `after` for the next page


class FromInstagram(BaseModel):
    post_id: str = Field(min_length=1, max_length=30)


class NewStylePhoto(BaseModel):
    # A JPEG, base64-encoded; the admin page shrinks photos to well under the limit.
    photo: str = Field(min_length=1, max_length=MAX_BYTES * 4 // 3 + 4)
    # Only photos the client agreed can be shown.
    consent: Literal[True]


class StyleEdit(BaseModel):
    on: bool = True
    name: str = Field(min_length=1, max_length=NAME_LENGTH)
    ask_for: str = Field(default="", max_length=ASK_FOR_LENGTH)
    barber_notes: str = Field(default="", max_length=NOTES_LENGTH)
    effects: dict[str, float] = Field(default_factory=dict)


class NewStyle(StyleEdit):
    like: str  # the built-in cut it starts from


def _styles(store: PhotoStore) -> AdminStyles:
    photos = photos_by_cut(store)
    return AdminStyles(
        styles=[
            StylePhotos(
                id=c.cut.id,
                name=c.cut.name,
                photos=photos.get(c.cut.id, []),
                on=c.on,
                custom=c.custom,
                like=c.like,
                edited=c.edited,
                ask_for=c.cut.ask_for,
                barber_notes=c.cut.barber_notes,
                effects={d: float(v) for d, v in c.cut.effects.items() if v},
            )
            for c in catalog(store)
        ],
        deleted=[DeletedStyle(id=c.id, name=c.name) for c in deleted_cuts(store)],
    )


def _style(store: PhotoStore, cut_id: str) -> StylePhotos:
    found = next((s for s in _styles(store).styles if s.id == cut_id), None)
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That style isn't in the catalog.")
    return found


@router.get("/styles", dependencies=[Admin])
def style_photos(request: Request) -> AdminStyles:
    """Every style in the shop's catalog, on or off, with the shop's photos of it."""
    return _styles(request.app.state.get_photo_store())


@router.post("/styles", dependencies=[Admin], status_code=status.HTTP_201_CREATED)
def add_style(body: NewStyle, request: Request) -> StylePhotos:
    """Add a style of the shop's own, starting from a built-in one. The consult can pick it
    straight away, scored like every other cut."""
    store = request.app.state.get_photo_store()
    try:
        cut_id = add_cut(
            store,
            like=body.like,
            name=body.name,
            ask_for=body.ask_for,
            barber_notes=body.barber_notes,
            effects=body.effects,
        )
        if not body.on:
            update_cut(store, cut_id, **body.model_dump(exclude={"like"}))
    except CatalogError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    return _style(store, cut_id)


@router.put("/styles/{cut_id}", dependencies=[Admin])
def edit_style(cut_id: str, body: StyleEdit, request: Request) -> StylePhotos:
    """Turn a style on or off, rename it, or change what it says or how it's scored."""
    store = request.app.state.get_photo_store()
    try:
        update_cut(store, cut_id, **body.model_dump())
    except CatalogError as error:
        missing = cut_id not in cut_ids(store)
        code = status.HTTP_404_NOT_FOUND if missing else status.HTTP_422_UNPROCESSABLE_CONTENT
        raise HTTPException(code, str(error)) from error
    return _style(store, cut_id)


@router.delete("/styles/{cut_id}", dependencies=[Admin])
def remove_style(cut_id: str, request: Request) -> AdminStyles:
    """Delete a style and its photos. One of the shop's own is gone; a built-in one can be
    brought back (POST /styles/{cut_id}/reset), without its photos."""
    store = request.app.state.get_photo_store()
    if cut_id not in cut_ids(store):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That style isn't in the catalog.")
    try:
        delete_cut(store, cut_id)
    except CatalogError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    remove_all(store, cut_id)
    return _styles(store)


@router.post("/styles/{cut_id}/reset", dependencies=[Admin])
def reset_style(cut_id: str, request: Request) -> AdminStyles:
    """Put a built-in style back as it was: its own words and numbers, on or off as it
    started. Brings back one that was deleted."""
    store = request.app.state.get_photo_store()
    try:
        reset_cut(store, cut_id)
    except CatalogError as error:
        code = (
            status.HTTP_404_NOT_FOUND
            if cut_id not in BUILT_IN
            else status.HTTP_422_UNPROCESSABLE_CONTENT
        )
        raise HTTPException(code, str(error)) from error
    return _styles(store)


@router.post("/styles/{cut_id}/photos", dependencies=[Admin], status_code=status.HTTP_201_CREATED)
def add_style_photo(cut_id: str, body: NewStylePhoto, request: Request, now: Now) -> StylePhotos:
    """Add a photo of a cut. It shows on the consult's picks of that cut at once."""
    try:
        jpeg = base64.b64decode(body.photo, validate=True)
    except binascii.Error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "That isn't a photo.") from None
    store = request.app.state.get_photo_store()
    try:
        add_photo(store, cut_id, jpeg, now())
    except PhotoError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    return _style(store, cut_id)


@router.post("/styles/{cut_id}/videos", dependencies=[Admin])
def start_style_video(cut_id: str, body: NewVideo, request: Request) -> VideoUpload:
    """A link for the browser to send a video straight to storage (too big for the API);
    then POST /styles/{cut_id}/videos/done."""
    try:
        video_id, url = start_video(request.app.state.get_photo_store(), cut_id, body.content_type)
    except PhotoError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    headers = {"content-type": body.content_type, "cache-control": CACHE_FOREVER}
    return VideoUpload(video_id=video_id, upload_url=url, headers=headers)


@router.post(
    "/styles/{cut_id}/videos/done", dependencies=[Admin], status_code=status.HTTP_201_CREATED
)
def finish_style_video(cut_id: str, body: FinishedVideo, request: Request, now: Now) -> StylePhotos:
    """List a video the browser has sent. It shows on the consult's picks at once."""
    poster = None
    if body.poster:
        try:
            poster = base64.b64decode(body.poster, validate=True)
        except binascii.Error:
            poster = None  # the video still shows without it
    store = request.app.state.get_photo_store()
    try:
        finish_video(store, cut_id, body.video_id, body.content_type, poster, now())
    except PhotoError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    return _style(store, cut_id)


@router.put("/style-uploads/{token}", status_code=status.HTTP_204_NO_CONTENT)
async def local_upload(token: str, request: Request) -> None:
    """Where the browser sends a video when everything is kept in memory (locally); the
    one-time token in the link stands in for a signed storage link. Deployed, videos go
    straight to the bucket and nothing reaches here."""
    store = request.app.state.get_photo_store()
    upload = store.take_upload(token) if isinstance(store, MemoryPhotoStore) else None
    if upload is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That upload link isn't valid.")
    key, content_type = upload
    store.put(key, await request.body(), content_type)


def _status(request: Request) -> InstagramStatus:
    linked = connection(request.app.state.get_instagram_tokens())
    return InstagramStatus(
        ready=request.app.state.get_meta_app().ready,
        connected=linked is not None,
        username=linked.username if linked else None,
    )


@router.get("/instagram", dependencies=[Admin])
def instagram_status(request: Request) -> InstagramStatus:
    return _status(request)


@router.get("/instagram/check", dependencies=[Admin])
def instagram_check(request: Request) -> InstagramCheck:
    """Ask Instagram whether the saved connection still works, so the owner knows when to
    connect again (a password change or removed access ends it)."""
    linked = connection(request.app.state.get_instagram_tokens())
    if linked is None:
        return InstagramCheck(connected=False, working=False, problem=None)
    problem = check_connection(linked, request.app.state.instagram_http)
    if problem:
        logger.warning("the Instagram connection doesn't work: %s", problem)
    return InstagramCheck(connected=True, working=problem is None, problem=problem)


@router.post("/instagram/connect", dependencies=[Admin])
def instagram_connect(request: Request, key: VerificationKey, now: Now) -> InstagramConnect:
    """Start connecting the shop's Instagram: the page sends the owner to this Meta URL,
    and Meta sends them back to /instagram/callback."""
    app = request.app.state.get_meta_app()
    if not app.ready:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Set up the Meta app first (docs/INSTAGRAM.md), then connect.",
        )
    return InstagramConnect(url=connect_url(app, key, now()))


@router.get("/instagram/callback")
def instagram_callback(
    request: Request,
    key: VerificationKey,
    now: Now,
    code: str = "",
    state: str = "",
    error: str = "",
    error_reason: str = "",
    error_description: str = "",
) -> RedirectResponse:
    """Where Meta sends the owner back. No admin token comes with a redirect, so the
    signed, expiring state from /instagram/connect is what shows the owner started it.
    Either way, back to the admin page's Styles, saying how it went (`instagram=`):
    connected, or why not (declined, expired, no-account, meta), and logging why."""
    app = request.app.state.get_meta_app()
    back = f"{app.site_url.rstrip('/')}/admin?instagram="

    def went(outcome: str) -> RedirectResponse:
        return RedirectResponse(f"{back}{outcome}", status.HTTP_303_SEE_OTHER)

    if error:
        logger.warning(
            "connecting Instagram: Meta returned %s (%s): %s",
            error,
            error_reason,
            error_description,
        )
        return went("declined")
    if not code or not state_is_valid(key, state, now()):
        logger.warning("connecting Instagram: no code, or the state was bad or expired")
        return went("expired")
    try:
        finish_connect(
            app,
            code,
            request.app.state.get_instagram_tokens(),
            request.app.state.instagram_http,
            now(),
        )
    except NoAccountShared:
        logger.warning("connecting Instagram: no Instagram account was shared with the app")
        return went("no-account")
    except InstagramError:
        logger.exception("connecting Instagram failed")
        return went("meta")
    logger.info("connecting Instagram: connected")
    return went("connected")


@router.delete("/instagram", dependencies=[Admin])
def instagram_disconnect(request: Request) -> InstagramStatus:
    """Forget the connection. Posts already brought onto styles stay."""
    disconnect(request.app.state.get_instagram_tokens())
    return _status(request)


@router.get("/instagram/posts", dependencies=[Admin])
def instagram_posts(request: Request, now: Now, after: str | None = None) -> InstagramPosts:
    """The shop's Instagram posts, newest first, to bring onto a style."""
    linked = connection(request.app.state.get_instagram_tokens())
    if linked is None:
        return InstagramPosts(connected=False, posts=[], next=None)
    try:
        posts, cursor = list_posts(linked, request.app.state.instagram_http, after)
    except InstagramError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return InstagramPosts(connected=True, posts=posts, next=cursor)


@router.post(
    "/styles/{cut_id}/instagram", dependencies=[Admin], status_code=status.HTTP_201_CREATED
)
def style_from_instagram(
    cut_id: str, body: FromInstagram, request: Request, now: Now
) -> StylePhotos:
    """Copy one of the shop's Instagram posts onto a style."""
    store = request.app.state.get_photo_store()
    linked = connection(request.app.state.get_instagram_tokens())
    try:
        if linked is None:
            raise InstagramError("Connect Instagram first: Styles → From Instagram.")
        bring_over(store, cut_id, body.post_id, linked, request.app.state.instagram_http, now())
    except (InstagramError, PhotoError) as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    return _style(store, cut_id)


class PhotoOrder(BaseModel):
    # Every photo and video of the style, by id, first to last.
    ids: list[str] = Field(max_length=50)


@router.put("/styles/{cut_id}/photos/order", dependencies=[Admin])
def reorder_style_photos(cut_id: str, body: PhotoOrder, request: Request) -> StylePhotos:
    """Put a style's photos in a new order; the first is the one clients see first."""
    store = request.app.state.get_photo_store()
    if cut_id not in cut_ids(store):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That style isn't in the catalog.")
    try:
        reorder_photos(store, cut_id, body.ids)
    except PhotoError as error:
        raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from error
    return _style(store, cut_id)


@router.delete("/styles/{cut_id}/photos/{photo_id}", dependencies=[Admin])
def remove_style_photo(cut_id: str, photo_id: str, request: Request) -> StylePhotos:
    """Take a photo down, from the site and from storage."""
    store = request.app.state.get_photo_store()
    if cut_id not in cut_ids(store):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That style isn't in the catalog.")
    remove_photo(store, cut_id, photo_id)
    return _style(store, cut_id)
