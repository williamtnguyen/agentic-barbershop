from datetime import date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from agent_service import leaderboard
from agent_service.app import create_app
from agent_service.leaderboard import ClientStats, display_name, ranked, streak_months
from agent_service.square.models import Customer
from agent_service.visits import issue_session

from .conftest import LA, NOW
from .test_visits import visit

KEY = b"k" * 32
SAM, DEVON, ALEX = "(408) 555-0123", "(408) 555-0144", "(408) 555-0155"


@pytest.fixture(autouse=True)
def fresh_counts():
    leaderboard.forget()
    yield
    leaderboard.forget()


def at(y, m, d, hour):
    return datetime(y, m, d, hour, tzinfo=LA)


@pytest.fixture
def shop(fake_square):
    """Sam (two profiles), Devon and Alex; Alex asked to be left off the board."""
    sam = fake_square.create_customer(SAM, "Sam", "Ortiz")
    sam_old = fake_square.add_profile(SAM, "Sammy", "sam@home.example")
    devon = fake_square.create_customer(DEVON, "Devon", "kim")
    alex = fake_square.create_customer(ALEX, "Alex", "Lee")
    nameless = fake_square.create_customer("(408) 555-0166")
    for start in (
        at(2026, 9, 6, 11),
        at(2026, 10, 4, 11),
        at(2026, 11, 1, 11),
        at(2026, 11, 15, 11),
    ):
        visit(fake_square, start, sam.id)
    visit(fake_square, at(2025, 1, 5, 11), sam_old.id)
    visit(fake_square, at(2024, 2, 4, 12), devon.id)
    visit(fake_square, at(2026, 11, 8, 12), devon.id)
    for start in (at(2026, 10, 11, 13), at(2026, 11, 1, 13), at(2026, 11, 8, 13)):
        visit(fake_square, start, alex.id)
    cancelled = visit(fake_square, at(2026, 11, 8, 14), alex.id)
    fake_square.cancel_booking(cancelled)  # doesn't count
    visit(fake_square, at(2026, 11, 19, 12), alex.id)  # upcoming: doesn't count yet
    visit(fake_square, at(2026, 11, 15, 15), nameless.id)  # no first name: nothing to show
    fake_square.set_hidden_from_leaderboard(alex.id, True)
    return fake_square


@pytest.fixture
def client(shop, clock):
    return TestClient(create_app(backend=shop, clock=clock, verification_key_bytes=KEY))


def signed_in(phone):
    return {"X-Visits-Session": issue_session(KEY, phone, NOW)}


def entries(body, board):
    found = next(b for b in body["boards"] if b["board"] == board)
    return [(e["rank"], e["name"], e["value"], e["you"]) for e in found["entries"]]


def test_shows_every_client_who_hasnt_hidden_as_first_name_and_initial(client):
    body = client.get("/visits/leaderboard").json()
    assert body["signed_in"] is False
    # Sam's name comes from the profile he books with most; both profiles' visits count.
    assert entries(body, "visits") == [
        (1, "Sam O.", "5 visits", False),
        (2, "Devon K.", "2 visits", False),
    ]
    assert entries(body, "tenure") == [
        (1, "Devon K.", "since Feb 2024", False),
        (2, "Sam O.", "since Jan 2025", False),
    ]
    assert entries(body, "streak") == [
        (1, "Sam O.", "3 months", False),
        (2, "Devon K.", "1 month", False),
    ]


def test_a_hidden_client_sees_where_they_would_be_then_shows_and_hides_again(client, shop):
    body = client.get("/visits/leaderboard", headers=signed_in(ALEX)).json()
    assert (body["signed_in"], body["on_board"], body["shown_as"]) == (True, False, "Alex L.")
    ranks = {b["board"]: (b["your_rank"], b["your_value"]) for b in body["boards"]}
    assert ranks == {
        "visits": (2, "3 visits"),
        "tenure": (3, "since Oct 2026"),
        "streak": (2, "2 months"),
    }
    assert all(not e["you"] for b in body["boards"] for e in b["entries"])

    shown = client.put("/visits/leaderboard", json={"on": True}, headers=signed_in(ALEX)).json()
    assert shown["on_board"] is True
    assert entries(shown, "visits")[1] == (2, "Alex L.", "3 visits", True)

    hidden = client.put("/visits/leaderboard", json={"on": False}, headers=signed_in(ALEX)).json()
    assert hidden["on_board"] is False
    assert [e[1] for e in entries(hidden, "visits")] == ["Sam O.", "Devon K."]


