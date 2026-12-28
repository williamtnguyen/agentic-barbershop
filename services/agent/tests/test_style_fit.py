from pathlib import Path

import pytest

from agent_service.consult.catalog import BASE_CUTS
from agent_service.consult.face_profile import FaceMeasurements
from agent_service.consult.style_fit import (
    _EVERY_FACE,
    SHAPES,
    TYPICAL_FACES,
    fit_by_shape,
    fit_table_markdown,
)
from agent_service.consult.style_match import recommend

CUTS = {c.id: c for c in BASE_CUTS}
DOC = Path(__file__).parents[3] / "docs" / "consult" / "STYLE_FIT.md"


def fit(cut_id: str, shape: str) -> str:
    return fit_by_shape(CUTS[cut_id])[shape]


# What a barber would say, shape by shape (docs/consult/PRINCIPLES.md). Tuning the rules
# must keep these; change one only when the barber does.
EXPECTED = {
    "round": {
        "great": ["pompadour", "quiff", "brush_back", "crew_cut"],
        "not great": ["mod_cut", "curtains", "textured_fringe", "side_swept"],
    },
    "oblong": {
        "great": ["curtains", "textured_fringe", "side_swept"],
        "avoid": ["pompadour", "quiff", "mohawk", "faux_hawk", "brush_back"],
    },
    "square": {"great": ["quiff", "crew_cut", "two_block"]},
    "heart": {
        "great": ["textured_fringe", "warrior_cut", "curtains"],
        "avoid": ["pompadour", "slick_back"],
    },
    "diamond": {
        "great": ["warrior_cut", "textured_fringe", "french_crop"],
        "avoid": ["brush_back", "pompadour", "quiff"],
    },
    "triangle": {"great": ["flow"], "avoid": ["two_block", "buzz_cut"]},
}


@pytest.mark.parametrize("shape", EXPECTED)
def test_each_shape_gets_what_a_barber_would_say(shape):
    for level, cuts in EXPECTED[shape].items():
        for cut_id in cuts:
            got = fit(cut_id, shape)
            assert got != "great" if level == "not great" else got == level, (shape, cut_id, got)


def test_an_oval_face_suits_every_style():
    assert all(fit_by_shape(cut)["oval"] == "great" for cut in BASE_CUTS)  # P1


def test_a_buzz_cut_no_longer_rides_on_its_fade():
    # The sides count at half weight, so a high fade doesn't make a flat buzz cut as good
    # for a round face as a pompadour.
    assert fit("buzz_cut", "round") != "great"
    assert fit("pompadour", "round") == "great"


def test_bold_styles_are_rated_on_fit_alone():
    # A mullet suits a heart face whatever the consult's ranking does with bold styles.
    assert fit("mullet", "heart") == "great"
    assert fit("mohawk", "round") == "great"


@pytest.mark.parametrize("shape", SHAPES)
def test_the_consults_picks_are_rated_well_for_their_face(shape):
    face = FaceMeasurements(**_EVERY_FACE, **TYPICAL_FACES[shape])
    for pick in recommend(face, limit=3):
        assert fit(pick.cut_id, shape) in {"great", "good"}, (shape, pick.cut_id)


def test_the_table_in_the_docs_is_current():
    assert DOC.read_text() == fit_table_markdown(), (
        "Regenerate: cd services/agent && uv run python -m agent_service.consult.style_fit"
        " > ../../docs/consult/STYLE_FIT.md"
    )
