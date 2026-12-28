"""Consultation API: the face profile and ranked cuts from browser measurements, and a
hair read from one photo.

Face measurements arrive as ratios, never video. The photo goes to the model for one
request and is never stored or logged.

Each pick carries the shop's own photos of that cut, if the owner has added any
(style_photos.py); /style-photos/... serves them locally, where there's no bucket. The
gallery lists every style that's on with its photos, for anyone to browse.
"""

import base64
import binascii
import logging
from typing import Literal, get_args

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from agent_service.booking_api import Human
from agent_service.consult.catalog import SIDES_BY_ID, Texture
from agent_service.consult.face_profile import FaceMeasurements, FaceProfile, profile
from agent_service.consult.hair_read import HairRead, read_hair
from agent_service.consult.style_fit import (
    Ask,
    Fit,
    PersonalFit,
    Shape,
    asks_for,
    fit_by_shape,
    fit_for,
)
from agent_service.consult.style_match import Hair, Preferences, Recommendation, recommend
from agent_service.style_catalog import active_cuts
from agent_service.style_photos import PREFIX, MemoryPhotoStore, photos_by_cut
from agent_service.usage import READ_PAUSED, record_model_call

TEXTURES: tuple[Texture, ...] = get_args(Texture)  # straight to coily

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/consult")
photos_router = APIRouter()

MAX_PHOTO_BYTES = 1_500_000  # the web app sends ~100 KB; this leaves plenty of room


@router.post("/profile")
def face_profile(measurements: FaceMeasurements) -> FaceProfile:
    return profile(measurements)


class StylesRequest(BaseModel):
    face: FaceMeasurements
    hair: Hair = Hair()
    preferences: Preferences = Preferences()


class Media(BaseModel):
    kind: Literal["photo", "video"]
    url: str
    poster: str | None = None  # a video's still


class StylePick(Recommendation):
    # The shop's photos of this cut, oldest first (a video's still stands for the video);
    # none yet is an empty list.
    photos: list[str] = Field(default_factory=list)
    # The same, with videos as videos.
    media: list[Media] = Field(default_factory=list)
    # How well it suits this client (style_fit.fit_for): the level, and how much of what
    # the face asks for it gives, 0-100.
    fit: Fit = "good"
    match: int = 0


class Picks(BaseModel):
    # What the face asks of a haircut, strongest first; empty when it has nothing to correct.
    asks_for: list[Ask]
    picks: list[StylePick]


@router.post("/picks")
def picks(body: StylesRequest, request: Request) -> Picks:
    """The consult's styles step: ranked cuts for a face, each with how well it suits it,
    and what the face asks for that they're ranked on."""
    return Picks(asks_for=asks_for(body.face, body.preferences), picks=_picks(body, request))


@router.post("/styles")
def styles(body: StylesRequest, request: Request) -> list[StylePick]:
    """The picks alone, for pages loaded before /picks."""
    return _picks(body, request)


def _picks(body: StylesRequest, request: Request) -> list[StylePick]:
    """Ranked cuts for a face, from the catalog and principles (docs/consult/PRINCIPLES.md),
    each with the shop's photos of it."""
    store = request.app.state.get_photo_store()
    cuts = active_cuts(store)
    picks = recommend(body.face, body.hair, body.preferences, cuts=cuts)
    by_id = {c.id: c for c in cuts}
    fits = {
        f.cut_id: f
        for f in fit_for([by_id[p.cut_id] for p in picks], body.face, body.hair, body.preferences)
    }
    try:
        photos = photos_by_cut(store)
    except Exception:
        logger.exception("reading the style photos failed")  # the picks still help without
        photos = {}
    return [
        StylePick(
            **pick.model_dump(),
            photos=[
                p.url if p.kind == "photo" else p.poster
                for p in photos.get(pick.cut_id, [])
                if p.kind == "photo" or p.poster
            ],
            media=[
                Media(kind=p.kind, url=p.url, poster=p.poster) for p in photos.get(pick.cut_id, [])
            ],
            fit=fits[pick.cut_id].fit,
            match=fits[pick.cut_id].match,
        )
        for pick in picks
    ]


class GalleryStyle(BaseModel):
    cut_id: str
    cut: str
    # What to ask for, in the client's words: the style page's description.
    ask_for: str
    # Which face shapes it suits, from the consult's own rules (consult/style_fit.py).
    fit: dict[Shape, Fit] = Field(default_factory=dict)
    # The hair it holds in, what it needs, and how often it's cut, whichever sides.
    textures: list[Texture] = Field(default_factory=list)
    min_top_inches: float = 0
    needs_density: bool = False
    weeks_between_cuts: tuple[int, int] = (4, 4)
    # The shop's photos and videos of it, in the owner's order (each added with the
    # client's OK to show it).
    media: list[Media] = Field(default_factory=list)


class FitRequest(BaseModel):
    face: FaceMeasurements
    hair: Hair = Hair()


