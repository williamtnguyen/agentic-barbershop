import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.consult.catalog import BASE_CUTS, BEARDS, SIDE_TREATMENTS, SIDES_BY_ID
from agent_service.consult.face_profile import FaceMeasurements
from agent_service.consult.style_match import Hair, Preferences, goals_for, recommend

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
FACES = {
    "long": {"length_to_cheek_width": 1.62, "forehead_to_cheek_width": 0.8},
    "round": {"length_to_cheek_width": 1.12, "jaw_angle_deg": 148, "jaw_to_cheek_width": 0.86},
    "square": {
        "length_to_cheek_width": 1.15,
        "jaw_to_cheek_width": 0.92,
        "forehead_to_cheek_width": 0.9,
        "jaw_angle_deg": 118,
        "chin_to_jaw_width": 0.5,
    },
    "heart": {
        "forehead_to_cheek_width": 0.92,
        "jaw_to_cheek_width": 0.7,
        "chin_to_jaw_width": 0.28,
    },
    "diamond": {
        "forehead_to_cheek_width": 0.66,
        "jaw_to_cheek_width": 0.7,
        "chin_to_jaw_width": 0.28,
    },
    "pear": {"forehead_to_cheek_width": 0.66, "jaw_to_cheek_width": 0.93, "chin_to_jaw_width": 0.5},
    "receding": {"hairline": {"upper_third_of_face": 0.4, "temple_recession": 0.12}},
}
CUTS = {c.id: c for c in BASE_CUTS}


def face(name: str | None = None, **changes) -> FaceMeasurements:
    return FaceMeasurements(**(AVERAGE | FACES.get(name or "", {}) | changes))


def top(name, n=3, **kwargs):
    return [r.cut_id for r in recommend(face(name), limit=n, **kwargs)]


# --- Each face gets cuts that follow its principle -------------------------------


def test_balanced_face_gets_versatile_classics():
    assert goals_for(face()) == []  # nothing to correct (P1)
    classics = {"side_part", "textured_crop", "comb_over", "crew_cut", "quiff"}
    assert set(top(None)) <= classics


def test_long_face_avoids_height_and_tight_sides():
    recs = recommend(face("long"), limit=3)
    assert {r.cut_id for r in recs} <= {"curtains", "side_swept", "textured_fringe", "caesar"}
    assert all(r.sides_id not in {"high_fade", "mid_fade", "undercut"} for r in recs)
    assert all(CUTS[r.cut_id].effects.get("height", 0) <= 0.5 for r in recs)


def test_round_face_gets_height_and_close_sides():
    recs = recommend(face("round"), limit=3)
    assert all(CUTS[r.cut_id].effects.get("height", 0) >= 1 for r in recs)
    assert all(SIDES_BY_ID[r.sides_id].effects.get("side_width", 0) <= -0.75 for r in recs)
    assert recs[0].beard_id in {"full", "goatee"}  # length at the chin (P4)


def test_square_face_beard_follows_soften_or_emphasize():
    assert recommend(face("square"), limit=1)[0].beard_id == "rounded"
    emphasized = recommend(face("square"), prefs=Preferences(jaw="emphasize"), limit=3)
    assert all(r.beard_id not in {"full", "rounded"} for r in emphasized)


def test_heart_face_moves_weight_down_not_tight_sides():
    recs = recommend(face("heart"), limit=4)
    assert "mullet" in {r.cut_id for r in recs} or "textured_fringe" in {r.cut_id for r in recs}
    assert all(r.sides_id != "undercut" for r in recs)
    assert recs[0].beard_id == "full"


def test_diamond_face_widens_forehead_and_chin_without_chin_length():
    recs = recommend(face("diamond"), limit=3)
    # Forward texture with fullness lower down: the warrior cut, or the textured fringe it's
    # built on.
    assert recs[0].cut_id in {"warrior_cut", "textured_fringe"}
    assert all(r.sides_id in {"scissor", "even", "low_taper"} for r in recs)
    assert recs[0].beard_id == "short_boxed"


def test_pear_face_widens_the_top_and_keeps_the_jaw_slim():
    recs = recommend(face("pear"), limit=3)
    assert recs[0].cut_id == "flow"
    assert recs[0].beard_id is None


def test_receding_hairline_brings_hair_forward():
    recs = recommend(face("receding"), limit=5)
    ids = {r.cut_id for r in recs}
    assert {"french_crop", "caesar", "textured_fringe"} <= ids
    assert not ids & {"slick_back", "pompadour", "comb_over", "brush_back"}
    assert any(reason.principle == "P10" for reason in recs[0].reasons)


# --- Hair and preferences ----------------------------------------------------------


def test_statement_cuts_wait_for_a_client_who_wants_bold():
    statement = {c.id for c in BASE_CUTS if c.statement}
    for name in (None, *FACES):
        assert not set(top(name, n=3)) & statement, name
        assert not set(top(name, n=5, prefs=Preferences(look="classic"))) & statement, name
        assert len(set(top(name, n=5)) & statement) <= 1, name  # one bold option at most
    assert set(top("round", n=3, prefs=Preferences(look="bold"))) & statement
    assert set(top("heart", n=3, prefs=Preferences(look="bold"))) & statement


def test_hair_texture_rules_out_cuts_that_wont_hold():
    for texture in ("straight", "wavy", "curly", "coily"):
        recs = recommend(face("round"), Hair(texture=texture), limit=10)
        assert all(texture in CUTS[r.cut_id].textures for r in recs), texture
    # Coily hair on a round face: the high top, as the bold option after three everyday cuts.
    assert "high_top" in top("round", n=5, hair=Hair(texture="coily"))