def test_hiding_marks_every_profile_with_the_number(client, shop):
    client.put("/visits/leaderboard", json={"on": False}, headers=signed_in(SAM))
    assert {c.given_name for c in shop.hidden_from_leaderboard()} == {"Sam", "Sammy", "Alex"}
    assert [e[1] for e in entries(client.get("/visits/leaderboard").json(), "visits")] == [
        "Devon K."
    ]


def test_showing_or_hiding_needs_a_sign_in(client):
    assert client.put("/visits/leaderboard", json={"on": True}).status_code == 401


def test_the_board_is_as_of_the_days_run(client, shop, clock):
    client.get("/visits/leaderboard")
    visit(shop, at(2026, 11, 15, 13), shop.find_customer_by_phone(DEVON).id)
    leaderboard.forget()
    assert entries(client.get("/visits/leaderboard").json(), "visits")[1][2] == "2 visits"
    store = client.app.state.get_leaderboard_store()
    next_day = TestClient(
        create_app(
            backend=shop,
            clock=lambda: clock() + timedelta(days=1),
            verification_key_bytes=KEY,
            leaderboard_store=store,
        )
    )
    assert entries(next_day.get("/visits/leaderboard").json(), "visits")[1][2] == "3 visits"


def test_streaks_count_back_from_this_month_or_last():
    months = {(2026, 9), (2026, 10), (2026, 11)}
    assert streak_months(months, date(2026, 11, 18)) == 3
    assert streak_months(months, date(2026, 12, 2)) == 3  # December's cut isn't in yet
    assert streak_months(months, date(2027, 1, 2)) == 0
    assert streak_months({(2026, 12), (2027, 1)}, date(2027, 1, 9)) == 2  # across the new year


def test_ties_share_a_rank():
    a = ClientStats(name="A", visits=5, first=date(2025, 1, 1), streak=2)
    b = ClientStats(name="B", visits=5, first=date(2025, 1, 1), streak=1)
    c = ClientStats(name="C", visits=2, first=date(2026, 1, 1), streak=0)
    assert [(r, k) for r, k, _ in ranked([("c", c), ("a", a), ("b", b)], "visits")] == [
        (1, "a"),
        (1, "b"),
        (3, "c"),
    ]
    assert [k for _, k, _ in ranked([("a", a), ("c", c)], "streak")] == ["a"]  # no zero streaks


def test_names_are_first_name_and_last_initial():
    assert display_name(Customer(id="1", given_name="Marcus", family_name="tran")) == "Marcus T."
    assert display_name(Customer(id="1", given_name="Marcus")) == "Marcus"
    assert display_name(Customer(id="1")) == "Client"
    for typed, shown in [
        ("haider", "Haider M."),
        ("HAIDER", "Haider M."),
        ("jean-luc", "Jean-Luc M."),
        ("mary ann", "Mary Ann M."),
        ("d'angelo", "D'Angelo M."),
        ("DeShawn", "DeShawn M."),
        ("J", "J M."),
    ]:
        assert display_name(Customer(id="1", given_name=typed, family_name="m")) == shown


def test_square_finds_who_hid_by_the_fields_value():
    from types import SimpleNamespace
    from unittest.mock import MagicMock

    from agent_service.square import SquareGateway

    client = MagicMock()
    client.customers.search.return_value = SimpleNamespace(customers=[], cursor=None)
    SquareGateway(client, "L1", LA).hidden_from_leaderboard()
    query = client.customers.search.call_args.kwargs["query"]
    assert query["filter"]["custom_attribute"]["filters"] == [
        {"key": "leaderboard", "filter": {"text": {"exact": "hidden"}}}
    ]
