"""Consultation API: the face profile and ranked cuts, from browser measurements.

Only ratios arrive here, never video.
"""

from fastapi import APIRouter
from pydantic import BaseModel

from agent_service.consult.face_profile import FaceMeasurements, FaceProfile, profile
from agent_service.consult.style_match import Hair, Preferences, Recommendation, recommend

router = APIRouter(prefix="/consult")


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
