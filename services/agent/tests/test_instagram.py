import base64
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.instagram import (
    DIALOG,
    GRAPH,
    Connection,
    InstagramError,
    MetaApp,
    list_posts,
)
from agent_service.style_photos import MemoryPhotoStore

from .test_style_match import AVERAGE
from .test_style_photos import JPEG, NOW, PASSWORD

CDN = "https://scontent.cdninstagram.com/v/t51"
VIDEO = b"\x00\x00\x00\x18ftypmp42" + b"video" * 50


class FakeInstagram:
    """Answers like graph.instagram.com, for the shop's three posts."""

    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self.files = {f"{CDN}/photo.jpg": JPEG, f"{CDN}/cover.jpg": JPEG, f"{CDN}/reel.mp4": VIDEO}
        self.items = {
            "1001": {
                "id": "1001",
                "media_type": "IMAGE",
                "media_url": f"{CDN}/photo.jpg",
                "permalink": "https://www.instagram.com/p/AAA/",
                "timestamp": "2026-12-01T20:00:00+0000",
            },
            "1002": {
                "id": "1002",
                "media_type": "VIDEO",
                "media_url": f"{CDN}/reel.mp4",
                "thumbnail_url": f"{CDN}/cover.jpg",
                "permalink": "https://www.instagram.com/reel/BBB/",
                "timestamp": "2026-11-20T20:00:00+0000",
            },
            # A reel with licensed music: Instagram leaves the file out.
            "1003": {
                "id": "1003",
                "media_type": "VIDEO",
                "thumbnail_url": f"{CDN}/cover.jpg",
                "permalink": "https://www.instagram.com/reel/CCC/",
            },
        }

    revoked = False

    def get_json(self, url, params):
        self.calls.append((url, params))
        if url == f"{GRAPH}/oauth/access_token":
            if params["code"] != "GOODCODE" or params["client_secret"] != "SECRET":
                raise InstagramError("Invalid verification code format.")
            return {"access_token": "SUAT", "token_type": "bearer"}
        if url == f"{GRAPH}/me/assigned_instagram_accounts":
            return {"data": [{"id": "17841400000000000", "username": "the.shop"}]}
        if url == f"{GRAPH}/17841400000000000/media":
            carousel = {
                "id": "2000",
                "media_type": "CAROUSEL_ALBUM",
                "permalink": "https://www.instagram.com/p/DDD/",
                "timestamp": "2026-10-01T20:00:00+0000",
                # Photos in an album carry no permalink of their own.
                "children": {
                    "data": [{"id": "2001", "media_type": "IMAGE", "media_url": f"{CDN}/photo.jpg"}]
                },
            }
            page = [self.items["1001"], self.items["1002"], self.items["1003"], carousel]
            if params.get("after"):
                return {"data": []}
            return {"data": page, "paging": {"cursors": {"after": "C2"}, "next": "https://..."}}
        post_id = url.removeprefix(f"{GRAPH}/")
        if post_id == "17841400000000000":
            if self.revoked:
                raise InstagramError(
                    "Error validating access token: The user has not authorized application."
                )
            return {"id": post_id, "username": "the.shop"}
        if post_id in self.items:
            return self.items[post_id]
        raise InstagramError("Unsupported get request.")

    def download(self, url, max_bytes):
        data = self.files[url]
        if len(data) > max_bytes:
            raise InstagramError("That post is too big to bring over.")
        return data, "video/mp4" if url.endswith(".mp4") else "image/jpeg"


@pytest.fixture
def ig():
    return FakeInstagram()


@pytest.fixture
def store():
    return MemoryPhotoStore()


META = MetaApp("APPID", "SECRET", "CONFIG", "https://shop.example")


def owner_client(store, ig, meta=META, connected=True):
    client = TestClient(
        create_app(
            admin_password=PASSWORD,
            photo_store=store,
            clock=lambda: NOW,
            meta_app=meta,
            instagram_http=ig,
            verification_key_bytes=b"k" * 32,
        )
    )
    signed = client.post("/admin/session", json={"password": PASSWORD}).json()["token"]
    client.headers["Authorization"] = f"Bearer {signed}"
    if connected:
        connect(client)
    return client


