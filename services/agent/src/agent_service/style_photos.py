"""Photos and short videos of the shop's own cuts, one set per cut in the shop's catalog
(style_catalog.py).

The owner adds them from the admin page, from the phone's camera roll (only with the
client's say-so) or from the shop's Instagram (instagram.py), and they show on the
consult's style picks. Deployed, each one is a file in the private data bucket under
`style-photos/` (a JPEG, or an MP4/MOV video with a JPEG poster beside it), which the
site serves (and caches) at /style-photos/... and nothing else in the bucket is reachable
that way. Which photos each cut has is a small JSON file kept outside that prefix, as is
the shop's catalog. Locally and in tests all of it lives in
memory, and the API serves the pictures itself.

A photo's id is new for every upload and never reused, so a picture never changes behind
its address and can be cached for good.

Videos are too big to pass through the API, so the browser sends them straight to the
bucket on a short-lived upload link (`start_video`), then tells the API it's done
(`finish_video`), which checks the file is there and not too big before listing it.
"""

import json
import logging
import re
import secrets
from datetime import datetime
from typing import Any, Literal, Protocol

from pydantic import BaseModel

from agent_service.style_catalog import CATALOG_KEY, cut_ids

logger = logging.getLogger(__name__)

INDEX_KEY = "styles/photos.json"  # outside the public prefix
PREFIX = "style-photos"  # what the site serves, by the same path
MAX_PER_CUT = 8
MAX_BYTES = 3 * 1024 * 1024  # a photo, and a video's poster
MAX_VIDEO_BYTES = 100 * 1024 * 1024
VIDEO_TYPES = {"video/mp4": "mp4", "video/quicktime": "mov"}
CONTENT_TYPES = {"jpg": "image/jpeg", "mp4": "video/mp4", "mov": "video/quicktime"}
MEDIA_ID = re.compile(r"^[A-Za-z0-9_-]{8,40}$")
CACHE_FOREVER = "public, max-age=31536000, immutable"

Kind = Literal["photo", "video"]
Source = Literal["upload", "instagram"]


class Photo(BaseModel):
    """A photo or video of a cut."""

    id: str
    url: str  # where the browser loads it from
    kind: Kind = "photo"
    poster: str | None = None  # a video's still, shown before it plays
    source: Source = "upload"
    permalink: str | None = None  # the Instagram post it came from


class PhotoStore(Protocol):
    def load_index(self) -> dict: ...

    def save_index(self, index: dict) -> None: ...

    def load_catalog(self) -> dict: ...

    def save_catalog(self, catalog: dict) -> None: ...

    def put(self, key: str, data: bytes, content_type: str = "image/jpeg") -> None: ...

    def delete(self, key: str) -> None: ...

    def url(self, key: str) -> str: ...

    def upload_link(self, key: str, content_type: str) -> str:
        """A short-lived URL the browser can PUT the file to, with that Content-Type."""
        ...

    def size(self, key: str) -> int | None:
        """The file's size in bytes, or None if it isn't there."""
        ...


class MemoryPhotoStore:
    """For local runs and tests: everything in memory, pictures served by the API."""

    def __init__(self) -> None:
        self.index: dict = {}
        self.catalog: dict = {}
        self.files: dict[str, bytes] = {}
        self.types: dict[str, str] = {}
        self.uploads: dict[str, tuple[str, str]] = {}  # token -> (key, content type)

    def load_catalog(self) -> dict:
        return json.loads(json.dumps(self.catalog))

    def save_catalog(self, catalog: dict) -> None:
        self.catalog = json.loads(json.dumps(catalog))

    def load_index(self) -> dict:
        return json.loads(json.dumps(self.index))

    def save_index(self, index: dict) -> None:
        self.index = json.loads(json.dumps(index))

    def put(self, key: str, data: bytes, content_type: str = "image/jpeg") -> None:
        self.files[key] = data
        self.types[key] = content_type

    def delete(self, key: str) -> None:
        self.files.pop(key, None)
        self.types.pop(key, None)

    def url(self, key: str) -> str:
        return f"/api/{key}"

    def upload_link(self, key: str, content_type: str) -> str:
        token = secrets.token_urlsafe(16)
        self.uploads[token] = (key, content_type)
        return f"/api/admin/style-uploads/{token}"

    def take_upload(self, token: str) -> tuple[str, str] | None:
        return self.uploads.pop(token, None)

    def size(self, key: str) -> int | None:
        return len(self.files[key]) if key in self.files else None


