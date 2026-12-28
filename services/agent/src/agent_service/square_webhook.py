"""Square's booking webhook: cancellations made anywhere, the Square app included.

Square posts `booking.updated` here whenever a booking changes. A cancelled one texts its
client (when they agreed to texts) and everyone on that day's waitlist. While the webhook
is set up, this is the only place cancellations are announced, so one made on the site or
in chat isn't announced twice (TextingBackend leaves them to it).

Any booking event (created or updated, if subscribed) also clears this server's remembered
availability, and a catalog change (`catalog.version.updated`) its service list too
(square/cache.py).

Square signs each post: base64(HMAC-SHA256(signature key, notification URL + body)). The
URL is the one registered in Square: SITE_URL + /api/square/webhook.
"""

import base64
import hashlib
import hmac
import json
import logging
from datetime import datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status

from agent_service.appointment_texts import TextingBackend
from agent_service.booking import Clock
from agent_service.booking_api import Now, Texting
from agent_service.square.cache import cache_of
from agent_service.square.models import Booking

logger = logging.getLogger(__name__)

router = APIRouter()

WEBHOOK_PATH = "/api/square/webhook"
CANCELLED = frozenset({"CANCELLED_BY_CUSTOMER", "CANCELLED_BY_SELLER"})
# Square retries an unanswered post for up to a day; a cancellation that old isn't news.
MAX_EVENT_AGE = timedelta(minutes=30)


def webhook_url(site_url: str) -> str:
    """Where Square posts, as registered in the Square Developer Dashboard."""
    return f"{site_url.rstrip('/')}{WEBHOOK_PATH}" if site_url else ""


def signature(key: str, url: str, body: bytes) -> str:
    digest = hmac.new(key.encode(), url.encode() + body, hashlib.sha256).digest()
    return base64.b64encode(digest).decode()


def booking_from_event(raw: dict[str, Any]) -> Booking:
    """The booking in a webhook post (Square's JSON, snake_case)."""
    segment = (raw.get("appointment_segments") or [{}])[0]
    return Booking(
        id=raw["id"],
        version=raw.get("version"),
        status=raw.get("status"),
        start_at=raw["start_at"],
        customer_id=raw.get("customer_id"),
        service_variation_id=segment.get("service_variation_id"),
        service_variation_version=segment.get("service_variation_version"),
        team_member_id=segment.get("team_member_id"),
        duration_minutes=segment.get("duration_minutes"),
        customer_note=raw.get("customer_note"),
    )


def get_webhook(request: Request) -> tuple[str, str]:
    """(signature key, notification URL); an empty key means the webhook isn't set up."""
    return request.app.state.get_square_webhook()


Webhook = Annotated[tuple[str, str], Depends(get_webhook)]


def _recent(event: dict[str, Any], now: Clock) -> bool:
    try:
        created = datetime.fromisoformat(event["created_at"].replace("Z", "+00:00"))
    except (KeyError, TypeError, ValueError):
        return True  # no usable time: treat it as new
    return now() - created <= MAX_EVENT_AGE


def _forget(event_type: object, request: Request) -> None:
    """A booking or catalog change makes what this server remembers out of date."""
    if not isinstance(event_type, str):
        return
    if not (event_type.startswith("booking.") or event_type.startswith("catalog.")):
        return
    try:
        cache = cache_of(request.app.state.get_backend())
    except Exception:
        logger.exception("couldn't reach the backend to clear its memory")
        return
    if cache is None:
        return
    if event_type.startswith("catalog."):
        cache.forget()
    else:
        cache.forget_availability()


@router.post("/square/webhook", include_in_schema=False)
async def square_webhook(
    request: Request,
    webhook: Webhook,
    texting: Texting,
    now: Now,
    x_square_hmacsha256_signature: Annotated[str, Header()] = "",
) -> dict[str, str]:
    key, url = webhook
    if not key or not url:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    body = await request.body()
    if not hmac.compare_digest(signature(key, url, body), x_square_hmacsha256_signature):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Bad signature.")
    try:
        event = json.loads(body)
        _forget(event.get("type"), request)
        raw = event["data"]["object"]["booking"] if event.get("type") == "booking.updated" else None
        booking = booking_from_event(raw) if raw else None
    except (ValueError, KeyError, TypeError):
        logger.warning("unreadable Square webhook post")
        return {"result": "ignored"}  # a 2xx, or Square retries it all day
    if booking is None or booking.status not in CANCELLED or not _recent(event, now):
        return {"result": "ignored"}
    if not isinstance(texting, TextingBackend):
        return {"result": "ignored"}  # texting is off: nobody to tell
    texting.announce_cancellation(booking)
    return {"result": "announced"}