def connect(client, code="GOODCODE"):
    url = client.post("/admin/instagram/connect").json()["url"]
    state = parse_qs(urlparse(url).query)["state"][0]
    return client.get(
        "/admin/instagram/callback", params={"code": code, "state": state}, follow_redirects=False
    )


def test_the_owner_connects_once_from_the_admin_page(store, ig):
    owner = owner_client(store, ig, connected=False)
    assert owner.get("/admin/instagram").json() == {
        "ready": True,
        "connected": False,
        "username": None,
    }
    assert owner.get("/admin/instagram/posts").json()["connected"] is False

    url = owner.post("/admin/instagram/connect").json()["url"]
    sent = urlparse(url)
    assert f"{sent.scheme}://{sent.netloc}{sent.path}" == DIALOG
    query = {k: v[0] for k, v in parse_qs(sent.query).items()}
    assert query | {"state": None} == {
        "client_id": "APPID",
        "config_id": "CONFIG",
        "redirect_uri": "https://shop.example/api/admin/instagram/callback",
        "response_type": "code",
        "state": None,
    }
    assert "SECRET" not in url  # the app secret never leaves the server

    back = connect(owner)
    assert back.status_code == 303
    assert back.headers["location"] == "https://shop.example/admin?instagram=connected"
    exchange = next(p for u, p in ig.calls if u.endswith("/oauth/access_token"))
    assert exchange["redirect_uri"] == "https://shop.example/api/admin/instagram/callback"
    assert owner.get("/admin/instagram").json() == {
        "ready": True,
        "connected": True,
        "username": "the.shop",
    }
    assert "SUAT" not in owner.get("/admin/instagram").text  # the token stays on the server

    assert owner.delete("/admin/instagram").json()["connected"] is False
    assert owner.get("/admin/instagram/posts").json()["connected"] is False


def test_the_admin_page_checks_the_connection_still_works(store, ig):
    owner = owner_client(store, ig, connected=False)
    assert owner.get("/admin/instagram/check").json() == {
        "connected": False,
        "working": False,
        "problem": None,
    }
    connect(owner)
    assert owner.get("/admin/instagram/check").json() == {
        "connected": True,
        "working": True,
        "problem": None,
    }
    asked = ig.calls[-1]
    assert asked[0].endswith("/17841400000000000") and asked[1]["access_token"] == "SUAT"

    ig.revoked = True  # say, the owner removed the app's access in Meta
    check = owner.get("/admin/instagram/check").json()
    assert (check["connected"], check["working"]) == (True, False)
    assert "not authorized" in check["problem"]
    assert "SUAT" not in owner.get("/admin/instagram/check").text


def test_only_a_sign_in_the_owner_started_can_connect(store, ig):
    owner = owner_client(store, ig, connected=False)
    forged = owner.get(
        "/admin/instagram/callback",
        params={"code": "GOODCODE", "state": "9999999999.abc.def"},
        follow_redirects=False,
    )
    assert forged.headers["location"].endswith("?instagram=expired")
    denied = owner.get(
        "/admin/instagram/callback", params={"error": "access_denied"}, follow_redirects=False
    )
    assert denied.headers["location"].endswith("?instagram=declined")
    assert connect(owner, code="BADCODE").headers["location"].endswith("?instagram=meta")
    assert owner.get("/admin/instagram").json()["connected"] is False
    # Starting a connection needs the owner's sign-in.
    assert TestClient(owner.app).post("/admin/instagram/connect").status_code == 401


def test_without_the_meta_app_set_up_instagram_isnt_offered(store, ig):
    owner = owner_client(store, ig, meta=MetaApp("", "", "", ""), connected=False)
    assert owner.get("/admin/instagram").json()["ready"] is False
    assert owner.post("/admin/instagram/connect").status_code == 422
    added = owner.post("/admin/styles/quiff/instagram", json={"post_id": "1001"})
    assert added.status_code == 422 and "Connect Instagram first" in added.json()["detail"]