def test_unknown_texture_leaves_out_curly_and_coily_only_cuts():
    ids = {r.cut_id for r in recommend(face("round"), limit=20)}
    assert not ids & {"high_top", "afro", "twists"}


def test_fine_hair_avoids_cuts_that_need_density():
    recs = recommend(face("round"), Hair(density="fine"), limit=3)
    assert not any(CUTS[r.cut_id].needs_density for r in recs)


def test_low_maintenance_means_four_weeks_or_more():
    recs = recommend(face("round"), prefs=Preferences(maintenance="low"), limit=3)
    assert all(r.weeks_between_cuts >= 4 for r in recs)


def test_no_beard_means_no_beard():
    assert recommend(face("round"), prefs=Preferences(beard="no"), limit=1)[0].beard is None


def test_reasons_and_what_to_ask_for():
    rec = recommend(face("long"), limit=1)[0]
    assert rec.reasons and all(re.fullmatch(r"P\d+", r.principle) for r in rec.reasons)
    assert CUTS[rec.cut_id].ask_for in rec.ask_for


# --- Stability: captures of the same face get nearly the same picks ----------------
# Near-ties can swap places, but a goal fades in smoothly, so captures of one face never
# jump to a different family of cuts.

FIXTURES = sorted((Path(__file__).parent / "consult_fixtures").glob("*.json"))


@pytest.mark.parametrize("path", FIXTURES, ids=[p.stem for p in FIXTURES])
def test_same_face_similar_picks(path):
    captures = json.loads(path.read_text())["captures"]
    tops = [{r.cut_id for r in recommend(FaceMeasurements(**c), limit=3)} for c in captures]
    for a in tops:
        for b in tops:
            assert len(a & b) >= 2, (a, b)


def test_capture_noise_changes_scores_a_little():
    base = recommend(face(), limit=1)[0]
    nudged = {
        r.cut_id: r.score
        for r in recommend(face(length_to_cheek_width=1.29, jaw_angle_deg=135), limit=30)
    }
    assert abs(nudged[base.cut_id] - base.score) < 0.1


# --- Catalog and principles stay consistent -------------------------------------------

PRINCIPLES = (Path(__file__).parents[3] / "docs" / "consult" / "PRINCIPLES.md").read_text()
DOCUMENTED = set(re.findall(r"\*\*(P\d+) ·", PRINCIPLES))


def test_every_principle_the_code_cites_is_documented():
    source = (Path(__file__).parents[1] / "src" / "agent_service" / "consult").glob("*.py")
    cited = {p for f in source for p in re.findall(r'"(P\d+)"', f.read_text())}
    assert cited and cited <= DOCUMENTED, cited - DOCUMENTED


def test_catalog_is_well_formed():
    ids = [c.id for c in BASE_CUTS] + [s.id for s in SIDE_TREATMENTS] + [b.id for b in BEARDS]
    assert len(ids) == len(set(ids))
    for cut in BASE_CUTS:
        assert cut.sides and set(cut.sides) <= SIDES_BY_ID.keys(), cut.id
        assert all(-2 <= v <= 2 for v in cut.effects.values()), cut.id
        assert 0 <= cut.versatility <= 0.3 and cut.textures, cut.id


def test_ask_for_is_plain_and_barber_notes_are_specific():
    for item in (*BASE_CUTS, *SIDE_TREATMENTS, *BEARDS):
        # Plain words for the client: no guard numbers.
        assert "#" not in item.ask_for, item.id
        # Something the barber can cut from: inches or a guard (even takes the top's).
        if item.id not in {"clean", "even"}:
            assert '"' in item.barber_notes or "#" in item.barber_notes, item.id
    for side in SIDE_TREATMENTS:
        if "fade" in side.id or "taper" in side.id or side.id == "undercut":
            assert "#" in side.barber_notes, side.id


def test_styles_endpoint():
    client = TestClient(create_app())
    response = client.post(
        "/consult/styles",
        json={"face": AVERAGE | FACES["receding"], "hair": {"texture": "straight"}},
    )
    assert response.status_code == 200
    body = response.json()
    assert len(body) == 5
    assert {"cut", "sides", "reasons", "ask_for", "barber_notes", "weeks_between_cuts"} <= body[
        0
    ].keys()


def test_each_pick_lists_its_sides_and_beards_to_build_with_the_best_marked():
    recs = recommend(face("long"), Hair(texture="straight"), Preferences(beard="maybe"))
    for rec in recs:
        options = rec.side_options
        assert [o.recommended for o in options].count(True) == 1
        best = next(o for o in options if o.recommended)
        assert best.id == rec.sides_id and best.name == rec.sides
        assert all(o.why is None for o in options if not o.recommended)
        for o in options:
            if o.kind in ("taper", "fade"):
                assert o.level in ("low", "mid", "high", "drop", "burst")
                assert o.id == f"{o.level}_{o.kind}"
            else:
                assert o.level is None and o.id == o.kind
        assert [b.recommended for b in rec.beard_options].count(True) == 1
        assert rec.beard_options[0].name == "No beard"
    # A long face: the best sides say why, in plain words.
    assert any(next(o for o in r.side_options if o.recommended).why for r in recs)

    no_beard = recommend(face("long"), Hair(texture="straight"), Preferences(beard="no"))
    assert all(r.beard_options == [] for r in no_beard)
