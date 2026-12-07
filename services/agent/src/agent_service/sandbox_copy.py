"""Copy your real shop's services and hours into the Square sandbox.

    uv run --package agent-service python -m agent_service.sandbox_copy [--yes]

Reads the real shop (production) and writes only to the sandbox shop in .env
(SQUARE_ENVIRONMENT=sandbox), so a codespace books against the same services, prices,
lengths and opening hours without touching the real calendar. Each copied service's
description starts with "Sandbox copy", so the Book tab shows which shop you're on.

The production access token is asked for (or read from SQUARE_PRODUCTION_ACCESS_TOKEN)
and never saved. Only read calls are made with it. Run again after changing services or
hours in Square: services are matched by name, updated in place, and sandbox services the
real shop doesn't have are removed.
"""

import argparse
import getpass
import os
import sys
import uuid
from dataclasses import dataclass, field
from typing import Any

from square import Square
from square.core.api_error import ApiError
from square.environment import SquareEnvironment

from agent_service.settings import get_settings
from agent_service.square.client import resolve_location_id

MARK = "Sandbox copy"


def marked(description: str | None) -> str:
    """The description with the sandbox mark in front, once."""
    text = unmarked(description)
    return f"{MARK} · {text}" if text else MARK


def unmarked(description: str | None) -> str:
    text = (description or "").strip()
    for prefix in (f"{MARK} · ", MARK):
        if text.startswith(prefix):
            return text[len(prefix) :].strip()
    return text


@dataclass
class Variation:
    name: str
    duration_ms: int
    price: dict[str, Any] | None  # {"amount": cents, "currency": "USD"}
    bookable: bool = True
    id: str | None = None
    version: int | None = None


@dataclass
class ServiceItem:
    name: str
    description: str | None
    variations: list[Variation] = field(default_factory=list)
    id: str | None = None
    version: int | None = None


@dataclass
class Shop:
    location_id: str
    timezone: str | None
    hours: list[dict[str, str]]  # business_hours.periods
    services: list[ServiceItem]


def read_shop(client: Any, location_id: str) -> Shop:
    """Appointment services and opening hours at one location. Read calls only."""
    location = client.locations.get(location_id).location
    hours = [
        {
            "day_of_week": p.day_of_week,
            "start_local_time": p.start_local_time,
            "end_local_time": p.end_local_time,
        }
        for p in ((location.business_hours and location.business_hours.periods) or [])
    ]
    services: list[ServiceItem] = []
    cursor = None
    while True:
        response = client.catalog.search_items(
            product_types=["APPOINTMENTS_SERVICE"],
            enabled_location_ids=[location_id],
            **({"cursor": cursor} if cursor else {}),
        )
        for item in response.items or []:
            data = item.item_data
            variations = []
            for v in data.variations or []:
                vdata = v.item_variation_data
                if vdata is None:
                    continue
                price = vdata.price_money
                variations.append(
                    Variation(
                        name=vdata.name or "Regular",
                        duration_ms=vdata.service_duration or 0,
                        price=(
                            {"amount": price.amount, "currency": price.currency}
                            if price and price.amount is not None
                            else None
                        ),
                        bookable=vdata.available_for_booking is not False,
                        id=v.id,
                        version=v.version,
                    )
                )
            services.append(
                ServiceItem(
                    name=data.name or "Service",
                    description=data.description,
                    variations=variations,
                    id=item.id,
                    version=item.version,
                )
            )
        cursor = response.cursor
        if not cursor:
            return Shop(location.id, location.timezone, hours, services)


@dataclass
class Plan:
    create: list[str]
    update: list[str]
    remove: list[ServiceItem]
    objects: list[dict[str, Any]]  # catalog objects to upsert


