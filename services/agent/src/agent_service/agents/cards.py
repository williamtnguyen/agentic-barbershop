"""Cards: what the client sees under a chat reply when a tool returns something exact.

Services, open times and booking confirmations come from Square, not the model, so the web
chat shows them as cards built from the tool results (the model writes a line or two
above). Each card is a plain dict here; the API checks it against these shapes.
"""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field

from agent_service.square.models import Service


class ServiceItem(BaseModel):
    name: str
    minutes: int
    price: str
    description: str | None = None


class ServicesCard(BaseModel):
    type: Literal["services"]
    services: list[ServiceItem]


class TimeChip(BaseModel):
    start: str  # YYYY-MM-DDTHH:MM, shop-local
    label: str  # "12:00 PM"


class TimesDay(BaseModel):
    date: str  # YYYY-MM-DD
    label: str  # "Thu, Nov 19"
    slots: list[TimeChip]


class TimesCard(BaseModel):
    type: Literal["times"]
    service: str
    days: list[TimesDay]


class BookingCard(BaseModel):
    type: Literal["booking"]
    status: Literal["booked", "moved", "cancelled"]
    service: str
    when: str  # "Thu, Nov 19 at 12:00 PM"
    reference: str


Card = Annotated[ServicesCard | TimesCard | BookingCard, Field(discriminator="type")]


def services_card(services: list[Service]) -> dict:
    return {
        "type": "services",
        "services": [
            {
                "name": s.name,
                "minutes": s.duration_minutes,
                "price": s.price_display,
                "description": s.description,
            }
            for s in services
        ],
    }


def times_card(service: str, starts: list[datetime]) -> dict:
    """Open times (shop-local), grouped by day."""
    days: dict[str, dict] = {}
    for start in starts:
        day = days.setdefault(
            start.strftime("%Y-%m-%d"),
            {
                "date": start.strftime("%Y-%m-%d"),
                "label": start.strftime("%a, %b %-d"),
                "slots": [],
            },
        )
        day["slots"].append(
            {"start": start.strftime("%Y-%m-%dT%H:%M"), "label": start.strftime("%-I:%M %p")}
        )
    return {"type": "times", "service": service, "days": list(days.values())}


def booking_card(status: str, service: str, start: datetime, reference: str) -> dict:
    when = f"{start.strftime('%a, %b %-d')} at {start.strftime('%-I:%M %p')}"
    return {
        "type": "booking",
        "status": status,
        "service": service,
        "when": when,
        "reference": reference,
    }


def latest_per_type(cards: list[dict]) -> list[dict]:
    """One card per kind, the latest (an agent that searched twice shows its last search)."""
    return list({card["type"]: card for card in cards}.values())