class S3PhotoStore:
    def __init__(self, bucket: str, client: Any = None) -> None:
        if client is None:
            import os

            import boto3
            from botocore.config import Config

            # The regional endpoint, so upload links don't redirect (which breaks the
            # browser's cross-origin PUT).
            region = os.environ.get("AWS_REGION", "us-east-1")
            client = boto3.client(
                "s3",
                region_name=region,
                endpoint_url=f"https://s3.{region}.amazonaws.com",
                config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}),
            )
        self._s3 = client
        self._bucket = bucket

    def _load_json(self, key: str) -> dict:
        try:
            body = self._s3.get_object(Bucket=self._bucket, Key=key)["Body"].read()
            data = json.loads(body)
        except self._s3.exceptions.NoSuchKey:
            return {}
        return data if isinstance(data, dict) else {}

    def _save_json(self, key: str, data: dict) -> None:
        self._s3.put_object(
            Bucket=self._bucket,
            Key=key,
            Body=json.dumps(data, separators=(",", ":")).encode(),
            ContentType="application/json",
        )

    def load_index(self) -> dict:
        return self._load_json(INDEX_KEY)

    def save_index(self, index: dict) -> None:
        self._save_json(INDEX_KEY, index)

    def load_catalog(self) -> dict:
        return self._load_json(CATALOG_KEY)

    def save_catalog(self, catalog: dict) -> None:
        self._save_json(CATALOG_KEY, catalog)

    def put(self, key: str, data: bytes, content_type: str = "image/jpeg") -> None:
        self._s3.put_object(
            Bucket=self._bucket,
            Key=key,
            Body=data,
            ContentType=content_type,
            CacheControl=CACHE_FOREVER,
        )

    def delete(self, key: str) -> None:
        self._s3.delete_object(Bucket=self._bucket, Key=key)

    def url(self, key: str) -> str:
        return f"/{key}"

    def upload_link(self, key: str, content_type: str) -> str:
        return self._s3.generate_presigned_url(
            "put_object",
            Params={
                "Bucket": self._bucket,
                "Key": key,
                "ContentType": content_type,
                "CacheControl": CACHE_FOREVER,
            },
            ExpiresIn=15 * 60,
        )

    def size(self, key: str) -> int | None:
        try:
            return self._s3.head_object(Bucket=self._bucket, Key=key)["ContentLength"]
        except Exception:  # missing (404) or unreadable: either way, not there for us
            return None


class PhotoError(ValueError):
    """Something about the photo or the cut that the owner can fix."""


def _key(cut_id: str, photo_id: str, ext: str = "jpg") -> str:
    return f"{PREFIX}/{cut_id}/{photo_id}.{ext}"


def _keys(cut_id: str, entry: dict) -> list[str]:
    """Every file of an entry: the photo, or the video and its poster."""
    if entry.get("kind") == "video":
        video = _key(cut_id, entry["id"], entry.get("ext", "mp4"))
        return [video, _key(cut_id, entry["id"])] if entry.get("poster") else [video]
    return [_key(cut_id, entry["id"])]


def _photo(store: PhotoStore, cut_id: str, entry: dict) -> Photo:
    common = {"source": entry.get("source", "upload"), "permalink": entry.get("permalink")}
    if entry.get("kind") == "video":
        poster = _key(cut_id, entry["id"]) if entry.get("poster") else None
        return Photo(
            id=entry["id"],
            url=store.url(_key(cut_id, entry["id"], entry.get("ext", "mp4"))),
            kind="video",
            poster=store.url(poster) if poster else None,
            **common,
        )
    return Photo(id=entry["id"], url=store.url(_key(cut_id, entry["id"])), **common)


def photos_by_cut(store: PhotoStore) -> dict[str, list[Photo]]:
    """Every cut's photos and videos, in the owner's order (oldest first unless moved), by
    cut id. Cuts without any are left
    out."""
    index = store.load_index()
    return {
        cut_id: [_photo(store, cut_id, p) for p in photos if isinstance(p, dict) and "id" in p]
        for cut_id, photos in index.items()
        if isinstance(photos, list) and photos
    }


def _check_room(store: PhotoStore, cut_id: str) -> None:
    if cut_id not in cut_ids(store):
        raise PhotoError("That style isn't in the catalog.")
    if len(store.load_index().get(cut_id, [])) >= MAX_PER_CUT:
        raise PhotoError(f"A style can have {MAX_PER_CUT} photos and videos. Remove one first.")


def _list(store: PhotoStore, cut_id: str, entry: dict) -> list[Photo]:
    """Add an entry to the cut's list (its files are already saved: the list never points at
    nothing); returns the cut's photos."""
    index = store.load_index()
    index[cut_id] = [*index.get(cut_id, []), entry]
    store.save_index(index)
    return photos_by_cut(store).get(cut_id, [])


def _is_jpeg(data: bytes) -> bool:
    return data.startswith(b"\xff\xd8\xff")


def _entry(media_id: str, now: datetime, source: Source, permalink: str | None) -> dict:
    entry = {"id": media_id, "added_at": now.isoformat(), "source": source}
    return entry | ({"permalink": permalink} if permalink else {})


