import base64
import io
import re
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.consult.catalog import BASE_CUTS, SIDES_BY_ID
from agent_service.style_photos import (
    INDEX_KEY,
    MAX_PER_CUT,
    MemoryPhotoStore,
    PhotoError,
    S3PhotoStore,
    add_photo,
    photos_by_cut,
    remove_photo,
)

from .test_style_match import AVERAGE, FACES

CUTS = {c.id: c for c in BASE_CUTS}

JPEG = b"\xff\xd8\xff\xe0" + b"photo" * 20
NOW = datetime(2026, 12, 17, 20, tzinfo=UTC)
PASSWORD = "correct horse battery"


@pytest.fixture
def store():
    return MemoryPhotoStore()


@pytest.fixture
def owner(store):
    client = TestClient(create_app(admin_password=PASSWORD, photo_store=store, clock=lambda: NOW))
    token = client.post("/admin/session", json={"password": PASSWORD}).json()["token"]
    client.headers["Authorization"] = f"Bearer {token}"
    return client


def upload(client, cut_id="french_crop", photo=JPEG, consent=True):
    body = {"photo": base64.b64encode(photo).decode(), "consent": consent}
    return client.post(f"/admin/styles/{cut_id}/photos", json=body)


def test_the_owner_adds_a_photo_and_it_shows_on_the_consult_picks(owner, store):
    styles = owner.get("/admin/styles").json()["styles"]
    assert len(styles) > 20 and all(s["photos"] == [] for s in styles)  # every cut, none yet

    added = upload(owner)
    assert added.status_code == 201
    crop = added.json()
    assert (crop["id"], crop["name"], len(crop["photos"])) == ("french_crop", "French crop", 1)
    url = crop["photos"][0]["url"]
    assert url.startswith("/api/style-photos/french_crop/") and url.endswith(".jpg")
    assert owner.get(url.removeprefix("/api")).content == JPEG  # served locally

    picks = owner.post(
        "/consult/styles",
        json={"face": AVERAGE | FACES["receding"], "hair": {"texture": "straight"}},
    ).json()
    assert all("photos" in p for p in picks)
    for pick in picks:
        assert pick["photos"] == ([url] if pick["cut_id"] == "french_crop" else [])


def test_a_photo_needs_the_clients_ok_and_must_be_a_jpeg(owner):
    assert upload(owner, consent=False).status_code == 422
    refused = upload(owner, photo=b"GIF89a....")
    assert (refused.status_code, refused.json()["detail"]) == (422, "The photo must be a JPEG.")
    assert upload(owner, cut_id="mullet_of_doom").status_code == 422
    bad = owner.post(
        "/admin/styles/french_crop/photos", json={"photo": "not base64!", "consent": True}
    )
    assert bad.status_code == 422


def test_the_gallery_lists_styles_that_are_on_with_their_photos_most_first(owner):
    upload(owner, "quiff")
    upload(owner, "quiff")
    upload(owner, "textured_crop")
    upload(owner, "french_crop")  # off in the shop's catalog
    buzz = next(s for s in owner.get("/admin/styles").json()["styles"] if s["id"] == "buzz_cut")
    details = {k: buzz[k] for k in ("name", "ask_for", "barber_notes", "effects")}
    assert owner.put("/admin/styles/buzz_cut", json={**details, "on": False}).status_code == 200

    public = TestClient(owner.app)  # anyone, not signed in
    listed = public.get("/consult/gallery")
    assert listed.status_code == 200
    assert listed.headers["cache-control"] == "public, max-age=60"
    styles = listed.json()
    assert [s["cut_id"] for s in styles[:2]] == ["quiff", "textured_crop"]  # the most cuts first
    assert [len(s["media"]) for s in styles[:3]] == [2, 1, 0]
    shown = {s["cut_id"] for s in styles}
    assert "buzz_cut" not in shown and "french_crop" not in shown  # off: not shown, photos or not
    quiff = styles[0]
    assert quiff["cut"] == "Quiff" and quiff["ask_for"]
    # What a client weighs a style by: no barber notes, effects or scores.
    assert set(quiff) == {
        "cut_id", "cut", "ask_for", "media",
        "fit", "textures", "min_top_inches", "needs_density", "weeks_between_cuts",
    }  # fmt: skip
    assert quiff["media"][0]["url"].startswith("/api/style-photos/quiff/")


def test_the_gallery_says_which_faces_and_hair_each_style_suits(owner):
    styles = {s["cut_id"]: s for s in TestClient(owner.app).get("/consult/gallery").json()}
    quiff = styles["quiff"]
    # The same ratings as the consult's rules (consult/style_fit.py).
    assert quiff["fit"]["round"] == "great" and quiff["fit"]["oblong"] == "avoid"
    assert quiff["fit"]["oval"] == "great"
    assert list(quiff["fit"]) == [
        "oval",
        "round",
        "square",
        "oblong",
        "heart",
        "diamond",
        "triangle",
    ]
    assert quiff["textures"] == ["straight", "wavy"]
    assert quiff["min_top_inches"] == 3 and quiff["needs_density"] is True
    weeks = [SIDES_BY_ID[s].weeks_between_cuts for s in CUTS["quiff"].sides]
    assert quiff["weeks_between_cuts"] == [min(weeks), max(weeks)]


