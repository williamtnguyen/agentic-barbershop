from types import SimpleNamespace as NS

import pytest

from agent_service import sandbox_copy
from agent_service.sandbox_copy import (
    MARK,
    ServiceItem,
    Variation,
    apply,
    marked,
    plan_copy,
    read_shop,
    unmarked,
)


def item(id, name, description, *variations, version=3):
    return NS(
        id=id,
        version=version,
        item_data=NS(
            name=name,
            description=description,
            variations=[
                NS(
                    id=vid,
                    version=version,
                    item_variation_data=NS(
                        name=vname,
                        service_duration=minutes * 60_000,
                        price_money=NS(amount=cents, currency="USD") if cents else None,
                        available_for_booking=True,
                    ),
                )
                for vid, vname, minutes, cents in variations
            ],
        ),
    )


class Client:
    """Just enough of the Square SDK for the copy, recording every write."""

    def __init__(self, items, hours, timezone="America/Los_Angeles", team=("TM_SANDBOX",)):
        self.writes = []
        periods = [NS(day_of_week=d, start_local_time=s, end_local_time=e) for d, s, e in hours]
        location = NS(id="L1", timezone=timezone, business_hours=NS(periods=periods))
        self.locations = NS(
            get=lambda _id: NS(location=location),
            update=lambda id, location: self.writes.append(("location", id, location)),
        )
        self.catalog = NS(
            search_items=lambda **_: NS(items=items, cursor=None),
            batch_upsert=lambda idempotency_key, batches: self.writes.append(("upsert", batches)),
            batch_delete=lambda object_ids: self.writes.append(("delete", object_ids)),
        )
        self.bookings = NS(
            team_member_profiles=NS(list=lambda bookable_only: [NS(team_member_id=t) for t in team])
        )


@pytest.fixture
def real():
    return Client(
        [
            item("R1", "Clipper Cut", "Fade or taper", ("RV1", "Regular", 45, 4500)),
            item("R2", "Beard Trim", None, ("RV2", "Regular", 15, 2000)),
        ],
        [("SUN", "10:00:00", "18:00:00")],
    )


@pytest.fixture
def sandbox():
    return Client(
        [
            item("S1", "Clipper Cut", f"{MARK} · old", ("SV1", "Regular", 30, 3000), version=7),
            item("S9", "Old Test Service", None, ("SV9", "Regular", 30, 1000)),
        ],
        [("MON", "09:00:00", "17:00:00")],
        timezone="America/New_York",
    )


def test_the_mark_is_added_once():
    assert marked("Fade or taper") == f"{MARK} · Fade or taper"
    assert marked(marked("Fade or taper")) == f"{MARK} · Fade or taper"
    assert marked(None) == MARK
    assert unmarked(marked("x")) == "x"


def test_reads_services_and_hours(real):
    shop = read_shop(real, "L1")
    assert shop.hours == [
        {"day_of_week": "SUN", "start_local_time": "10:00:00", "end_local_time": "18:00:00"}
    ]
    cut = shop.services[0]
    assert (cut.name, cut.description) == ("Clipper Cut", "Fade or taper")
    assert cut.variations[0].duration_ms == 45 * 60_000
    assert cut.variations[0].price == {"amount": 4500, "currency": "USD"}


def test_copies_services_by_name_keeping_sandbox_ids(real, sandbox):
    plan = plan_copy(read_shop(real, "L1").services, read_shop(sandbox, "L1").services, ["TM"])
    assert plan.update == ["Clipper Cut"]
    assert plan.create == ["Beard Trim"]
    assert [s.name for s in plan.remove] == ["Old Test Service"]

    cut, beard = plan.objects
    assert (cut["id"], cut["version"]) == ("S1", 7)  # updated in place
    variation = cut["item_data"]["variations"][0]
    assert (variation["id"], variation["version"]) == ("SV1", 7)
    assert variation["item_variation_data"] == {
        "name": "Regular",
        "service_duration": 45 * 60_000,
        "available_for_booking": True,
        "team_member_ids": ["TM"],
        "pricing_type": "FIXED_PRICING",
        "price_money": {"amount": 4500, "currency": "USD"},
    }
    assert cut["item_data"]["description"] == f"{MARK} · Fade or taper"
    assert cut["item_data"]["product_type"] == "APPOINTMENTS_SERVICE"
    assert beard["id"].startswith("#") and "version" not in beard
    assert beard["item_data"]["description"] == MARK


def test_writes_only_to_the_sandbox(real, sandbox):
    real_shop, sandbox_shop = read_shop(real, "L1"), read_shop(sandbox, "L1")
    plan = plan_copy(real_shop.services, sandbox_shop.services, ["TM"])
    apply(sandbox, sandbox_shop, real_shop, plan)
    assert real.writes == []
    kinds = [w[0] for w in sandbox.writes]
    assert kinds == ["upsert", "delete", "location"]
    assert sandbox.writes[1] == ("delete", ["S9"])
    assert sandbox.writes[2] == (
        "location",
        "L1",
        {
            "business_hours": {
                "periods": [
                    {
                        "day_of_week": "SUN",
                        "start_local_time": "10:00:00",
                        "end_local_time": "18:00:00",
                    }
                ]
            },
            "timezone": "America/Los_Angeles",
        },
    )


def test_a_service_without_a_price_stays_variable():
    plan = plan_copy(
        [ServiceItem("Consult", None, [Variation("Regular", 900_000, None)])], [], ["TM"]
    )
    data = plan.objects[0]["item_data"]["variations"][0]["item_variation_data"]
    assert data["pricing_type"] == "VARIABLE_PRICING" and "price_money" not in data


def test_refuses_to_run_against_production(monkeypatch, capsys):
    monkeypatch.setenv("SQUARE_ENVIRONMENT", "production")
    monkeypatch.setenv("SQUARE_ACCESS_TOKEN", "prod-token")
    sandbox_copy.get_settings.cache_clear()
    try:
        assert sandbox_copy.main(["--yes"]) == 1
    finally:
        sandbox_copy.get_settings.cache_clear()
    assert "SQUARE_ENVIRONMENT=sandbox" in capsys.readouterr().out


def test_refuses_the_sandbox_token_as_the_production_one(monkeypatch, capsys):
    monkeypatch.setenv("SQUARE_ENVIRONMENT", "sandbox")
    monkeypatch.setenv("SQUARE_ACCESS_TOKEN", "same")
    monkeypatch.setenv("SQUARE_PRODUCTION_ACCESS_TOKEN", "same")
    sandbox_copy.get_settings.cache_clear()
    try:
        assert sandbox_copy.main(["--yes"]) == 1
    finally:
        sandbox_copy.get_settings.cache_clear()
    assert "must differ" in capsys.readouterr().out