def plan_copy(real: list[ServiceItem], sandbox: list[ServiceItem], team: list[str]) -> Plan:
    """Catalog objects that make the sandbox's services match the real ones by name.

    Matching names (and variation names within them) keep their sandbox ids, so sandbox
    bookings stay linked to their service.
    """
    existing = {s.name: s for s in sandbox}
    objects, create, update = [], [], []
    for n, service in enumerate(real):
        match = existing.pop(service.name, None)
        (update if match else create).append(service.name)
        old_variations = {v.name: v for v in (match.variations if match else [])}
        variations = []
        for m, variation in enumerate(service.variations):
            old = old_variations.get(variation.name)
            data: dict[str, Any] = {
                "name": variation.name,
                "service_duration": variation.duration_ms,
                "available_for_booking": variation.bookable,
                "team_member_ids": team,
            }
            if variation.price:
                data |= {"pricing_type": "FIXED_PRICING", "price_money": variation.price}
            else:
                data["pricing_type"] = "VARIABLE_PRICING"
            variations.append(
                {
                    "type": "ITEM_VARIATION",
                    "id": old.id if old else f"#service{n}-{m}",
                    **({"version": old.version} if old and old.version else {}),
                    "item_variation_data": data,
                }
            )
        objects.append(
            {
                "type": "ITEM",
                "id": match.id if match else f"#service{n}",
                **({"version": match.version} if match and match.version else {}),
                "present_at_all_locations": True,
                "item_data": {
                    "name": service.name,
                    "description": marked(service.description),
                    "product_type": "APPOINTMENTS_SERVICE",
                    "variations": variations,
                },
            }
        )
    return Plan(create, update, list(existing.values()), objects)


def bookable_team(client: Any) -> list[str]:
    """The sandbox shop's team members clients can book with."""
    profiles = client.bookings.team_member_profiles.list(bookable_only=True)
    return [p.team_member_id for p in profiles if p.team_member_id]


def apply(client: Any, sandbox: Shop, real: Shop, plan: Plan) -> None:
    """Write the plan and the opening hours to the sandbox."""
    if plan.objects:
        client.catalog.batch_upsert(
            idempotency_key=str(uuid.uuid4()), batches=[{"objects": plan.objects}]
        )
    if plan.remove:
        client.catalog.batch_delete(object_ids=[s.id for s in plan.remove if s.id])
    location: dict[str, Any] = {"business_hours": {"periods": real.hours}}
    if real.timezone:
        location["timezone"] = real.timezone
    client.locations.update(sandbox.location_id, location=location)


def describe(plan: Plan, real: Shop) -> str:
    lines = [f"  add    {name}" for name in plan.create]
    lines += [f"  update {name}" for name in plan.update]
    lines += [f"  remove {s.name} (not in the real shop)" for s in plan.remove]
    days = ", ".join(
        f"{p['day_of_week'].title()} {p['start_local_time'][:5]}-{p['end_local_time'][:5]}"
        for p in real.hours
    )
    lines.append(f"  hours  {days or 'none set'} ({real.timezone or 'timezone unchanged'})")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--yes", action="store_true", help="copy without asking")
    parser.add_argument(
        "--production-location",
        default=os.environ.get("SQUARE_PRODUCTION_LOCATION_ID", ""),
        help="the real shop's location ID, if the account has several",
    )
    args = parser.parse_args(argv)

    settings = get_settings()
    if settings.square_environment != "sandbox" or not settings.square_access_token:
        print("Set SQUARE_ENVIRONMENT=sandbox and the sandbox SQUARE_ACCESS_TOKEN in .env first.")
        return 1
    real_token = os.environ.get("SQUARE_PRODUCTION_ACCESS_TOKEN") or getpass.getpass(
        "Production access token (read only, not saved): "
    )
    if not real_token or real_token == settings.square_access_token:
        print("That's not a production token: it must differ from the sandbox one.")
        return 1

    try:
        real_client = Square(token=real_token, environment=SquareEnvironment.PRODUCTION)
        sandbox_client = Square(
            token=settings.square_access_token, environment=SquareEnvironment.SANDBOX
        )
        real = read_shop(real_client, resolve_location_id(real_client, args.production_location))
        sandbox = read_shop(
            sandbox_client, resolve_location_id(sandbox_client, settings.square_location_id)
        )
        team = bookable_team(sandbox_client)
    except ApiError as error:
        print(f"Square said no: {error}")
        return 1
    if not team:
        print(
            "The sandbox shop has no bookable team member. Open the sandbox Square "
            "Dashboard and make one bookable online, then run this again."
        )
        return 1

    plan = plan_copy(real.services, sandbox.services, team)
    print(f"Real shop -> sandbox (location {sandbox.location_id}):\n{describe(plan, real)}")
    if not args.yes and input("Copy? [y/N] ").strip().lower() != "y":
        print("Nothing changed.")
        return 0
    try:
        apply(sandbox_client, sandbox, real, plan)
    except ApiError as error:
        print(f"Square said no: {error}")
        return 1
    print(
        f"Done. The Book tab shows '{MARK}' on each service. Restart the API "
        "(scripts/dev.sh) so it reads the new hours."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
