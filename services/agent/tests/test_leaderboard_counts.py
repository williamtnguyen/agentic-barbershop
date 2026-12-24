"""The leaderboard's saved counts: settled months saved once, recent months read live."""

import io
import json
from datetime import date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient

from agent_service import leaderboard
from agent_service.app import create_app
from agent_service.aws_lambda import leaderboard_handler
from agent_service.leaderboard import (
    client_stats,
    freeze,
    saved_summary,
    settled_before,
    shop_pulse,
    week_start,
)
from agent_service.leaderboard_store import MemoryStore, S3Store
from agent_service.visits import issue_session
from agent_service.visits_api import SESSION_HEADER

from .conftest import LA
from .test_visits import visit

SAM, DEVON = "(408) 555-0123", "(408) 555-0144"
SAM_E164 = "+14085550123"


@pytest.fixture(autouse=True)
def fresh_counts():
    leaderboard.forget()
    yield
    leaderboard.forget()


def at(y, m, d, hour=12):
    return datetime(y, m, d, hour, tzinfo=LA)


def on(y, m, d):
    """A clock stopped at noon on that day."""
    return lambda: at(y, m, d)


class Saved(MemoryStore):
    """Saved counts that nothing fills in on reading, like S3 when deployed; counts saves."""

    inline = False

    def __init__(self):
        super().__init__()
        self.saves = 0

    def save(self, data):
        self.saves += 1
        super().save(data)


@pytest.fixture
def shop(fake_square):
    """Opened Jan 2024. Sam: a cut every few months; Devon: two."""
    fake_square.opened = date(2024, 1, 15)
    sam = fake_square.create_customer(SAM, "Sam", "Ortiz")
    devon = fake_square.create_customer(DEVON, "Devon", "Kim")
    for start in (
        at(2024, 1, 21),
        at(2025, 6, 1),
        at(2026, 9, 6),
        at(2026, 10, 4),
        at(2026, 11, 15),
    ):
        visit(fake_square, start, sam.id)
    visit(fake_square, at(2024, 3, 3, 13), devon.id)
    visit(fake_square, at(2026, 11, 8, 13), devon.id)
    return fake_square


def test_settled_months_end_where_the_live_ones_start():
    assert settled_before(date(2026, 12, 13)) == date(2026, 10, 1)
    assert settled_before(date(2026, 1, 31)) == date(2025, 11, 1)  # across the new year


def test_the_first_build_counts_everything_since_the_shop_opened(shop):
    store = Saved()
    summary = freeze(shop, store, on(2026, 11, 18))
    assert summary == {"until": "2026-09-01", "months_added": 32, "clients": 2}
    assert store.saves > 2  # saved as it went, so a stopped build carries on
    data = store.load()
    sam = next(k for k, v in data["people"].items() if v["phone"] == SAM_E164)
    assert data["clients"][sam] == {
        "visits": 2,
        "first": "2024-01-21",
        "months": ["2024-01", "2025-06"],
        "per_month": {"2024-01": 1, "2025-06": 1},
    }
    assert data["people"][sam] == {"phone": SAM_E164, "name": "Sam O."}

    stats = client_stats(shop, store, on(2026, 11, 18))
    assert stats[SAM_E164].visits == 5  # 2 saved + 3 live (Sep, Oct, Nov)
    assert stats[SAM_E164].first == date(2024, 1, 21)
    assert stats[SAM_E164].streak == 3


def test_each_day_only_newly_settled_months_are_added_and_nothing_counts_twice(shop):
    store = Saved()
    freeze(shop, store, on(2026, 11, 18))
    assert freeze(shop, store, on(2026, 11, 30))["months_added"] == 0
    # December: September has settled. Sam's Sep 6 cut moves from live to saved.
    assert freeze(shop, store, on(2026, 12, 2)) == {
        "until": "2026-10-01",
        "months_added": 1,
        "clients": 2,
    }
    stats = client_stats(shop, store, on(2026, 12, 2))
    assert stats[SAM_E164].visits == 5
    assert stats[SAM_E164].streak == 3  # Sep (saved) + Oct, Nov (live); Dec not in yet


def test_a_cut_on_the_line_counts_once(shop):
    sam = shop.find_customer_by_phone(SAM)
    visit(shop, datetime(2026, 9, 1, 0, 0, tzinfo=LA), sam.id)  # midnight, the line itself
    store = Saved()
    freeze(shop, store, on(2026, 11, 18))
    assert client_stats(shop, store, on(2026, 11, 18))[SAM_E164].visits == 6


