import base64
import logging

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.consult.catalog import BASE_CUTS
from agent_service.consult.face_profile import FaceMeasurements
from agent_service.consult.hair_read import HairRead, read_hair
from agent_service.consult.style_match import Hair, months_to_grow, recommend

PHOTO = b"\xff\xd8\xff\xe0" + b"not really a picture" * 10
READ = {
    "texture": "wavy",
    "density": "medium",
    "thinning": False,
    "top_length_inches": 2.0,
    "beard": "stubble",
    "note": "Nice natural wave with good thickness; there's enough on top to work with.",
}
CUTS = {c.id: c for c in BASE_CUTS}


def test_reads_the_hair_from_the_photo(scripted_model):
    model = scripted_model([{"tool": "HairRead", "input": READ}])
    read = read_hair(model, PHOTO)
    assert read == HairRead(**READ)
    # The model saw the photo itself, as an image.
    images = [b["image"] for b in model.requests[0]["content"] if "image" in b]
    assert images == [{"format": "jpeg", "source": {"bytes": PHOTO}}]


def test_empty_fields_mean_couldnt_tell(scripted_model):
    model = scripted_model([{"tool": "HairRead", "input": {"note": "I can't see any hair."}}])
    read = read_hair(model, PHOTO)
    assert (read.texture, read.top_length_inches, read.beard) == (None, None, None)


@pytest.fixture
def client(scripted_model):
    def make(steps):
        return TestClient(create_app(consult_model=scripted_model(steps)))

    return make


def post(client, photo: bytes | str):
    encoded = photo if isinstance(photo, str) else base64.b64encode(photo).decode()
    return client.post("/consult/read", json={"photo": encoded})


def test_read_endpoint(client):
    response = post(client([{"tool": "HairRead", "input": READ}]), PHOTO)
    assert response.status_code == 200
    assert response.json() == READ


@pytest.mark.parametrize(
    ("photo", "status"),
    [
        (b"\x89PNG\r\n\x1a\n", 422),  # not a JPEG
        ("not base64!", 422),
        ("A" * 2_100_000, 422),  # too big
    ],
)
def test_read_endpoint_rejects_bad_photos(client, photo, status):
    assert post(client([]), photo).status_code == status


def test_a_failed_read_says_so_without_logging_the_photo(client, caplog):
    caplog.set_level(logging.ERROR)
    response = post(client([]), PHOTO)  # the scripted model has nothing to say: it fails
    assert response.status_code == 502
    assert "hair questions" in response.json()["detail"]
    assert base64.b64encode(PHOTO).decode() not in caplog.text


# --- Current length: what's possible today -----------------------------------------


def test_months_to_grow_from_the_current_length():
    assert months_to_grow(CUTS["french_crop"], Hair()) is None  # length unknown
    assert months_to_grow(CUTS["french_crop"], Hair(current_top_inches=2)) == 0
    assert months_to_grow(CUTS["pompadour"], Hair(current_top_inches=2)) == 4  # 2" more
    assert months_to_grow(CUTS["buzz_cut"], Hair(current_top_inches=0)) == 1


def test_cuts_months_away_rank_lower():
    round_face = FaceMeasurements(
        length_to_cheek_width=1.12,
        forehead_to_cheek_width=0.76,
        jaw_to_cheek_width=0.86,
        chin_to_jaw_width=0.375,
        temple_to_cheek_width=0.94,
        jaw_angle_deg=148,
        chin_length_to_face_length=0.19,
        lower_to_middle_third=1.0,
    )
    unknown = [r.cut_id for r in recommend(round_face, limit=3)]
    assert unknown[0] == "pompadour"
    short = recommend(round_face, Hair(current_top_inches=1), limit=3)
    assert short[0].cut_id != "pompadour"
    assert short[0].months_to_grow < 4
