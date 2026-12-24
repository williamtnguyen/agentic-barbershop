import base64

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.consult.catalog import BASE_CUTS
from agent_service.style_catalog import active_cuts, catalog
from agent_service.style_photos import MemoryPhotoStore

from .test_style_match import AVERAGE, FACES
from .test_style_photos import JPEG, NOW, PASSWORD

RECEDING = {"face": AVERAGE | FACES["receding"], "hair": {"texture": "straight"}}


@pytest.fixture
def store():
    return MemoryPhotoStore()


@pytest.fixture
def owner(store):
    client = TestClient(create_app(admin_password=PASSWORD, photo_store=store, clock=lambda: NOW))
    token = client.post("/admin/session", json={"password": PASSWORD}).json()["token"]
    client.headers["Authorization"] = f"Bearer {token}"
    return client


def style(client, cut_id):
    return next(s for s in client.get("/admin/styles").json()["styles"] if s["id"] == cut_id)


def edit(client, cut_id, **changes):
    current = style(client, cut_id)
    body = {k: current[k] for k in ("on", "name", "ask_for", "barber_notes", "effects")} | changes
    return client.put(f"/admin/styles/{cut_id}", json=body)


def picks(client, body=RECEDING):
    return client.post("/consult/styles", json=body).json()


def test_every_built_in_cut_is_listed_unedited_with_the_shops_short_list_on(owner):
    styles = owner.get("/admin/styles").json()["styles"]
    assert [s["id"] for s in styles] == [c.id for c in BASE_CUTS]
    on = [s["name"] for s in styles if s["on"]]
    assert len(on) == 14 and {"Warrior cut", "Natural curls", "360 waves", "Quiff"} <= set(on)
    assert "French crop" not in on  # there to turn on, or to start a style from
    crop = styles[[c.id for c in BASE_CUTS].index("french_crop")]
    assert crop | {"photos": None} == {
        "id": "french_crop",
        "name": "French crop",
        "photos": None,
        "on": False,
        "custom": False,
        "like": None,
        "edited": False,
        "ask_for": BASE_CUTS[3].ask_for,
        "barber_notes": BASE_CUTS[3].barber_notes,
        "effects": {"forehead_cover": 1.5, "softness": -0.5},
    }


def test_a_style_turned_off_is_never_picked_and_an_edit_shows_on_the_picks(owner):
    first = picks(owner)[0]["cut_id"]
    assert edit(owner, first, on=False).json()["on"] is False
    assert first not in [p["cut_id"] for p in picks(owner)]

    second = picks(owner)[0]["cut_id"]
    renamed = edit(owner, second, name="House crop", ask_for="Ask for the house crop.").json()
    assert (renamed["name"], renamed["edited"]) == ("House crop", True)
    top = picks(owner)[0]
    assert (top["cut_id"], top["cut"], top["ask_for"].startswith("Ask for the house crop.")) == (
        second,
        "House crop",
        True,
    )

    # Put back as it was: on, and the built-in words.
    assert owner.post(f"/admin/styles/{first}/reset").status_code == 200
    assert owner.post(f"/admin/styles/{second}/reset").status_code == 200
    assert picks(owner)[0]["cut_id"] == first
    assert style(owner, second)["name"] != "House crop" and not style(owner, second)["edited"]


def test_a_style_that_starts_off_can_be_turned_on_and_put_back(owner):
    coily = {"face": AVERAGE, "hair": {"texture": "coily"}}
    assert "afro" not in [p["cut_id"] for p in picks(owner, coily)]
    turned_on = edit(owner, "afro", on=True).json()
    assert (turned_on["on"], turned_on["edited"]) == (True, False)
    assert "afro" in [p["cut_id"] for p in picks(owner, coily)]
    owner.post("/admin/styles/afro/reset")
    assert style(owner, "afro")["on"] is False


def test_a_deleted_built_in_style_is_gone_until_brought_back_without_its_photos(owner):
    first = picks(owner)[0]["cut_id"]
    owner.post(
        f"/admin/styles/{first}/photos",
        json={"photo": base64.b64encode(JPEG).decode(), "consent": True},
    )
    edit(owner, first, name="House cut")

    listing = owner.delete(f"/admin/styles/{first}").json()
    assert first not in [s["id"] for s in listing["styles"]]
    assert listing["deleted"] == [
        {"id": first, "name": next(c.name for c in BASE_CUTS if c.id == first)}
    ]
    assert first not in [p["cut_id"] for p in picks(owner)]
    assert edit_raw(owner, first).status_code == 404  # can't be edited while deleted
    photo = {"photo": base64.b64encode(JPEG).decode(), "consent": True}
    assert (
        owner.post(f"/admin/styles/{first}/photos", json=photo).status_code == 422
    )  # not in the catalog
    assert owner.delete(f"/admin/styles/{first}").status_code == 404

    back = owner.post(f"/admin/styles/{first}/reset").json()
    assert back["deleted"] == []
    restored = style(owner, first)
    assert (restored["on"], restored["edited"], restored["photos"]) == (True, False, [])
    assert picks(owner)[0]["cut_id"] == first