def test_settled_bookings_edited_later_count_until_a_rebuild(shop):
    store = Saved()
    freeze(shop, store, on(2026, 11, 18))
    old = next(b for b in shop.bookings if b.start_at == at(2025, 6, 1))
    shop.cancel_booking(old)
    leaderboard.forget()
    assert client_stats(shop, store, on(2026, 11, 18))[SAM_E164].visits == 5

    saves = store.saves
    freeze(shop, store, on(2026, 11, 18), rebuild=True)
    # Two saves: "running" on the old counts (so they stay up meanwhile), then the new ones.
    assert store.saves == saves + 2
    assert client_stats(shop, store, on(2026, 11, 18))[SAM_E164].visits == 4


def test_a_running_count_is_marked_until_done_or_stale(shop):
    store = Saved()
    seen = []
    save = store.save
    store.save = lambda data: (seen.append(dict(data)), save(data))[1]
    freeze(shop, store, on(2026, 11, 18))
    assert seen[0]["running_since"] == "2026-11-18T20:00:00+00:00"
    assert all("running_since" in d for d in seen[:-1])  # the first build's partial saves too
    assert "running_since" not in seen[-1]
    assert saved_summary(store, on(2026, 11, 18))["running_since"] is None

    store.save({**store.load(), "running_since": "2026-11-18T20:00:00+00:00"})
    assert saved_summary(store, lambda: at(2026, 11, 18, 12) + timedelta(minutes=5))[
        "running_since"
    ]
    stale = saved_summary(store, lambda: at(2026, 11, 18, 12) + timedelta(minutes=20))
    assert stale["running_since"] is None  # a run that stopped without finishing

    saves = len(seen)
    freeze(shop, store, on(2026, 11, 20))  # nothing has settled since: no marking, one save
    assert len(seen) == saves + 1


def test_without_saved_counts_the_board_shows_the_live_months(shop):
    stats = client_stats(shop, Saved(), on(2026, 11, 18))
    assert stats[SAM_E164].visits == 3
    assert stats[SAM_E164].first == date(2026, 9, 6)


def test_a_new_file_version_is_rebuilt(shop):
    store = Saved()
    store.save({"version": 0, "until": "2026-09-01", "clients": {}, "people": {}})
    assert freeze(shop, store, on(2026, 11, 18))["months_added"] == 32


def test_new_clients_and_number_changes_are_picked_up(shop):
    store = Saved()
    freeze(shop, store, on(2026, 11, 18))
    newcomer = shop.create_customer("(408) 555-0177", "Ana", "Ruiz")
    visit(shop, at(2026, 11, 15, 14), newcomer.id)
    assert "+14085550177" not in client_stats(shop, store, on(2026, 11, 18))  # as of the run
    freeze(shop, store, on(2026, 11, 19))  # the next run counts the recent months again
    stats = client_stats(shop, store, on(2026, 11, 19))
    assert stats["+14085550177"].name == "Ana R."

    sam = shop.find_customer_by_phone(SAM)
    shop.customers.pop(SAM_E164)
    moved = sam.model_copy(update={"phone_number": "+14085550188"})
    shop.customers["+14085550188"] = moved
    freeze(shop, store, on(2026, 11, 19))  # the daily run refreshes numbers and names
    leaderboard.forget()
    stats = client_stats(shop, store, on(2026, 11, 19))
    assert stats["+14085550188"].visits == 5
    assert SAM_E164 not in stats


def test_the_board_reads_the_saved_counts(shop, clock):
    store = Saved()
    freeze(shop, store, clock)
    client = TestClient(create_app(backend=shop, clock=clock, leaderboard_store=store))
    body = client.get("/visits/leaderboard").json()
    visits = next(b for b in body["boards"] if b["board"] == "visits")["entries"]
    assert [(e["name"], e["value"]) for e in visits] == [
        ("Sam O.", "5 visits"),
        ("Devon K.", "2 visits"),
    ]
    tenure = next(b for b in body["boards"] if b["board"] == "tenure")["entries"]
    assert tenure[0]["value"] == "since Jan 2024"
    # The numbers behind the labels, for the charts; the first visit only to the month.
    sam = next(b for b in body["boards"] if b["board"] == "visits")["entries"][0]
    assert (sam["visits"], sam["streak"], sam["since"]) == (5, 3, "2024-01-01")


