"""Where the leaderboard keeps its saved counts (leaderboard.py): one small JSON file.

Deployed, that's a private S3 object, written once a day by the leaderboard job and read by
the API. Locally and in tests it's kept in memory, and the API fills it in itself (`inline`),
since there's no daily job to do it. Either way it's a cache: Square is the record, and a
missing or unreadable file is rebuilt from Square.
"""

import json
import logging
from typing import Any, Protocol

logger = logging.getLogger(__name__)

KEY = "leaderboard/counts.json"


class Store(Protocol):
    # True when nothing else keeps the counts up to date, so readers do it themselves.
    inline: bool

    def load(self) -> dict | None: ...

    def save(self, data: dict) -> None: ...


class MemoryStore:
    inline = True

    def __init__(self) -> None:
        self._data: dict | None = None

    def load(self) -> dict | None:
        return json.loads(json.dumps(self._data)) if self._data is not None else None

    def save(self, data: dict) -> None:
        self._data = json.loads(json.dumps(data))


class S3Store:
    inline = False

    def __init__(self, bucket: str, client: Any = None, key: str = KEY) -> None:
        if client is None:
            import boto3

            client = boto3.client("s3")
        self._s3 = client
        self._bucket = bucket
        self._key = key

    def load(self) -> dict | None:
        """The saved counts, or None if there are none yet or they can't be read."""
        try:
            body = self._s3.get_object(Bucket=self._bucket, Key=self._key)["Body"].read()
            data = json.loads(body)
        except self._s3.exceptions.NoSuchKey:
            return None
        except Exception:
            logger.exception("reading the leaderboard counts failed")
            return None
        return data if isinstance(data, dict) else None

    def save(self, data: dict) -> None:
        self._s3.put_object(
            Bucket=self._bucket,
            Key=self._key,
            Body=json.dumps(data, separators=(",", ":")).encode(),
            ContentType="application/json",
        )
