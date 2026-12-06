"""The waitlist: a client asks to be texted if a spot opens on a full day.

The day lives on the client's Square profile ("Waitlist day"), and Square searches
profiles by it, so there's no store of our own. When a booking that day is cancelled or
moved away, everyone waiting on it gets one text; the first to book gets the spot. A
client waits on one day at a time, and comes off once they book that day. Past days are
never searched again, so they need no clean-up.
"""

import logging
from datetime import date, datetime, timedelta

from agent_service.booking import Clock, open_slots, utc_now
from agent_service.square.backend import BookingBackend
from agent_service.square.models import Customer, Service
from agent_service.texting import Texter

logger = logging.getLogger(__name__)

# How far ahead the waitlist is offered.
WAITLIST_DAYS = 28


def day_label(day: date) -> str:
    return day.strftime("%a, %b %-d")


def full_days(
    backend: BookingBackend, service: Service, now: Clock = utc_now, days: int = WAITLIST_DAYS
) -> list[date]:
    """Days in the coming weeks the shop is open but has nothing left for `service`."""
    today = now().astimezone(backend.tz).date()
    last = today + timedelta(days=days - 1)
    open_weekdays = backend.open_weekdays()
    # Square searches at most 31 days, which covers the 28 offered.
    with_room = {
        s.local_start(backend.tz).date() for s in open_slots(backend, service, today, last, now)
    }
    return [
        day
        for day in (today + timedelta(days=i) for i in range(days))
        if day.weekday() in open_weekdays and day not in with_room
    ]


def opening_text(shop: str, start: datetime, site_url: str = "") -> str:
    """The text a waiting client gets. `start` is shop-local."""
    where = f" Book it: {site_url.rstrip('/')}" if site_url else ""
    return (
        f"{shop}: A spot just opened on {day_label(start.date())} at "
        f"{start.strftime('%-I:%M %p')}. First to book gets it.{where} "
        "Reply STOP to opt out."
    )


def tell_waiting_clients(
    backend: BookingBackend,
    texter: Texter,
    shop: str,
    freed: datetime,
    site_url: str = "",
    skip: str | None = None,
    now: Clock = utc_now,
) -> int:
    """A time on `freed`'s day opened up: text everyone waiting on that day, except `skip`
    (the client who freed it). Returns how many were texted. Failures are logged, never
    raised: an opening never undoes the cancellation or move that made it."""
    local = freed.astimezone(backend.tz)
    if local <= now().astimezone(backend.tz):
        return 0
    try:
        waiting: list[Customer] = backend.customers_waiting_on(local.date())
    except Exception:
        logger.exception("looking up the waitlist failed")
        return 0
    sent = 0
    for customer in waiting:
        if customer.id == skip or not customer.phone_number:
            continue
        try:
            sent += texter.send(customer.phone_number, opening_text(shop, local, site_url))
        except Exception:
            logger.exception("waitlist text failed")
    return sent