def test_the_shop_numbers_count_every_cut_week_by_week(shop):
    store = Saved()
    freeze(shop, store, on(2026, 11, 18))
    pulse = shop_pulse(shop, store, on(2026, 11, 18))
    assert (pulse.total, pulse.since) == (7, date(2024, 1, 21))  # saved and live together
    assert len(pulse.weeks) == 52
    assert pulse.weeks[-1] == (date(2026, 11, 15), 1)  # this week starts on Sunday Nov 15
    assert pulse.weeks[0][0] == date(2025, 11, 23)
    busy = [(start, cuts) for start, cuts in pulse.weeks if cuts]
    assert busy == [
        (date(2026, 9, 6), 1),
        (date(2026, 10, 4), 1),
        (date(2026, 11, 8), 1),
        (date(2026, 11, 15), 1),
    ]
    assert pulse.years == [(2024, 2), (2025, 1), (2026, 4)]
    assert pulse.months == [1, 0, 1, 0, 0, 1, 0, 0, 1, 1, 2, 0]  # Jan to Dec, all years
    assert pulse.minutes == 7 * 55  # every cut a 55-minute clipper cut


def test_years_with_no_cuts_still_show(fake_square):
    fake_square.opened = date(2022, 1, 1)
    ana = fake_square.create_customer("(408) 555-0177", "Ana", "Ruiz")
    visit(fake_square, at(2022, 5, 1), ana.id)
    visit(fake_square, at(2024, 5, 5), ana.id)
    store = Saved()
    freeze(fake_square, store, on(2026, 11, 18))
    assert shop_pulse(fake_square, store, on(2026, 11, 18)).years == [
        (2022, 1),
        (2023, 0),
        (2024, 1),
        (2025, 0),
        (2026, 0),
    ]


def test_a_file_from_before_minutes_shows_no_hours_and_is_rebuilt(shop):
    store = Saved()
    freeze(shop, store, on(2026, 11, 18))
    old = store.load()
    old["version"] = 2
    old.pop("minutes")
    old["recent"].pop("minutes")
    store.save(old)
    leaderboard.forget()
    assert shop_pulse(shop, store, on(2026, 11, 18)).minutes is None
    freeze(shop, store, on(2026, 11, 18))  # an older layout: rebuilt in full
    assert store.load()["version"] == leaderboard.VERSION
    leaderboard.forget()
    assert shop_pulse(shop, store, on(2026, 11, 18)).minutes == 385


def test_the_page_starts_a_rebuild_once_when_the_saved_counts_are_older(shop, clock):
    store = Saved()
    freeze(shop, store, clock)
    rebuild = MagicMock()
    client = TestClient(
        create_app(backend=shop, clock=clock, leaderboard_store=store, leaderboard_rebuild=rebuild)
    )
    client.get("/visits/leaderboard")
    rebuild.assert_not_called()  # current: the daily run keeps it

    store.save(store.load() | {"version": 2})
    client.get("/visits/leaderboard")
    client.get("/visits/leaderboard")
    rebuild.assert_called_once()  # once, not on every visit
    body = client.get("/visits/leaderboard").json()
    assert body["boards"][0]["entries"]  # the older counts show meanwhile


def test_the_page_doesnt_start_a_rebuild_while_one_runs(shop, clock):
    store = Saved()
    freeze(shop, store, clock)
    store.save(store.load() | {"version": 2, "running_since": clock().isoformat()})
    rebuild = MagicMock()
    client = TestClient(
        create_app(backend=shop, clock=clock, leaderboard_store=store, leaderboard_rebuild=rebuild)
    )
    client.get("/visits/leaderboard")
    rebuild.assert_not_called()


def _ana_and_bo(fake_square):
    """Ana leads from December; Bo comes in March, catches her in June and passes her in
    September."""
    fake_square.opened = date(2025, 10, 1)
    ana = fake_square.create_customer("(408) 555-0101", "Ana", "Ruiz")
    bo = fake_square.create_customer("(408) 555-0102", "Bo", "Lee")
    for start in (at(2025, 12, 7), at(2026, 1, 4)):
        visit(fake_square, start, ana.id)
    for start in (at(2026, 3, 1), at(2026, 6, 7), at(2026, 9, 6)):
        visit(fake_square, start, bo.id)
    store = Saved()
    freeze(fake_square, store, on(2026, 11, 18))
    return client_stats(fake_square, store, on(2026, 11, 18)), store