def test_the_owner_sees_the_shops_posts_with_carousels_taken_apart(store, ig):
    body = owner_client(store, ig).get("/admin/instagram/posts").json()
    assert body["connected"] is True and body["next"] == "C2"
    posts = {p["id"]: p for p in body["posts"]}
    assert list(posts) == ["1001", "1002", "1003", "2001"]
    assert posts["1001"] | {"thumb": None} == {
        "id": "1001",
        "kind": "photo",
        "thumb": None,
        "permalink": "https://www.instagram.com/p/AAA/",
        "taken_at": "2026-12-01T20:00:00+0000",
        "can_add": True,
    }
    assert (posts["1002"]["kind"], posts["1002"]["thumb"]) == ("video", f"{CDN}/cover.jpg")
    assert posts["1003"]["can_add"] is False  # licensed music: no file
    assert posts["2001"]["permalink"] == "https://www.instagram.com/p/DDD/"  # the album's
    assert ig.calls[-1][1]["access_token"] == "SUAT"
    assert owner_client(store, ig).get("/admin/instagram/posts?after=C2").json()["posts"] == []


def test_a_post_is_copied_onto_a_style_and_shows_on_the_consult(store, ig):
    owner = owner_client(store, ig)
    photo = owner.post("/admin/styles/quiff/instagram", json={"post_id": "1001"})
    assert photo.status_code == 201
    reel = owner.post("/admin/styles/quiff/instagram", json={"post_id": "1002"}).json()
    first, second = reel["photos"]
    assert (first["kind"], first["source"], first["permalink"]) == (
        "photo",
        "instagram",
        "https://www.instagram.com/p/AAA/",
    )
    assert second["kind"] == "video" and second["url"].endswith(".mp4") and second["poster"]
    # Copied in: the site serves its own files, never Instagram's.
    assert owner.get(second["url"].removeprefix("/api")).content == VIDEO
    assert owner.get(second["url"].removeprefix("/api")).headers["content-type"] == "video/mp4"
    assert owner.get(second["poster"].removeprefix("/api")).content == JPEG

    picks = owner.post(
        "/consult/styles",
        json={"face": AVERAGE, "hair": {"texture": "straight"}, "preferences": {"look": "bold"}},
    ).json()
    quiff = next(p for p in picks if p["cut_id"] == "quiff")
    assert [m["kind"] for m in quiff["media"]] == ["photo", "video"]
    assert quiff["photos"] == [first["url"], second["poster"]]  # stills for older pages

    gone = owner.delete(f"/admin/styles/quiff/photos/{second['id']}").json()["photos"]
    assert [p["id"] for p in gone] == [first["id"]]
    assert len(store.files) == 1  # the video and its poster both went


def test_posts_that_cant_be_brought_over_say_why(store, ig):
    owner = owner_client(store, ig)
    music = owner.post("/admin/styles/quiff/instagram", json={"post_id": "1003"})
    assert music.status_code == 422 and "doesn't share" in music.json()["detail"]
    assert owner.post("/admin/styles/quiff/instagram", json={"post_id": "../x"}).status_code == 422
    ig.items["1004"] = {"id": "1004", "media_type": "IMAGE", "media_url": "https://evil.test/x.jpg"}
    elsewhere = owner.post("/admin/styles/quiff/instagram", json={"post_id": "1004"})
    assert elsewhere.status_code == 422 and "isn't from Instagram" in elsewhere.json()["detail"]
    assert store.files == {}


def test_list_posts_skips_anything_it_cant_show(ig):
    ig.items["1001"] = {"id": "1001", "media_type": "IMAGE"}  # no file, no thumb
    posts, _ = list_posts(Connection("T", "17841400000000000", "the.shop"), ig)
    assert "1001" not in [p.id for p in posts]