@router.post("/fit")
def fit(body: FitRequest, request: Request) -> list[PersonalFit]:
    """How well each style that's on suits this client's face and hair, for the gallery once
    they've scanned. The measurements are used for this request only."""
    return fit_for(active_cuts(request.app.state.get_photo_store()), body.face, body.hair)


SetupStep = Literal["engine", "face model", "warm-up", "hair model", "hair warm-up"]


class SetupTime(BaseModel):
    label: SetupStep
    ms: int = Field(ge=0, le=600_000)


class SetupTimes(BaseModel):
    """How long face tracking took to set up on a client's device (loadTimes.ts in the web app)."""

    steps: list[SetupTime] = Field(max_length=12)
    tracking: Literal["worker", "page"] | None = None
    face: Literal["GPU", "CPU"] | None = None
    hair: Literal["GPU", "CPU", "failed"] | None = None
    waited_ms: int | None = Field(default=None, ge=0, le=600_000)


@router.post("/setup-times", status_code=204)
async def setup_times(request: Request) -> Response:
    """Log one device's face tracking setup, to find slow starts (CloudWatch: "setup").

    Sent as a beacon in plain text (no CORS preflight), so the body is read as JSON here
    whatever its type. Only the fixed step names and numbers are logged."""
    body = await request.body()
    if len(body) > 4096:
        raise HTTPException(413, "Too large.")
    try:
        times = SetupTimes.model_validate_json(body)
    except ValueError as error:
        raise HTTPException(422, "Not setup times.") from error
    logger.info(
        "setup tracking=%s face=%s hair=%s waited=%s %s",
        times.tracking or "?",
        times.face or "?",
        times.hair or "?",
        f"{times.waited_ms}ms" if times.waited_ms is not None else "?",
        " ".join(f"{step.label.replace(' ', '_')}={step.ms}ms" for step in times.steps),
    )
    return Response(status_code=204)


@router.get("/gallery")
def gallery(request: Request, response: Response) -> list[GalleryStyle]:
    """Every style that's on, with the shop's photos and videos of it, for the public
    gallery: those with the most cuts first, then in the catalog's order."""
    store = request.app.state.get_photo_store()
    try:
        photos = photos_by_cut(store)
    except Exception:
        logger.exception("reading the style photos failed")  # the styles still show
        photos = {}
    styles = [
        GalleryStyle(
            cut_id=cut.id,
            cut=cut.name,
            ask_for=cut.ask_for,
            media=[Media(kind=p.kind, url=p.url, poster=p.poster) for p in photos.get(cut.id, [])],
            fit=fit_by_shape(cut),
            textures=[t for t in TEXTURES if t in cut.textures],
            min_top_inches=cut.min_top_inches,
            needs_density=cut.needs_density,
            weeks_between_cuts=(
                min(SIDES_BY_ID[s].weeks_between_cuts for s in cut.sides),
                max(SIDES_BY_ID[s].weeks_between_cuts for s in cut.sides),
            ),
        )
        for cut in active_cuts(store)
    ]
    styles.sort(key=lambda s: -len(s.media))  # stable: ties keep the catalog's order
    response.headers["Cache-Control"] = "public, max-age=60"
    return styles


@photos_router.get(f"/{PREFIX}/{{cut_id}}/{{name}}")
def style_photo(cut_id: str, name: str, request: Request) -> Response:
    """A style photo, when they're kept in memory (locally). Deployed, the site serves them
    straight from the bucket and requests never reach here."""
    store = request.app.state.get_photo_store()
    jpeg = (
        store.files.get(f"{PREFIX}/{cut_id}/{name}")
        if isinstance(store, MemoryPhotoStore)
        else None
    )
    if jpeg is None:
        raise HTTPException(404, "No such photo.")
    return Response(jpeg, media_type=store.types.get(f"{PREFIX}/{cut_id}/{name}", "image/jpeg"))


class ReadRequest(BaseModel):
    # A JPEG, base64-encoded. Base64 is 4/3 the size of the bytes it holds.
    photo: str = Field(min_length=1, max_length=MAX_PHOTO_BYTES * 4 // 3 + 4)


def _jpeg(encoded: str) -> bytes:
    try:
        photo = base64.b64decode(encoded, validate=True)
    except binascii.Error:
        raise HTTPException(422, "The photo isn't valid base64.") from None
    if not photo.startswith(b"\xff\xd8\xff"):
        raise HTTPException(422, "The photo must be a JPEG.")
    return photo


@router.post("/read", dependencies=[Human])
def read(body: ReadRequest, request: Request) -> HairRead:
    """What one photo shows of the client's hair, to pre-fill the consult's hair questions."""
    photo = _jpeg(body.photo)
    if request.app.state.is_ai_paused():
        raise HTTPException(503, READ_PAUSED)
    record_model_call("hair_read")
    try:
        return read_hair(request.app.state.get_consult_model(), photo)
    except Exception:
        # Never log the photo itself.
        logger.exception("hair read failed")
        raise HTTPException(
            502, "Couldn't read the photo. Answer the hair questions instead."
        ) from None
