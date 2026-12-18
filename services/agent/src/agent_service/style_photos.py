"""Photos of the shop's own cuts, one set per base cut in the catalog (consult/catalog.py).

The owner adds them from the admin page, only with the client's say-so, and they show on
the consult's style picks. Deployed, each photo is a JPEG in the private data bucket under
`style-photos/`, which the site serves (and caches) at /style-photos/... and nothing else
in the bucket is reachable that way. Which photos each cut has is a small JSON file kept
outside that prefix. Locally and in tests both live in memory, and the API serves the
pictures itself.

A photo's id is new for every upload and never reused, so a picture never changes behind
its address and can be cached for good.
"""

import json
import logging
import secrets
from datetime import datetime
from typing import Any, Protocol

from pydantic import BaseModel

from agent_service.consult.catalog import BASE_CUTS

logger = logging.getLogger(__name__)

INDEX_KEY = "styles/photos.json"  # outside the public prefix
PREFIX = "style-photos"  # what the site serves, by the same path
MAX_PER_CUT = 6
MAX_BYTES = 3 * 1024 * 1024
CUT_NAMES = {cut.id: cut.name for cut in BASE_CUTS}


class Photo(BaseModel):
    id: str
    url: str  # where the browser loads it from


class PhotoStore(Protocol):
    def load_index(self) -> dict: ...

    def save_index(self, index: dict) -> None: ...

    def put(self, key: str, jpeg: bytes) -> None: ...

    def delete(self, key: str) -> None: ...

    def url(self, key: str) -> str: ...


class MemoryPhotoStore:
    """For local runs and tests: everything in memory, pictures served by the API."""

    def __init__(self) -> None:
        self.index: dict = {}
        self.files: dict[str, bytes] = {}

    def load_index(self) -> dict:
        return json.loads(json.dumps(self.index))

    def save_index(self, index: dict) -> None:
        self.index = json.loads(json.dumps(index))

    def put(self, key: str, jpeg: bytes) -> None:
        self.files[key] = jpeg

    def delete(self, key: str) -> None:
        self.files.pop(key, None)

    def url(self, key: str) -> str:
        return f"/api/{key}"


class S3PhotoStore:
    def __init__(self, bucket: str, client: Any = None) -> None:
        if client is None:
            import boto3

            client = boto3.client("s3")
        self._s3 = client
        self._bucket = bucket

    def load_index(self) -> dict:
        try:
            body = self._s3.get_object(Bucket=self._bucket, Key=INDEX_KEY)["Body"].read()
            index = json.loads(body)
        except self._s3.exceptions.NoSuchKey:
            return {}
        return index if isinstance(index, dict) else {}

    def save_index(self, index: dict) -> None:
        self._s3.put_object(
            Bucket=self._bucket,
            Key=INDEX_KEY,
            Body=json.dumps(index, separators=(",", ":")).encode(),
            ContentType="application/json",
        )

    def put(self, key: str, jpeg: bytes) -> None:
        self._s3.put_object(
            Bucket=self._bucket,
            Key=key,
            Body=jpeg,
            ContentType="image/jpeg",
            CacheControl="public, max-age=31536000, immutable",
        )

    def delete(self, key: str) -> None:
        self._s3.delete_object(Bucket=self._bucket, Key=key)

    def url(self, key: str) -> str:
        return f"/{key}"


class PhotoError(ValueError):
    """Something about the photo or the cut that the owner can fix."""


def _key(cut_id: str, photo_id: str) -> str:
    return f"{PREFIX}/{cut_id}/{photo_id}.jpg"


def photos_by_cut(store: PhotoStore) -> dict[str, list[Photo]]:
    """Every cut's photos, oldest first, by cut id. Cuts without any are left out."""
    index = store.load_index()
    return {
        cut_id: [Photo(id=p["id"], url=store.url(_key(cut_id, p["id"]))) for p in photos]
        for cut_id, photos in index.items()
        if cut_id in CUT_NAMES and photos
    }


def add_photo(store: PhotoStore, cut_id: str, jpeg: bytes, now: datetime) -> list[Photo]:
    """Save a photo of a cut; returns the cut's photos."""
    if cut_id not in CUT_NAMES:
        raise PhotoError("That style isn't in the catalog.")
    if not jpeg.startswith(b"\xff\xd8\xff"):
        raise PhotoError("The photo must be a JPEG.")
    if len(jpeg) > MAX_BYTES:
        raise PhotoError("That photo is too big. Try a smaller one.")
    index = store.load_index()
    photos = index.get(cut_id, [])
    if len(photos) >= MAX_PER_CUT:
        raise PhotoError(f"A style can have {MAX_PER_CUT} photos. Remove one first.")
    photo_id = secrets.token_urlsafe(9)
    store.put(_key(cut_id, photo_id), jpeg)  # the picture first: the index never points at nothing
    index[cut_id] = [*photos, {"id": photo_id, "added_at": now.isoformat()}]
    store.save_index(index)
    return photos_by_cut(store).get(cut_id, [])


def remove_photo(store: PhotoStore, cut_id: str, photo_id: str) -> list[Photo]:
    """Take a photo down; returns the cut's photos. Removing one that's gone is fine."""
    index = store.load_index()
    photos = index.get(cut_id, [])
    kept = [p for p in photos if p["id"] != photo_id]
    if len(kept) != len(photos):
        index[cut_id] = kept
        store.save_index(index)  # off the site first, then the file
        store.delete(_key(cut_id, photo_id))
    return photos_by_cut(store).get(cut_id, [])
