"""The shop's Instagram, for the admin page: list its posts, and bring one onto a style.

This uses Meta's Instagram API with Instagram Login (graph.instagram.com), which reads a
Business or Creator account's own posts with a long-lived access token. The owner makes
the token once in Meta's App Dashboard (docs/INSTAGRAM.md) and saves it as the
INSTAGRAM_ACCESS_TOKEN setting. A token lasts 60 days; this renews it every week or so
(when the admin page uses it, and from the daily job), keeping the renewed one in the data
bucket, so it doesn't run out. Saving a new token in the setting replaces it.

A post brought onto a style is copied into the shop's own storage (style_photos.py): the
site never links to Instagram's files, which can change or go away. Instagram leaves out
the file of some posts, most often a reel with licensed music; those can't be brought over.
"""

import contextlib
import hashlib
import json
import logging
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from typing import Any, Literal, Protocol

from pydantic import BaseModel

from agent_service.style_photos import (
    MAX_BYTES,
    MAX_VIDEO_BYTES,
    Photo,
    PhotoError,
    PhotoStore,
    add_photo,
    add_video,
)

logger = logging.getLogger(__name__)

GRAPH = "https://graph.instagram.com/v26.0"
REFRESH = "https://graph.instagram.com/refresh_access_token"
TOKEN_KEY = "instagram/token.json"  # in the data bucket, outside anything the site serves
RENEW_AFTER = timedelta(days=7)  # tokens last 60 days and can be renewed once a day old
PAGE_SIZE = 24
# Where Instagram's files are served from; nothing else is fetched.
MEDIA_HOSTS = ("cdninstagram.com", "fbcdn.net")
POST_ID = re.compile(r"^\d{1,30}$")


class InstagramError(Exception):
    """Instagram said no, or couldn't be reached; the message is for the owner."""


class Http(Protocol):
    def get_json(self, url: str, params: dict[str, str]) -> dict: ...

    def download(self, url: str, max_bytes: int) -> tuple[bytes, str]:
        """The file's bytes and content type; InstagramError if it's bigger than max_bytes."""
        ...


class UrllibHttp:
    TIMEOUT = 10

    def get_json(self, url: str, params: dict[str, str]) -> dict:
        full = f"{url}?{urllib.parse.urlencode(params)}"
        try:
            with urllib.request.urlopen(full, timeout=self.TIMEOUT) as response:  # noqa: S310
                return json.loads(response.read())
        except urllib.error.HTTPError as error:
            raise InstagramError(_error_message(error.read())) from error
        except (urllib.error.URLError, TimeoutError, ValueError) as error:
            raise InstagramError("Couldn't reach Instagram. Try again.") from error

    def download(self, url: str, max_bytes: int) -> tuple[bytes, str]:
        try:
            with urllib.request.urlopen(url, timeout=self.TIMEOUT) as response:  # noqa: S310
                data = response.read(max_bytes + 1)
                content_type = response.headers.get_content_type()
        except (urllib.error.URLError, TimeoutError) as error:
            raise InstagramError("Couldn't download that post from Instagram.") from error
        if len(data) > max_bytes:
            raise InstagramError("That post is too big to bring over.")
        return data, content_type


def _error_message(body: bytes) -> str:
    try:
        error = json.loads(body).get("error", {})
    except ValueError:
        error = {}
    if error.get("code") == 190:  # an expired or revoked token
        return "The Instagram connection has expired. Save a new token (docs/INSTAGRAM.md)."
    return error.get("message") or "Instagram didn't answer. Try again."


class TokenStore(Protocol):
    def load(self) -> dict: ...

    def save(self, data: dict) -> None: ...


class MemoryTokenStore:
    def __init__(self) -> None:
        self.data: dict = {}

    def load(self) -> dict:
        return dict(self.data)

    def save(self, data: dict) -> None:
        self.data = dict(data)


class S3TokenStore:
    def __init__(self, bucket: str, client: Any = None) -> None:
        if client is None:
            import boto3

            client = boto3.client("s3")
        self._s3 = client
        self._bucket = bucket

    def load(self) -> dict:
        try:
            body = self._s3.get_object(Bucket=self._bucket, Key=TOKEN_KEY)["Body"].read()
            data = json.loads(body)
        except self._s3.exceptions.NoSuchKey:
            return {}
        return data if isinstance(data, dict) else {}

    def save(self, data: dict) -> None:
        self._s3.put_object(
            Bucket=self._bucket,
            Key=TOKEN_KEY,
            Body=json.dumps(data).encode(),
            ContentType="application/json",
        )


