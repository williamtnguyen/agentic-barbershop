from pathlib import Path

import pytest

from agent_service.consult.catalog import BASE_CUTS
from agent_service.consult.face_profile import FaceMeasurements
from agent_service.consult.style_fit import (
    _EVERY_FACE,
    SHAPES,
    TYPICAL_FACES,
    asks_for,
    fit_by_shape,
    fit_for,
    fit_table_markdown,
)
from agent_service.consult.style_match import Hair, Preferences, recommend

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


# --- For one client, once they've scanned ------------------------------------------


def round_face(**hairline):
    return FaceMeasurements(**_EVERY_FACE, **TYPICAL_FACES["round"], **hairline)


def personal(cut_id, face=None, hair=None):
    return fit_for([CUTS[cut_id]], face or round_face(), hair or Hair())[0]


def test_a_clients_own_fit_follows_their_face_with_the_reason():
    quiff = personal("quiff")
    assert quiff.fit == "great" and quiff.holds and quiff.cautions == []
    assert "height lengthens it" in quiff.reasons[0]
    mod = personal("mod_cut")
    assert mod.fit == "avoid"
    assert "heavy fringe" in mod.reasons[0]  # what works against it, for a style to avoid


def test_hair_that_wont_hold_a_style_rules_it_out():
    afro = personal("afro", hair=Hair(texture="wavy"))
    assert (afro.fit, afro.holds, afro.reasons) == ("avoid", False, [])
    assert afro.cautions[0] == "won't hold in wavy hair"


def test_a_caution_takes_a_level_off():
    fine = personal("quiff", hair=Hair(density="fine"))
    assert fine.fit == "good"
    assert fine.cautions == [
        "needs thicker hair to hold its shape"
    ]  # no principle tags for clients


def test_months_to_grow_come_from_the_length_on_top_now():
    assert personal("quiff", hair=Hair(current_top_inches=2)).months_to_grow == 2
    assert personal("quiff", hair=Hair(current_top_inches=4)).months_to_grow == 0
    assert personal("quiff").months_to_grow is None


def test_the_fit_endpoint_rates_the_shops_styles_for_a_scan():
    from fastapi.testclient import TestClient

    from agent_service.app import create_app

    face = round_face().model_dump()
    got = TestClient(create_app()).post(
        "/consult/fit", json={"face": face, "hair": {"texture": "wavy"}}
    )
    assert got.status_code == 200
    fits = {f["cut_id"]: f for f in got.json()}
    assert fits["quiff"]["fit"] == "great"
    assert set(fits["quiff"]) == {
        "cut_id",
        "fit",
        "reasons",
        "cautions",
        "holds",
        "months_to_grow",
        "match",
    }


def test_what_a_face_asks_for_reads_as_chips_strongest_first():
    labels = {
        shape: [a.label for a in asks_for(FaceMeasurements(**_EVERY_FACE, **ratios))]
        for shape, ratios in TYPICAL_FACES.items()
    }
    assert labels["round"] == ["Height on top", "Close sides", "Forehead clear", "Sharp lines"]
    assert labels["oblong"][0] == "Less height"
    assert labels["oval"] == []  # nothing to correct (P1)


def test_an_angular_jaw_shown_off_asks_for_sharp_lines():
    square = FaceMeasurements(**_EVERY_FACE, **TYPICAL_FACES["square"])
    assert "Soft shapes" in [a.label for a in asks_for(square)]
    shown = [a.label for a in asks_for(square, Preferences(jaw="emphasize"))]
    assert "Soft shapes" not in shown


def test_the_match_follows_the_level():
    fits = fit_for(BASE_CUTS, round_face(), Hair())
    for f in fits:
        if f.cautions or not f.holds:
            continue  # a caution lowers the level, not the match
        assert f.fit == ("great" if f.match >= 50 else "good" if f.match >= 10 else f.fit)
    assert max(f.match for f in fits) == 100  # the best built-in cut is the yardstick
    oval = FaceMeasurements(**_EVERY_FACE, **TYPICAL_FACES["oval"])
    assert {f.match for f in fit_for(BASE_CUTS, oval, Hair())} == {100}


def test_the_picks_come_with_what_the_face_asks_for_and_how_well_each_suits_it():
    from fastapi.testclient import TestClient

    from agent_service.app import create_app

    body = {"face": round_face().model_dump(), "hair": {"texture": "wavy", "density": "thick"}}
    got = TestClient(create_app()).post("/consult/picks", json=body).json()
    assert [a["label"] for a in got["asks_for"]][:2] == ["Height on top", "Close sides"]
    top = got["picks"][0]
    assert (top["cut_id"], top["fit"], top["statement"]) == ("pompadour", "great", False)
    assert 0 < top["match"] <= 100
    assert [p["statement"] for p in got["picks"]].count(True) <= 1  # one bold option at most
    # Pages loaded before /picks still get the picks alone.
    old = TestClient(create_app()).post("/consult/styles", json=body).json()
    assert [p["cut_id"] for p in old] == [p["cut_id"] for p in got["picks"]]
