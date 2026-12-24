"""The shop's Instagram, for the admin page: connect it, list its posts, and bring one onto
a style.

This uses Meta's Instagram API with Unified Login, the setup Meta gives new apps
(docs/INSTAGRAM.md). The owner connects once from the admin page (`connect_url`): Meta asks
them to sign in and pick the shop's Instagram, then sends them back with a code, which the
API trades for a system-user token that doesn't expire (`finish_connect`). It's kept in the
data bucket, never sent to the browser. Connecting again replaces it; disconnecting drops it.

A post brought onto a style is copied into the shop's own storage (style_photos.py): the
site never links to Instagram's files, which can change or go away. Instagram leaves out
the file of some posts, most often a reel with licensed music; those can't be brought over.
"""

import contextlib
import hashlib
import hmac
import json
import logging
import re
import secrets
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import datetime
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

VERSION = "v26.0"
GRAPH = f"https://graph.facebook.com/{VERSION}"
DIALOG = f"https://www.facebook.com/{VERSION}/dialog/oauth"
TOKEN_KEY = "instagram/token.json"  # in the data bucket, outside anything the site serves
CONNECT_SECONDS = 15 * 60  # how long the owner has to finish signing in with Meta
CALLBACK = "/api/admin/instagram/callback"
PAGE_SIZE = 24
# Where Instagram's files are served from; nothing else is fetched.
MEDIA_HOSTS = ("cdninstagram.com", "fbcdn.net")
POST_ID = re.compile(r"^\d{1,30}$")


class InstagramError(Exception):
    """Instagram said no, or couldn't be reached; the message is for the owner."""


class NoAccountShared(InstagramError):
    """The owner connected without picking an Instagram account (or the business portfolio
    has none to pick)."""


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
    if error.get("code") == 190:  # a revoked token
        return "Instagram was disconnected. Connect it again from Styles → From Instagram."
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


@dataclass(frozen=True)
class MetaApp:
    """The shop's Meta app (docs/INSTAGRAM.md), from settings."""

    app_id: str
    app_secret: str
    config_id: str  # the Facebook Login for Business configuration
    site_url: str  # where Meta sends the owner back to, plus CALLBACK

    @property
    def ready(self) -> bool:
        return all((self.app_id, self.app_secret, self.config_id, self.site_url))

    @property
    def redirect_uri(self) -> str:
        return f"{self.site_url.rstrip('/')}{CALLBACK}"


@dataclass(frozen=True)
class Connection:
    token: str
    account_id: str  # the Instagram account's id
    username: str


def connection(store: TokenStore) -> Connection | None:
    saved = store.load()
    if saved.get("kind") != "unified":
        return None  # nothing, or a token from the old Instagram Login setup
    token, account_id = saved.get("token"), saved.get("account_id")
    if not isinstance(token, str) or not isinstance(account_id, str) or not token:
        return None
    return Connection(token, account_id, str(saved.get("username") or ""))


def check_connection(linked: Connection, http: Http) -> str | None:
    """Whether the saved connection still works, by asking Instagram for the account's name:
    None if it does, else what Instagram said (a revoked or expired token, say)."""
    try:
        http.get_json(
            f"{GRAPH}/{linked.account_id}", {"fields": "username", "access_token": linked.token}
        )
    except InstagramError as error:
        return str(error) or "Instagram turned the connection down."
    return None


def _state_signature(key: bytes, body: str) -> str:
    return hmac.new(key, f"instagram-connect|{body}".encode(), hashlib.sha256).hexdigest()


def connect_url(app: MetaApp, key: bytes, now: datetime) -> str:
    """Where to send the owner to connect the shop's Instagram. The state is signed and
    expires, so only a sign-in the owner started (from the admin page) can finish."""
    body = f"{int(now.timestamp()) + CONNECT_SECONDS}.{secrets.token_urlsafe(8)}"
    params = {
        "client_id": app.app_id,
        "config_id": app.config_id,
        "redirect_uri": app.redirect_uri,
        "response_type": "code",
        "state": f"{body}.{_state_signature(key, body)}",
    }
    return f"{DIALOG}?{urllib.parse.urlencode(params)}"


def state_is_valid(key: bytes, state: str, now: datetime) -> bool:
    body, _, signature = state.rpartition(".")
    expires = body.partition(".")[0]
    if not expires.isdigit() or int(expires) < now.timestamp():
        return False
    return hmac.compare_digest(signature, _state_signature(key, body))


def finish_connect(
    app: MetaApp, code: str, store: TokenStore, http: Http, now: datetime
) -> Connection:
    """Trade Meta's code for the token, find the Instagram account it can read, and keep
    both."""
    body = http.get_json(
        f"{GRAPH}/oauth/access_token",
        {
            "client_id": app.app_id,
            "client_secret": app.app_secret,
            "redirect_uri": app.redirect_uri,
            "code": code,
        },
    )
    token = body.get("access_token")
    if not isinstance(token, str) or not token:
        raise InstagramError("Meta didn't give a token. Try connecting again.")
    accounts = (
        http.get_json(
            f"{GRAPH}/me/assigned_instagram_accounts",
            {"fields": "id,username", "access_token": token},
        ).get("data")
        or []
    )
    account = next((a for a in accounts if isinstance(a, dict) and a.get("id")), None)
    if account is None:
        raise NoAccountShared(
            "No Instagram account was shared. Add it to the business portfolio, then connect "
            "again and pick it."
        )
    found = Connection(token, str(account["id"]), str(account.get("username") or ""))
    store.save(
        {
            "kind": "unified",
            "token": found.token,
            "account_id": found.account_id,
            "username": found.username,
            "connected_at": now.isoformat(),
        }
    )
    return found


def disconnect(store: TokenStore) -> None:
    store.save({})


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


def list_posts(
    linked: Connection, http: Http, after: str | None = None
) -> tuple[list[Post], str | None]:
    """The shop's posts, newest first, a page at a time; carousels come apart into their
    photos and videos. Returns the posts and the cursor for the next page, if any."""
    fields = (
        "id,media_type,media_url,thumbnail_url,permalink,timestamp,"
        "children{id,media_type,media_url,thumbnail_url}"
    )
    params = {"fields": fields, "limit": str(PAGE_SIZE), "access_token": linked.token}
    if after:
        params["after"] = after
    body = http.get_json(f"{GRAPH}/{linked.account_id}/media", params)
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
    store: PhotoStore, cut_id: str, post_id: str, linked: Connection, http: Http, now: datetime
) -> list[Photo]:
    """Copy one of the shop's posts (a photo, or a video with its cover) onto a style;
    returns the style's photos."""
    if not POST_ID.match(post_id):
        raise InstagramError("That isn't an Instagram post.")
    fields = "id,media_type,media_url,thumbnail_url,permalink"
    item = http.get_json(f"{GRAPH}/{post_id}", {"fields": fields, "access_token": linked.token})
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
