import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.consult.face_profile import FaceMeasurements, profile, prototype_shape

# What the browser measures for the average synthetic face in apps/web (testFace.ts).
AVERAGE = {
    "length_to_cheek_width": 1.3,
    "forehead_to_cheek_width": 0.76,
    "jaw_to_cheek_width": 0.8,
    "chin_to_jaw_width": 0.375,
    "temple_to_cheek_width": 0.94,
    "jaw_angle_deg": 134,
    "chin_length_to_face_length": 0.19,
    "lower_to_middle_third": 1.0,
}


def face(**changes) -> FaceMeasurements:
    return FaceMeasurements(**(AVERAGE | changes))


@pytest.mark.parametrize(
    ("height_width", "temple_width", "shape"),
    [
        (1.8, 0.85, "Oblong"),
        (1.2, 0.85, "Round"),
        (1.4, 0.95, "Square"),
        (1.4, 0.75, "Heart"),
        (1.4, 0.85, "Oval"),
    ],
)
def test_prototype_classifier_is_unchanged(height_width, temple_width, shape):
    assert prototype_shape(height_width, temple_width) == shape


def test_average_face_reads_as_oval():
    result = profile(face())
    assert result.shapes[0].shape == "oval"
    assert result.regions.length == "balanced"
    assert result.regions.hairline == "not visible"
    assert abs(sum(s.confidence for s in result.shapes) - 1) < 0.01


@pytest.mark.parametrize(
    ("changes", "expected"),
    [
        ({"length_to_cheek_width": 1.62, "forehead_to_cheek_width": 0.8}, "oblong"),
        (
            {
                "length_to_cheek_width": 1.15,
                "jaw_to_cheek_width": 0.92,
                "forehead_to_cheek_width": 0.9,
                "jaw_angle_deg": 118,
                "chin_to_jaw_width": 0.5,
            },
            "square",
        ),
        (
            {"length_to_cheek_width": 1.12, "jaw_angle_deg": 148, "jaw_to_cheek_width": 0.86},
            "round",
        ),
        (
            {
                "forehead_to_cheek_width": 0.92,
                "jaw_to_cheek_width": 0.7,
                "chin_to_jaw_width": 0.28,
            },
            "heart",
        ),
        (
            {
                "forehead_to_cheek_width": 0.66,
                "jaw_to_cheek_width": 0.7,
                "chin_to_jaw_width": 0.28,
            },
            "diamond",
        ),
        (
            {"forehead_to_cheek_width": 0.66, "jaw_to_cheek_width": 0.93, "chin_to_jaw_width": 0.5},
            "triangle",
        ),
    ],
)
def test_distinct_faces_lead_with_their_shape(changes, expected):
    assert profile(face(**changes)).shapes[0].shape == expected


def test_mixed_face_keeps_both_shapes_in_play():
    # Broad, square-ish top with an angular jaw that narrows to a pointed chin.
    result = profile(
        face(
            forehead_to_cheek_width=0.92,
            jaw_to_cheek_width=0.78,
            jaw_angle_deg=122,
            chin_to_jaw_width=0.29,
        )
    )
    top_two = {s.shape for s in result.shapes[:2]}
    assert "heart" in top_two
    assert result.regions.forehead == "broad"
    assert result.regions.jaw_line == "angular"
    assert result.regions.chin == "pointed"
    assert "Between" in result.summary or "Mostly" in result.summary


@pytest.mark.parametrize(
    ("hairline", "height", "temples"),
    [
        ({"upper_third_of_face": 0.3, "temple_recession": 0.0}, "medium", "full"),
        ({"upper_third_of_face": 0.4, "temple_recession": 0.06}, "high", "slight recession"),
        ({"upper_third_of_face": 0.25, "temple_recession": 0.12}, "low", "receding"),
    ],
)
def test_hairline(hairline, height, temples):
    regions = profile(face(hairline=hairline)).regions
    assert (regions.hairline, regions.temples) == (height, temples)


def test_profile_endpoint_validates_ranges():
    client = TestClient(create_app())
    ok = client.post("/consult/profile", json=AVERAGE)
    assert ok.status_code == 200
    assert ok.json()["shapes"][0]["shape"] == "oval"
    bad = client.post("/consult/profile", json=AVERAGE | {"jaw_angle_deg": 400})
    assert bad.status_code == 422


# --- Evaluation set ----------------------------------------------------------------
# Each file in consult_fixtures is one face captured several times (different distances,
# lighting, sessions). Every capture of the same face should get the same profile. Add
# real captures with the Consult tab's "Copy measurements" button; see the README there.

FIXTURES = sorted((Path(__file__).parent / "consult_fixtures").glob("*.json"))


@pytest.mark.parametrize("path", FIXTURES, ids=[p.stem for p in FIXTURES])
def test_same_face_same_profile(path):
    fixture = json.loads(path.read_text())
    results = [profile(FaceMeasurements(**c)) for c in fixture["captures"]]
    assert len({r.shapes[0].shape for r in results}) == 1, [r.summary for r in results]
    assert len({r.regions.model_dump_json() for r in results}) == 1, [r.summary for r in results]
    if expected := fixture.get("expect_top_shape"):
        assert results[0].shapes[0].shape == expected