def test_a_video_from_the_phone_goes_straight_to_storage_then_is_listed(store, ig):
    owner = owner_client(store, ig)
    start = owner.post("/admin/styles/quiff/videos", json={"content_type": "video/quicktime"})
    assert start.status_code == 200
    video_id, url = start.json()["video_id"], start.json()["upload_url"]
    assert start.json()["headers"] == {
        "content-type": "video/quicktime",
        "cache-control": "public, max-age=31536000, immutable",
    }
    not_yet = owner.post(
        "/admin/styles/quiff/videos/done",
        json={"video_id": video_id, "content_type": "video/quicktime", "consent": True},
    )
    assert not_yet.status_code == 422 and "didn't arrive" in not_yet.json()["detail"]

    put = TestClient(owner.app).put(
        url.removeprefix("/api"), content=VIDEO, headers={"content-type": "video/quicktime"}
    )
    assert put.status_code == 204
    assert TestClient(owner.app).put(url.removeprefix("/api"), content=b"x").status_code == 404
    done = owner.post(
        "/admin/styles/quiff/videos/done",
        json={
            "video_id": video_id,
            "content_type": "video/quicktime",
            "poster": base64.b64encode(JPEG).decode(),
            "consent": True,
        },
    )
    assert done.status_code == 201
    video = done.json()["photos"][0]
    assert video["kind"] == "video" and video["url"].endswith(f"{video_id}.mov")
    assert video["poster"].endswith(f"{video_id}.jpg") and video["source"] == "upload"

    assert (
        owner.post("/admin/styles/quiff/videos", json={"content_type": "video/webm"}).status_code
        == 422
    )
    no_ok = owner.post(
        "/admin/styles/quiff/videos/done",
        json={"video_id": video_id, "content_type": "video/quicktime"},
    )
    assert no_ok.status_code == 422  # only with the client's OK


def test_upload_links_are_signed_for_the_video_and_its_headers():
    from unittest.mock import MagicMock

    from agent_service.style_photos import S3PhotoStore

    s3 = MagicMock()
    s3.generate_presigned_url.return_value = "https://bucket.s3.us-west-2.amazonaws.com/k?sig"
    store = S3PhotoStore("bucket", s3)
    assert store.upload_link("style-photos/quiff/abc.mp4", "video/mp4").startswith("https://")
    (method,) = s3.generate_presigned_url.call_args.args
    kwargs = s3.generate_presigned_url.call_args.kwargs
    assert method == "put_object" and kwargs["ExpiresIn"] == 900
    assert kwargs["Params"] == {
        "Bucket": "bucket",
        "Key": "style-photos/quiff/abc.mp4",
        "ContentType": "video/mp4",
        "CacheControl": "public, max-age=31536000, immutable",
    }
    s3.head_object.return_value = {"ContentLength": 12}
    assert store.size("k") == 12
    s3.head_object.side_effect = Exception("404")
    assert store.size("k") is None


def test_a_connect_link_expires_and_a_token_from_the_old_setup_is_ignored():
    from datetime import timedelta

    from agent_service.instagram import MemoryTokenStore, connect_url, connection, state_is_valid

    url = connect_url(META, b"k" * 32, NOW)
    state = parse_qs(urlparse(url).query)["state"][0]
    assert state_is_valid(b"k" * 32, state, NOW + timedelta(minutes=14))
    assert not state_is_valid(b"k" * 32, state, NOW + timedelta(minutes=16))
    assert not state_is_valid(b"x" * 32, state, NOW)

    old = MemoryTokenStore()
    old.save({"token": "IGTOKEN", "from": "abc", "renewed_at": NOW.isoformat()})
    assert connection(old) is None


def test_connecting_without_picking_an_instagram_account_says_so(store, ig, caplog):
    ig.get_json_before = ig.get_json

    def no_accounts(url, params):
        if url.endswith("/me/assigned_instagram_accounts"):
            return {"data": []}
        return ig.get_json_before(url, params)

    ig.get_json = no_accounts
    owner = owner_client(store, ig, connected=False)
    back = connect(owner)
    assert back.headers["location"] == "https://shop.example/admin?instagram=no-account"
    assert "no Instagram account was shared" in caplog.text
    assert owner.get("/admin/instagram").json()["connected"] is False