def test_only_built_in_styles_can_be_put_back(owner):
    added = owner.post(
        "/admin/styles",
        json={
            "like": "quiff",
            "name": "Low quiff",
            "ask_for": "",
            "barber_notes": "",
            "effects": {},
        },
    ).json()
    assert owner.post(f"/admin/styles/{added['id']}/reset").status_code == 404
    assert owner.delete(f"/admin/styles/{added['id']}").json()["deleted"] == []
    assert added["id"] not in [s["id"] for s in owner.get("/admin/styles").json()["styles"]]


def edit_raw(client, cut_id):
    body = {"on": True, "name": "X", "ask_for": "", "barber_notes": "", "effects": {}}
    return client.put(f"/admin/styles/{cut_id}", json=body)


def test_editing_a_field_back_by_hand_is_the_same_as_unedited(owner):
    original = style(owner, "quiff")
    edit(owner, "quiff", name="Big quiff")
    assert edit(owner, "quiff", name=original["name"]).json()["edited"] is False


def test_an_added_style_is_matched_to_faces_like_any_other(owner, store):
    # A crop that covers the forehead even more than the textured crop: for a receding
    # hairline it should beat it, with no change to the code.
    crop = style(owner, "textured_crop")
    added = owner.post(
        "/admin/styles",
        json={
            "like": "textured_crop",
            "name": "Heavy fringe crop",
            "ask_for": "A heavy, blunt fringe.",
            "barber_notes": crop["barber_notes"],
            "effects": crop["effects"] | {"forehead_cover": 2},
        },
    )
    assert added.status_code == 201
    new = added.json()
    assert (new["id"], new["custom"], new["like"], new["on"]) == (
        "custom_heavy_fringe_crop",
        True,
        "textured_crop",
        True,
    )
    ranked = [p["cut_id"] for p in picks(owner)]
    assert ranked.index("custom_heavy_fringe_crop") < ranked.index("textured_crop")
    # It takes the rest from the cut it started from: no curly-only surprises, same sides.
    assert next(p for p in picks(owner) if p["cut_id"] == new["id"])["cut"] == "Heavy fringe crop"

    # Photos work for it, and go with it when it's deleted.
    photo = {"photo": base64.b64encode(JPEG).decode(), "consent": True}
    assert owner.post(f"/admin/styles/{new['id']}/photos", json=photo).status_code == 201
    assert len(store.files) == 1
    after = owner.delete(f"/admin/styles/{new['id']}").json()["styles"]
    assert new["id"] not in [s["id"] for s in after]
    assert store.files == {} and new["id"] not in store.index
    assert "custom_heavy_fringe_crop" not in [p["cut_id"] for p in picks(owner)]


def test_names_stay_unique_enough_styles_stay_on_and_numbers_stay_in_range(owner):
    clash = owner.post("/admin/styles", json={"like": "quiff", "name": "pompadour", "effects": {}})
    assert clash.status_code == 422 and "already a style called Pompadour" in clash.json()["detail"]
    assert owner.post("/admin/styles", json={"like": "nope", "name": "X"}).status_code == 422
    assert owner.put("/admin/styles/nope", json={"name": "X"}).status_code == 404
    assert owner.delete("/admin/styles/nope").status_code == 404

    ids = [c.id for c in BASE_CUTS if c.default_on]
    for cut_id in ids[:-3]:
        assert edit(owner, cut_id, on=False).status_code == 200
    last = edit(owner, ids[-3], on=False)
    assert last.status_code == 422 and "at least 3" in last.json()["detail"]
    assert {p["cut_id"] for p in picks(owner, {"face": AVERAGE})} <= set(ids[-3:])

    wild = edit(owner, ids[-1], effects={"height": 9, "side_width": -0.3, "magic": 2})
    assert wild.json()["effects"] == {"height": 2.0, "side_width": -0.5}


def test_a_broken_catalog_file_falls_back_to_the_built_in_cuts():
    store = MemoryPhotoStore()
    store.catalog = {
        "cuts": {"quiff": {"off": True, "name": 7}, "nope": {"off": True}, "afro": "x"},
        "added": {"custom_x": {"like": "nope", "name": "X"}, "quiff": {"like": "quiff"}},
    }
    cuts = catalog(store)
    assert [c.cut.id for c in cuts] == [c.id for c in BASE_CUTS]  # nothing bad got in
    assert next(c for c in cuts if c.cut.id == "quiff").cut.name == "Quiff"
    assert "quiff" not in [c.id for c in active_cuts(store)]  # the readable part counts

    class Unreadable(MemoryPhotoStore):
        def load_catalog(self):
            raise OSError("S3 is down")

    assert active_cuts(Unreadable()) == BASE_CUTS
