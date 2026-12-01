"""Consultation API: the face profile from browser measurements.

Only ratios arrive here, never video. Recommendations come in a later step.
"""

from fastapi import APIRouter

from agent_service.consult.face_profile import FaceMeasurements, FaceProfile, profile

router = APIRouter(prefix="/consult")


@router.post("/profile")
def face_profile(measurements: FaceMeasurements) -> FaceProfile:
    return profile(measurements)