def test_the_rank_race_draws_the_climbers_month_by_month(fake_square):
    stats, _ = _ana_and_bo(fake_square)
    race = leaderboard.rank_race(stats, date(2026, 11, 18))
    assert race.months[0] == "2025-12" and race.months[-1] == "2026-11"  # 12, this one last
    # Only Bo climbed (from #2 to #1). Tied at two in June, Ana came first, so she kept the
    # lead until September.
    #                                Dec   Jan   Feb   Mar Apr May Jun Jul Aug Sep Oct Nov
    assert race.people == [("+14085550102", [None, None, None, 2, 2, 2, 2, 2, 2, 1, 1, 1])]


def test_no_rank_race_when_nobody_climbed(fake_square):
    stats, _ = _ana_and_bo(fake_square)
    bo = "+14085550102"
    shown = {p: s for p, s in stats.items() if p != bo}  # Bo hid: Ana alone never moves
    assert leaderboard.rank_race(shown, date(2026, 11, 18)) is None


def test_the_rank_race_takes_the_five_biggest_climbs_near_the_top(fake_square):
    fake_square.opened = date(2025, 1, 1)
    # Ten regulars who hold their places, ahead of everyone all year...
    for i in range(10):
        regular = fake_square.create_customer(f"(408) 555-02{i:02d}", f"R{i}", "X")
        for k in range(30 - i * 2):
            visit(fake_square, at(2025, 1 + k % 11, 1 + k // 11, 9 + i), regular.id)
    # ...occasional clients from last year below them...
    for i in range(15):
        occasional = fake_square.create_customer(f"(408) 555-04{i:02d}", f"O{i}", "X")
        for month in (2, 3):
            visit(fake_square, at(2025, month, 20 + i % 8, 9 + i // 8), occasional.id)
    # ...and newcomers this year who climb past them, as far as how often they come takes them.
    for i in range(7):
        new = fake_square.create_customer(f"(408) 555-03{i:02d}", f"N{i}", "X")
        for k in range(2 + i):
            visit(fake_square, at(2026, 1 + k, 5 + i, 12), new.id)
    store = Saved()
    freeze(fake_square, store, on(2026, 11, 18))
    race = leaderboard.rank_race(
        client_stats(fake_square, store, on(2026, 11, 18)), date(2026, 11, 18)
    )
    stats = client_stats(fake_square, store, on(2026, 11, 18))
    names = [stats[phone].name for phone, _ in race.people]
    assert names == ["N6 X.", "N5 X.", "N4 X.", "N3 X.", "N2 X."]  # the ones who come most
    climbs = [next(r for r in ranks if r) - ranks[-1] for _, ranks in race.people]
    assert len(race.people) == 5
    assert climbs == sorted(climbs, reverse=True)  # biggest climb first
    assert all(ranks[-1] <= leaderboard.RACE_WITHIN for _, ranks in race.people)


def test_no_rank_race_until_the_saved_counts_have_visits_per_month(shop):
    store = Saved()
    freeze(shop, store, on(2026, 11, 18))
    old = store.load()
    for entry in [*old["clients"].values(), *old["recent"]["clients"].values()]:
        entry.pop("per_month")
    store.save(old | {"version": 3})
    leaderboard.forget()
    assert (
        leaderboard.rank_race(client_stats(shop, store, on(2026, 11, 18)), date(2026, 11, 18))
        is None
    )


def test_the_board_sends_the_climbers(fake_square):
    _, store = _ana_and_bo(fake_square)
    clock = on(2026, 11, 18)
    client = TestClient(create_app(backend=fake_square, clock=clock, leaderboard_store=store))
    race = client.get("/visits/leaderboard").json()["race"]
    assert len(race["months"]) == 12
    assert [(p["name"], p["ranks"][-1], p["you"]) for p in race["people"]] == [("Bo L.", 1, False)]


def test_the_board_sends_no_race_when_nobody_climbed(shop, clock):
    store = Saved()
    freeze(shop, store, clock)
    client = TestClient(create_app(backend=shop, clock=clock, leaderboard_store=store))
    assert client.get("/visits/leaderboard").json()["race"] is None  # Sam led all year


def test_names_saved_before_they_were_tidied_show_capitalized(shop):
    store = Saved()
    freeze(shop, store, on(2026, 11, 18))
    saved = store.load()
    sam = next(c for c, p in saved["people"].items() if p["phone"] == SAM_E164)
    saved["people"][sam]["name"] = "sam O."
    store.save(saved)
    leaderboard.forget()
    assert client_stats(shop, store, on(2026, 11, 18))[SAM_E164].name == "Sam O."


def test_weeks_start_on_sunday():
    assert week_start(date(2026, 12, 13)) == date(2026, 12, 13)  # a Sunday
    assert week_start(date(2026, 12, 19)) == date(2026, 12, 13)  # the Saturday after


def test_the_shop_numbers_wait_for_saved_counts(shop):
    assert shop_pulse(shop, Saved(), on(2026, 11, 18)) is None  # live months alone undercount


def test_an_older_file_keeps_the_boards_up_while_it_is_rebuilt(shop):
    store = Saved()
    freeze(shop, store, on(2026, 11, 18))
    old = store.load()
    old["version"] = 1
    old.pop("days")
    store.save(old)
    leaderboard.forget()
    assert client_stats(shop, store, on(2026, 11, 18))[SAM_E164].visits == 5
    assert shop_pulse(shop, store, on(2026, 11, 18)) is None

    saves = store.saves
    assert freeze(shop, store, on(2026, 11, 18))["months_added"] == 32
    assert store.saves == saves + 2  # no partial saves over the old counts
    leaderboard.forget()
    assert shop_pulse(shop, store, on(2026, 11, 18)).total == 7


def test_counts_are_read_again_after_a_minute(shop):
    store = Saved()
    freeze(shop, store, on(2026, 11, 18))
    rebuilt = store.load()  # what a recount will save
    old = {k: v for k, v in rebuilt.items() if k not in ("days", "recent")} | {"version": 1}
    store.save(old)
    leaderboard.forget()
    noon = at(2026, 11, 18)
    assert shop_pulse(shop, store, lambda: noon) is None
    store.save(rebuilt)  # the recount, in the job's own Lambda: the API's memory is untouched
    assert shop_pulse(shop, store, lambda: noon + timedelta(seconds=30)) is None
    assert shop_pulse(shop, store, lambda: noon + timedelta(minutes=2)).total == 7


def test_the_page_reads_only_the_snapshot(shop, monkeypatch):
    store = Saved()
    freeze(shop, store, on(2026, 11, 18))
    assert store.load()["recent"]["at"] == "2026-11-18T20:00:00+00:00"

    def no_square(*args):
        raise AssertionError("read Square")

    monkeypatch.setattr(shop, "list_bookings", no_square)
    monkeypatch.setattr(shop, "hidden_from_leaderboard", no_square)
    monkeypatch.setattr(shop, "get_customers", no_square)
    leaderboard.forget()
    assert client_stats(shop, store, on(2026, 11, 18))[SAM_E164].visits == 5
    assert shop_pulse(shop, store, on(2026, 11, 18)).total == 7
    assert leaderboard.hidden_phones(shop, store, on(2026, 11, 18)) == set()


def test_a_snapshot_without_recent_months_reads_them_from_square(shop):
    store = Saved()
    freeze(shop, store, on(2026, 11, 18))
    store.save({k: v for k, v in store.load().items() if k not in ("recent", "hidden")})
    leaderboard.forget()
    assert client_stats(shop, store, on(2026, 11, 18))[SAM_E164].visits == 5
    assert shop_pulse(shop, store, on(2026, 11, 18)).total == 7


def test_hiding_changes_the_snapshot_at_once(shop, clock):
    store = Saved()
    freeze(shop, store, clock)
    sam = shop.find_customer_by_phone(SAM)
    key = b"k" * 32
    client = TestClient(
        create_app(backend=shop, clock=clock, leaderboard_store=store, verification_key_bytes=key)
    )
    headers = {SESSION_HEADER: issue_session(key, SAM_E164, clock())}

    def names():
        body = client.get("/visits/leaderboard").json()
        return [e["name"] for e in body["boards"][0]["entries"]]

    assert "Sam O." in names()
    assert client.put("/visits/leaderboard", json={"on": False}, headers=headers).status_code == 200
    assert store.load()["hidden"] == [SAM_E164]
    assert [c.id for c in shop.hidden_from_leaderboard()] == [sam.id]  # and in Square
    assert "Sam O." not in names()
    client.put("/visits/leaderboard", json={"on": True}, headers=headers)
    assert store.load()["hidden"] == []
    assert "Sam O." in names()


def test_the_board_shows_the_shop_numbers_hidden_clients_included(shop, clock):
    store = Saved()
    freeze(shop, store, clock)
    sam = shop.find_customer_by_phone(SAM)
    shop.set_hidden_from_leaderboard(sam.id, True)
    client = TestClient(create_app(backend=shop, clock=clock, leaderboard_store=store))
    body = client.get("/visits/leaderboard").json()
    assert (body["shop"]["total"], body["shop"]["since"]) == (7, "2024-01-21")
    assert body["shop"]["weeks"][-1] == {"start": "2026-11-15", "cuts": 1}
    assert body["shop"]["years"] == [
        {"year": 2024, "cuts": 2},
        {"year": 2025, "cuts": 1},
        {"year": 2026, "cuts": 4},
    ]
    assert body["shop"]["hours"] == 6  # 385 minutes
    assert "Sam" not in json.dumps(body["shop"])


def test_the_owner_sees_what_is_saved_and_can_rebuild(shop, clock):
    store = Saved()
    rebuilds = []
    client = TestClient(
        create_app(
            backend=shop,
            clock=clock,
            admin_password="correct horse battery",
            leaderboard_store=store,
            leaderboard_rebuild=lambda: rebuilds.append(True),
        )
    )
    assert client.get("/admin/leaderboard").status_code == 401
    token = client.post("/admin/session", json={"password": "correct horse battery"}).json()[
        "token"
    ]
    owner = {"Authorization": f"Bearer {token}"}
    assert client.get("/admin/leaderboard", headers=owner).json() == {
        "until": None,
        "built_at": None,
        "clients": 0,
        "running_since": None,
    }
    freeze(shop, store, clock)
    saved = client.get("/admin/leaderboard", headers=owner).json()
    assert (saved["until"], saved["clients"]) == ("2026-09-01", 2)
    assert saved["built_at"] == "2026-11-18T20:00:00+00:00"
    assert client.post("/admin/leaderboard/rebuild", headers=owner).status_code == 202
    assert rebuilds == [True]

    # While one is running, another is refused.
    store.save({**store.load(), "running_since": "2026-11-18T19:59:00+00:00"})
    assert client.get("/admin/leaderboard", headers=owner).json()["running_since"]
    refused = client.post("/admin/leaderboard/rebuild", headers=owner)
    assert refused.status_code == 409
    assert "already running" in refused.json()["detail"]
    assert rebuilds == [True]


def test_the_owner_can_hide_a_client_and_show_them_again(shop, clock):
    store = Saved()
    freeze(shop, store, clock)
    client = TestClient(
        create_app(
            backend=shop,
            clock=clock,
            admin_password="correct horse battery",
            leaderboard_store=store,
        )
    )
    assert client.get("/admin/leaderboard/clients").status_code == 401
    token = client.post("/admin/session", json={"password": "correct horse battery"}).json()[
        "token"
    ]
    owner = {"Authorization": f"Bearer {token}"}

    def board():
        body = client.get("/visits/leaderboard").json()
        return [e["name"] for e in body["boards"][0]["entries"]]

    listed = client.get("/admin/leaderboard/clients", headers=owner).json()["clients"]
    assert [(c["name"], c["visits"], c["hidden"]) for c in listed] == [
        ("Sam O.", 5, False),
        ("Devon K.", 2, False),
    ]
    hid = client.put(
        "/admin/leaderboard/hidden", json={"phone": SAM, "hidden": True}, headers=owner
    )
    assert hid.status_code == 200
    assert [c["hidden"] for c in hid.json()["clients"]] == [True, False]  # still listed, to undo
    sam = shop.find_customer_by_phone(SAM)
    assert [c.id for c in shop.hidden_from_leaderboard()] == [sam.id]  # in Square too
    assert board() == ["Devon K."]  # at once, not at the next run

    client.put(
        "/admin/leaderboard/hidden", json={"phone": SAM_E164, "hidden": False}, headers=owner
    )
    assert board() == ["Sam O.", "Devon K."]
    bad = client.put(
        "/admin/leaderboard/hidden", json={"phone": "12345678", "hidden": True}, headers=owner
    )
    assert bad.status_code == 422


def test_the_daily_job_saves_and_rebuilds_on_request(shop):
    store = Saved()
    assert leaderboard_handler({}, backend=shop, store=store)["clients"] == 2
    assert leaderboard_handler({}, backend=shop, store=store)["months_added"] == 0
    assert leaderboard_handler({"rebuild": True}, backend=shop, store=store)["months_added"] > 0


class NoSuchKey(Exception):
    pass


def s3(body=None):
    client = MagicMock()
    client.exceptions = SimpleNamespace(NoSuchKey=NoSuchKey)
    if body is None:
        client.get_object.side_effect = NoSuchKey()
    else:
        client.get_object.return_value = {"Body": io.BytesIO(body)}
    return client


def test_s3_store_reads_writes_and_treats_a_bad_file_as_none():
    assert S3Store("bucket", client=s3()).load() is None
    assert S3Store("bucket", client=s3(b"not json")).load() is None
    assert S3Store("bucket", client=s3(b'{"version": 1}')).load() == {"version": 1}
    client = s3()
    S3Store("bucket", client=client).save({"version": 1})
    kwargs = client.put_object.call_args.kwargs
    assert (kwargs["Bucket"], kwargs["Key"], json.loads(kwargs["Body"])) == (
        "bucket",
        "leaderboard/counts.json",
        {"version": 1},
    )


def test_square_says_when_the_location_opened():
    from agent_service.square import SquareGateway

    client = MagicMock()
    client.locations.get.return_value = SimpleNamespace(
        location=SimpleNamespace(created_at="2023-04-02T18:00:00Z")
    )
    assert SquareGateway(client, "L1", LA).location_opened() == date(2023, 4, 2)


# --- Cuts added by hand -----------------------------------------------------------------


def test_added_cuts_are_spread_in_step_with_the_shop_and_always_add_up():
    assert leaderboard.spread(10, [1, 1, 3]) == [2, 2, 6]
    assert leaderboard.spread(5, [0, 0, 0]) == [2, 1, 2]  # nothing to go by: about even
    assert leaderboard.spread(0, [4, 2]) == [0, 0]
    assert leaderboard.spread(3, []) == []
    # Leftovers fall along the way, not all at the start or the end.
    assert leaderboard.spread(4, [1] * 8) == [1, 0, 1, 0, 1, 0, 1, 0]
    import random

    rng = random.Random(7)
    for _ in range(500):
        weights = [rng.choice([0, 0, 1, 2, 5, 9, 40]) for _ in range(rng.randint(1, 60))]
        cuts = rng.randint(0, 999)
        shares = leaderboard.spread(cuts, weights)
        assert sum(shares) == cuts and min(shares) >= 0
        assert shares == leaderboard.spread(cuts, weights)  # the same every time
        if sum(weights):
            for share, weight in zip(shares, weights, strict=True):
                assert abs(share - cuts * weight / sum(weights)) < 1  # within a cut of fair
                assert weight or not share  # none in a month the shop had none


def test_the_owner_adds_cuts_for_a_client_from_before_booking_online(shop, clock):
    store = Saved()
    freeze(shop, store, clock)
    client = TestClient(
        create_app(
            backend=shop,
            clock=clock,
            admin_password="correct horse battery",
            leaderboard_store=store,
        )
    )
    assert client.get("/admin/leaderboard/added").status_code == 401
    token = client.post("/admin/session", json={"password": "correct horse battery"}).json()[
        "token"
    ]
    owner = {"Authorization": f"Bearer {token}"}
    devon_before = client_stats(shop, store, clock)[leaderboard.normalize_phone(DEVON)]

    saved = client.put(
        "/admin/leaderboard/added",
        json={"phone": DEVON, "cuts": 20, "note": "Books by text"},
        headers=owner,
    )
    assert saved.status_code == 200
    assert saved.json()["clients"] == [
        {
            "phone": "+14085550144",
            "name": "Devon K.",
            "booked": 2,
            "added": 20,
            "note": "Books by text",
        }
    ]

    devon = client_stats(shop, store, clock)["+14085550144"]
    assert (devon.visits, devon.added) == (22, 20)
    assert (devon.first, devon.streak) == (devon_before.first, devon_before.streak)  # unmoved
    # From Devon's first visit (Mar 2024), in step with the shop's booked cuts each month:
    # one each in Mar 2024, Jun 2025, Sep and Oct 2026, two in Nov 2026.
    assert devon.by_month == {
        "2024-03": 1 + 3,
        "2025-06": 4,
        "2026-09": 3,
        "2026-10": 3,
        "2026-11": 1 + 7,
    }
    board = client.get("/visits/leaderboard").json()["boards"][0]["entries"]
    assert [(e["name"], e["visits"]) for e in board] == [("Devon K.", 22), ("Sam O.", 5)]

    # The shop's numbers count them by year and month, but not by week.
    leaderboard.forget()
    pulse = leaderboard.shop_pulse(shop, store, clock)
    assert pulse.total == 27
    assert pulse.years == [(2024, 2 + 3), (2025, 1 + 4), (2026, 4 + 13)]
    assert pulse.months[10] == 2 + 7  # November
    assert sum(c for _, c in pulse.weeks) == 4  # booked only
    assert pulse.minutes == 385 + 20 * 55  # booked cuts' average length

    # Changed, then taken off; a number with no booked visit is refused.
    changed = client.put(
        "/admin/leaderboard/added", json={"phone": DEVON, "cuts": 5}, headers=owner
    ).json()["clients"]
    assert [(c["added"], c["note"]) for c in changed] == [(5, "")]
    assert client_stats(shop, store, clock)["+14085550144"].visits == 7
    gone = client.put("/admin/leaderboard/added", json={"phone": DEVON, "cuts": 0}, headers=owner)
    assert gone.json()["clients"] == []
    assert client_stats(shop, store, clock)["+14085550144"].visits == 2
    stranger = client.put(
        "/admin/leaderboard/added", json={"phone": "(408) 555-0999", "cuts": 3}, headers=owner
    )
    assert stranger.status_code == 404 and "Add their name" in stranger.json()["detail"]
    too_many = client.put(
        "/admin/leaderboard/added", json={"phone": DEVON, "cuts": 1000}, headers=owner
    )
    assert too_many.status_code == 422


def test_the_owner_adds_someone_who_never_booked_by_name_and_phone(shop, clock):
    store = Saved()
    freeze(shop, store, clock)
    client = TestClient(
        create_app(
            backend=shop,
            clock=clock,
            admin_password="correct horse battery",
            leaderboard_store=store,
        )
    )
    token = client.post("/admin/session", json={"password": "correct horse battery"}).json()[
        "token"
    ]
    owner = {"Authorization": f"Bearer {token}"}
    new = {"phone": "(408) 555-0999", "cuts": 6, "note": "Texts me", "name": "jamie rivera"}

    ahead = client.put(
        "/admin/leaderboard/added", json=new | {"since_year": clock().year + 1}, headers=owner
    )
    assert ahead.status_code == 422
    saved = client.put("/admin/leaderboard/added", json=new | {"since_year": 2025}, headers=owner)
    assert saved.status_code == 200
    assert saved.json()["clients"] == [
        {"phone": "+14085550999", "name": "Jamie R.", "booked": 0, "added": 6, "note": "Texts me"}
    ]
    # Square keeps them: a profile with that number and name.
    profile = shop.find_customer_by_phone("+14085550999")
    assert (profile.given_name, profile.family_name) == ("jamie", "rivera")

    jamie = client_stats(shop, store, clock)["+14085550999"]
    assert (jamie.visits, jamie.added, jamie.streak) == (6, 6, 0)
    assert jamie.first == date(2025, 1, 1)
    assert sum(jamie.by_month.values()) == 6 and min(jamie.by_month) >= "2025-01"
    board = client.get("/visits/leaderboard").json()["boards"][0]["entries"]
    assert ("Jamie R.", 6) in [(e["name"], e["visits"]) for e in board]

    # Changing the number keeps who they are and when they started; no second profile.
    again = client.put(
        "/admin/leaderboard/added", json={"phone": "(408) 555-0999", "cuts": 9}, headers=owner
    )
    assert [(c["name"], c["added"]) for c in again.json()["clients"]] == [("Jamie R.", 9)]
    assert client_stats(shop, store, clock)["+14085550999"].first == date(2025, 1, 1)
    assert len(shop.find_customers_by_phone("+14085550999")) == 1

    # Taken off, they're off the boards; Square keeps the profile.
    client.put(
        "/admin/leaderboard/added", json={"phone": "(408) 555-0999", "cuts": 0}, headers=owner
    )
    assert "+14085550999" not in client_stats(shop, store, clock)


def test_added_cuts_survive_a_recount_and_ignore_anything_unreadable(shop, clock):
    store = Saved()
    freeze(shop, store, clock)
    leaderboard.set_added(store, "+14085550144", 4, "  regular  ", clock())
    freeze(shop, store, clock, rebuild=True)  # the counts are rebuilt; the added cuts aren't
    assert client_stats(shop, store, clock)["+14085550144"].visits == 6
    assert leaderboard.added_by_hand(store)["+14085550144"]["note"] == "regular"

    store.added().save(
        {"clients": {"+14085550144": {"cuts": "lots"}, SAM_E164: {"cuts": True}, "x": 3}}
    )
    leaderboard.forget()
    assert client_stats(shop, store, clock)["+14085550144"].visits == 2
    assert client_stats(shop, store, clock)[SAM_E164].visits == 5
    with pytest.raises(ValueError):
        leaderboard.set_added(store, SAM_E164, -1, "", clock())


def test_added_cuts_live_in_their_own_file_beside_the_counts():
    s3 = MagicMock()
    added = S3Store("bucket", s3).added()
    added.save({"version": 1, "clients": {}})
    assert s3.put_object.call_args.kwargs["Key"] == "leaderboard/added.json"