def test_the_owner_removes_a_photo(owner, store):
    first = upload(owner).json()["photos"][0]
    second = upload(owner).json()["photos"][1]
    left = owner.delete(f"/admin/styles/french_crop/photos/{first['id']}")
    assert [p["id"] for p in left.json()["photos"]] == [second["id"]]
    assert owner.get(first["url"].removeprefix("/api")).status_code == 404  # the file's gone too
    again = owner.delete(f"/admin/styles/french_crop/photos/{first['id']}")
    assert again.status_code == 200  # already gone is fine
    assert owner.delete("/admin/styles/nope/photos/x").status_code == 404


def test_the_owner_reorders_a_styles_photos(owner, store):
    ids = [upload(owner).json()["photos"][-1]["id"] for _ in range(3)]
    moved = owner.put("/admin/styles/french_crop/photos/order", json={"ids": ids[::-1]})
    assert moved.status_code == 200
    assert [p["id"] for p in moved.json()["photos"]] == ids[::-1]
    # The consult shows them in the new order too.
    assert [p.id for p in photos_by_cut(store)["french_crop"]] == ids[::-1]


def test_a_reorder_must_name_exactly_the_styles_photos(owner):
    ids = [upload(owner).json()["photos"][-1]["id"] for _ in range(2)]
    for wrong in ([ids[0]], [*ids, "extra"], [ids[0], ids[0]], [ids[0], "other"]):
        refused = owner.put("/admin/styles/french_crop/photos/order", json={"ids": wrong})
        assert refused.status_code == 409, wrong
    kept = owner.get("/admin/styles").json()["styles"]
    assert [p["id"] for p in next(s for s in kept if s["id"] == "french_crop")["photos"]] == ids
    assert owner.put("/admin/styles/nope/photos/order", json={"ids": []}).status_code == 404


def test_style_photos_are_the_owners_alone(store):
    client = TestClient(create_app(admin_password=PASSWORD, photo_store=store))
    assert client.get("/admin/styles").status_code == 401
    body = {"photo": base64.b64encode(JPEG).decode(), "consent": True}
    assert client.post("/admin/styles/french_crop/photos", json=body).status_code == 401
    order = client.put("/admin/styles/french_crop/photos/order", json={"ids": []})
    assert order.status_code == 401


def test_a_style_holds_a_few_photos(store):
    for _ in range(MAX_PER_CUT):
        add_photo(store, "french_crop", JPEG, NOW)
    with pytest.raises(PhotoError, match="Remove one first"):
        add_photo(store, "french_crop", JPEG, NOW)
    assert len(photos_by_cut(store)["french_crop"]) == MAX_PER_CUT


def test_every_photo_gets_a_new_address(store):
    a = add_photo(store, "french_crop", JPEG, NOW)[0]
    remove_photo(store, "french_crop", a.id)
    b = add_photo(store, "french_crop", JPEG, NOW)[0]
    assert a.id != b.id  # so a cached picture never changes behind its address


class NoSuchKey(Exception):
    pass


def s3(index=None):
    client = MagicMock()
    client.exceptions = SimpleNamespace(NoSuchKey=NoSuchKey)
    if index is None:
        client.get_object.side_effect = NoSuchKey()
    else:
        client.get_object.return_value = {"Body": io.BytesIO(index)}
    return client


def test_s3_keeps_the_pictures_public_by_path_and_the_list_private():
    client = s3()
    store = S3PhotoStore("bucket", client=client)
    assert store.load_index() == {}
    add_photo(store, "french_crop", JPEG, NOW)
    picture, index = (c.kwargs for c in client.put_object.call_args_list)  # picture first
    assert re.fullmatch(r"style-photos/french_crop/[\w-]+\.jpg", picture["Key"])
    assert (picture["ContentType"], picture["CacheControl"]) == (
        "image/jpeg",
        "public, max-age=31536000, immutable",
    )
    assert index["Key"] == INDEX_KEY and not INDEX_KEY.startswith("style-photos/")
    assert store.url(picture["Key"]) == "/" + picture["Key"]  # the site serves it by path


def test_a_missing_photo_list_doesnt_break_the_picks(store, monkeypatch):
    client = TestClient(create_app(photo_store=store))

    def broken():
        raise RuntimeError("S3 is down")

    monkeypatch.setattr(store, "load_index", broken)
    picks = client.post("/consult/styles", json={"face": AVERAGE | FACES["receding"]})
    assert picks.status_code == 200 and all(p["photos"] == [] for p in picks.json())