def _fingerprint(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()[:16]


def current_token(setting: str, store: TokenStore, http: Http, now: datetime) -> str | None:
    """The token to use: the renewed one kept in the bucket, unless a new token was saved
    in the setting since. Renews it when it's a week old. None when there's no connection."""
    saved = store.load()
    if setting and saved.get("from") != _fingerprint(setting):
        saved = {"token": setting, "from": _fingerprint(setting), "renewed_at": now.isoformat()}
        store.save(saved)
    token = saved.get("token")
    if not isinstance(token, str) or not token:
        return None
    try:
        renewed_at = datetime.fromisoformat(saved["renewed_at"])
    except (KeyError, TypeError, ValueError):
        renewed_at = now - RENEW_AFTER
    if now - renewed_at >= RENEW_AFTER:
        try:
            body = http.get_json(REFRESH, {"grant_type": "ig_refresh_token", "access_token": token})
            if isinstance(body.get("access_token"), str):
                token = body["access_token"]
                store.save(saved | {"token": token, "renewed_at": now.isoformat()})
        except InstagramError:
            # Still usable until it runs out; the next use tries again.
            logger.warning("renewing the Instagram token failed", exc_info=True)
    return token


class Post(BaseModel):
    """One of the shop's Instagram posts (or one photo or video in a carousel)."""

    id: str
    kind: Literal["photo", "video"]
    thumb: str  # a picture of it, from Instagram, for the admin page to show
    permalink: str | None
    taken_at: str | None
    # False when Instagram doesn't share the file, so it can't be brought over.
    can_add: bool


def _post(item: dict, permalink: str | None, taken_at: str | None) -> Post | None:
    kind = "video" if item.get("media_type") == "VIDEO" else "photo"
    thumb = item.get("thumbnail_url") if kind == "video" else item.get("media_url")
    if not isinstance(item.get("id"), str) or not isinstance(thumb, str):
        return None  # nothing to show
    return Post(
        id=item["id"],
        kind=kind,
        thumb=thumb,
        permalink=item.get("permalink") or permalink,
        taken_at=item.get("timestamp") or taken_at,
        can_add=isinstance(item.get("media_url"), str),
    )


def list_posts(token: str, http: Http, after: str | None = None) -> tuple[list[Post], str | None]:
    """The shop's posts, newest first, a page at a time; carousels come apart into their
    photos and videos. Returns the posts and the cursor for the next page, if any."""
    fields = (
        "id,media_type,media_url,thumbnail_url,permalink,timestamp,"
        "children{id,media_type,media_url,thumbnail_url}"
    )
    params = {"fields": fields, "limit": str(PAGE_SIZE), "access_token": token}
    if after:
        params["after"] = after
    body = http.get_json(f"{GRAPH}/me/media", params)
    posts: list[Post] = []
    for item in body.get("data") or []:
        if not isinstance(item, dict):
            continue
        children = (item.get("children") or {}).get("data") or []
        for part in children if item.get("media_type") == "CAROUSEL_ALBUM" else [item]:
            post = _post(part, item.get("permalink"), item.get("timestamp"))
            if post:
                posts.append(post)
    paging = body.get("paging") or {}
    cursor = (paging.get("cursors") or {}).get("after") if paging.get("next") else None
    return posts, cursor if isinstance(cursor, str) else None


def _from_instagram(url: object) -> str:
    host = urllib.parse.urlparse(url).hostname if isinstance(url, str) else None
    if not url or not str(url).startswith("https://") or not host:
        raise InstagramError("Instagram doesn't share this post's file, so it can't be added.")
    if not any(host == h or host.endswith(f".{h}") for h in MEDIA_HOSTS):
        raise InstagramError("That file isn't from Instagram.")
    return str(url)


def bring_over(
    store: PhotoStore, cut_id: str, post_id: str, token: str, http: Http, now: datetime
) -> list[Photo]:
    """Copy one of the shop's posts (a photo, or a video with its cover) onto a style;
    returns the style's photos."""
    if not POST_ID.match(post_id):
        raise InstagramError("That isn't an Instagram post.")
    fields = "id,media_type,media_url,thumbnail_url,permalink"
    item = http.get_json(f"{GRAPH}/{post_id}", {"fields": fields, "access_token": token})
    url = _from_instagram(item.get("media_url"))
    permalink = item.get("permalink") if isinstance(item.get("permalink"), str) else None
    if item.get("media_type") == "VIDEO":
        data, _ = http.download(url, MAX_VIDEO_BYTES)
        poster = None
        # The video still works without its cover.
        with contextlib.suppress(InstagramError):
            if item.get("thumbnail_url"):
                poster, _ = http.download(_from_instagram(item["thumbnail_url"]), MAX_BYTES)
        return add_video(store, cut_id, data, "video/mp4", poster, now, permalink=permalink)
    if item.get("media_type") not in ("IMAGE", None):
        raise InstagramError("Pick one photo or video from that post.")
    data, _ = http.download(url, MAX_BYTES)
    try:
        return add_photo(store, cut_id, data, now, source="instagram", permalink=permalink)
    except PhotoError as error:
        raise InstagramError(str(error)) from error
