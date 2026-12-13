"""Consultation API: the face profile and ranked cuts from browser measurements, and a
hair read from one photo.

Face measurements arrive as ratios, never video. The photo goes to the model for one
request and is never stored or logged.
"""

import base64
import binascii
import logging

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from agent_service.booking_api import Human
from agent_service.consult.face_profile import FaceMeasurements, FaceProfile, profile
from agent_service.consult.hair_read import HairRead, read_hair
from agent_service.consult.style_match import Hair, Preferences, Recommendation, recommend
from agent_service.usage import READ_PAUSED, record_model_call

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/consult")

MAX_PHOTO_BYTES = 1_500_000  # the web app sends ~100 KB; this leaves plenty of room


@router.post("/profile")
def face_profile(measurements: FaceMeasurements) -> FaceProfile:
    return profile(measurements)


class StylesRequest(BaseModel):
    face: FaceMeasurements
    hair: Hair = Hair()
    preferences: Preferences = Preferences()


@router.post("/styles")
def styles(body: StylesRequest) -> list[Recommendation]:
    """Ranked cuts for a face, from the catalog and principles (docs/consult/PRINCIPLES.md)."""
    return recommend(body.face, body.hair, body.preferences)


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