def add_photo(
    store: PhotoStore,
    cut_id: str,
    jpeg: bytes,
    now: datetime,
    *,
    source: Source = "upload",
    permalink: str | None = None,
) -> list[Photo]:
    """Save a photo of a cut; returns the cut's photos."""
    _check_room(store, cut_id)
    if not _is_jpeg(jpeg):
        raise PhotoError("The photo must be a JPEG.")
    if len(jpeg) > MAX_BYTES:
        raise PhotoError("That photo is too big. Try a smaller one.")
    photo_id = secrets.token_urlsafe(9)
    store.put(_key(cut_id, photo_id), jpeg)
    return _list(store, cut_id, _entry(photo_id, now, source, permalink))


def start_video(store: PhotoStore, cut_id: str, content_type: str) -> tuple[str, str]:
    """Make room for a video the browser will send straight to storage: returns its id and
    the link to PUT it to. Nothing is listed until `finish_video`."""
    _check_room(store, cut_id)
    ext = VIDEO_TYPES.get(content_type)
    if ext is None:
        raise PhotoError("The video must be an MP4 or MOV.")
    video_id = secrets.token_urlsafe(9)
    return video_id, store.upload_link(_key(cut_id, video_id, ext), content_type)


def finish_video(
    store: PhotoStore,
    cut_id: str,
    video_id: str,
    content_type: str,
    poster: bytes | None,
    now: datetime,
) -> list[Photo]:
    """List a video the browser has sent (see `start_video`), with its poster if any."""
    _check_room(store, cut_id)
    ext = VIDEO_TYPES.get(content_type)
    if ext is None or not MEDIA_ID.match(video_id):
        raise PhotoError("That isn't a video we're expecting.")
    key = _key(cut_id, video_id, ext)
    size = store.size(key)
    if size is None:
        raise PhotoError("The video didn't arrive. Try again.")
    if size > MAX_VIDEO_BYTES:
        store.delete(key)
        raise PhotoError("That video is too big. Trim it to a short clip and try again.")
    return _add_video(store, cut_id, _entry(video_id, now, "upload", None), ext, poster)


def add_video(
    store: PhotoStore,
    cut_id: str,
    data: bytes,
    content_type: str,
    poster: bytes | None,
    now: datetime,
    *,
    source: Source = "instagram",
    permalink: str | None = None,
) -> list[Photo]:
    """Save a video the API already has (from Instagram); returns the cut's photos."""
    _check_room(store, cut_id)
    if len(data) > MAX_VIDEO_BYTES:
        raise PhotoError("That video is too big to bring over.")
    ext = VIDEO_TYPES.get(content_type, "mp4")
    video_id = secrets.token_urlsafe(9)
    store.put(_key(cut_id, video_id, ext), data, CONTENT_TYPES[ext])
    return _add_video(store, cut_id, _entry(video_id, now, source, permalink), ext, poster)


def _add_video(
    store: PhotoStore, cut_id: str, entry: dict, ext: str, poster: bytes | None
) -> list[Photo]:
    has_poster = bool(poster) and _is_jpeg(poster) and len(poster) <= MAX_BYTES
    if has_poster:
        store.put(_key(cut_id, entry["id"]), poster)
    return _list(store, cut_id, entry | {"kind": "video", "ext": ext, "poster": has_poster})


def remove_photo(store: PhotoStore, cut_id: str, photo_id: str) -> list[Photo]:
    """Take a photo or video down; returns the cut's photos. Removing one that's gone is
    fine."""
    index = store.load_index()
    photos = index.get(cut_id, [])
    gone = [p for p in photos if isinstance(p, dict) and p.get("id") == photo_id]
    if gone:
        index[cut_id] = [p for p in photos if p not in gone]
        store.save_index(index)  # off the site first, then the files
        for key in _keys(cut_id, gone[0]):
            store.delete(key)
    return photos_by_cut(store).get(cut_id, [])


def reorder_photos(store: PhotoStore, cut_id: str, photo_ids: list[str]) -> list[Photo]:
    """Put a cut's photos and videos in the owner's order (the first is the one the consult
    shows first); returns the cut's photos. The ids must be exactly the cut's own: if one was
    added or removed meanwhile, nothing changes."""
    index = store.load_index()
    photos = [p for p in index.get(cut_id, []) if isinstance(p, dict) and "id" in p]
    by_id = {p["id"]: p for p in photos}
    if len(photo_ids) != len(by_id) or set(photo_ids) != set(by_id):
        raise PhotoError("The photos changed since the page loaded. Refresh and try again.")
    index[cut_id] = [by_id[i] for i in photo_ids]
    store.save_index(index)
    return photos_by_cut(store).get(cut_id, [])


def remove_all(store: PhotoStore, cut_id: str) -> None:
    """Take down every photo and video of a cut (one the owner deleted)."""
    index = store.load_index()
    photos = index.pop(cut_id, [])
    if photos:
        store.save_index(index)
        for p in photos:
            if isinstance(p, dict) and "id" in p:
                for key in _keys(cut_id, p):
                    store.delete(key)
