"""One client with two Square profiles for one number (they booked on Square's own page with
two emails): the site treats them as one client."""

from datetime import date, datetime
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient
from square.types.customer import Customer as SquareCustomer

from agent_service.app import create_app
from agent_service.appointment_texts import TextingBackend
from agent_service.booking import book, cancel, open_slots, upcoming_bookings
from agent_service.payments import UnpaidPolicy, owed_cuts
from agent_service.square import SquareGateway
from agent_service.square.models import Customer
from agent_service.square.profiles import duplicate_groups, main_profile
from agent_service.texting import FakeTexter

from .conftest import LA, NOW

SAM = "(408) 555-0123"
THU = datetime(2026, 11, 19, 12, 0, tzinfo=LA)
SAT = datetime(2026, 11, 21, 10, 0, tzinfo=LA)
PASSWORD = "correct horse battery"


def clipper(backend):
    return next(s for s in backend.list_services() if s.name == "Clipper Cut")


def slot_at(backend, start):
    day = start.date()
    return next(
        s
        for s in open_slots(backend, clipper(backend), day, day, lambda: NOW)
        if s.start_at == start
    )


@pytest.fixture
def two_profiles(fake_square):
    """Sam's first profile, and a second one Square's booking page made for another email."""
    first = fake_square.add_profile(SAM, "Sam", "sam@work.example")
    second = fake_square.add_profile(SAM, "Sammy", "sam@home.example")
    return first, second


def test_new_bookings_go_on_the_oldest_profile(fake_square, clock, two_profiles):
    first, _ = two_profiles
    _, customer = book(fake_square, clipper(fake_square), THU, SAM, now=clock)
    assert customer.id == first.id
    assert len(fake_square.find_customers_by_phone(SAM)) == 2  # no third profile


def test_the_profile_with_text_consent_is_the_main_one(fake_square, clock, two_profiles):
    _, second = two_profiles
    fake_square.record_sms_consent(second.id, "2026-11-10T20:00Z on the booking page")
    assert fake_square.find_customer_by_phone(SAM).id == second.id
    _, customer = book(fake_square, clipper(fake_square), THU, SAM, now=clock)
    assert customer.id == second.id


def test_bookings_on_any_profile_can_be_found_and_cancelled(fake_square, clock, two_profiles):
    _, second = two_profiles
    service = clipper(fake_square)
    on_second = fake_square.create_booking(slot_at(fake_square, THU), second.id)
    book(fake_square, service, SAT, SAM, now=clock)

    assert [b.start_at for b in upcoming_bookings(fake_square, SAM, clock)] == [THU, SAT]
    cancelled = cancel(fake_square, SAM, on_second.reference, clock)
    assert not cancelled.is_active


def test_unpaid_cuts_count_from_every_profile(fake_square, clock, two_profiles):
    first, second = two_profiles
    for start, profile in ((THU, first), (SAT, second)):
        fake_square.create_booking(slot_at(fake_square, start), profile.id)
    monday = datetime(2026, 11, 23, 9, 0, tzinfo=LA)
    policy = UnpaidPolicy(allowed=2, since=date(2026, 11, 1), handles="Venmo", contact="DM us")
    assert [c.booking.start_at for c in owed_cuts(fake_square, SAM, policy, lambda: monday)] == [
        THU,
        SAT,
    ]


def test_texts_go_out_for_a_booking_on_the_profile_without_consent(
    fake_square, clock, two_profiles
):
    first, second = two_profiles
    fake_square.record_sms_consent(first.id, "2026-11-10T20:00Z on the booking page")
    texter = FakeTexter()
    shop = TextingBackend(fake_square, texter, "Fade Studio", "https://fade.example")
    shop.create_booking(slot_at(fake_square, THU), second.id)
    assert [number for number, _ in texter.sent] == ["+14085550123"]


def test_no_texts_without_consent_on_any_profile(fake_square, clock, two_profiles):
    _, second = two_profiles
    texter = FakeTexter()
    shop = TextingBackend(fake_square, texter, "Fade Studio", "https://fade.example")
    shop.create_booking(slot_at(fake_square, THU), second.id)
    assert texter.sent == []


def test_main_profile_and_groups():
    consents = SimpleNamespace(sms_consent=lambda cid: "yes" if cid == "B" else None)
    a, b = (
        Customer(id="A", phone_number="+14085550123"),
        Customer(id="B", phone_number="+14085550123"),
    )
    assert main_profile(consents, []) is None
    assert main_profile(consents, [a]) is a
    assert main_profile(consents, [a, b]) is b
    other = Customer(id="C", phone_number="(408) 555-0199")
    no_phone = Customer(id="D")
    assert duplicate_groups([a, other, b, no_phone]) == [[a, b]]


def test_admin_lists_clients_with_more_than_one_profile(fake_square, clock, two_profiles):
    first, second = two_profiles
    fake_square.add_profile("(408) 555-0199", "Alex")  # only one: not listed
    fake_square.record_sms_consent(second.id, "2026-11-10T20:00Z on the booking page")
    client = TestClient(create_app(backend=fake_square, clock=clock, admin_password=PASSWORD))
    assert client.get("/admin/clients/duplicates").status_code == 401

    token = client.post("/admin/session", json={"password": PASSWORD}).json()["token"]
    response = client.get("/admin/clients/duplicates", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    assert response.json() == {
        "clients": [
            {
                "phone": "+14085550123",
                "profiles": [
                    {
                        "id": second.id,
                        "name": "Sammy",
                        "email": "sam@home.example",
                        "created": None,
                        "main": True,
                    },
                    {
                        "id": first.id,
                        "name": "Sam",
                        "email": "sam@work.example",
                        "created": None,
                        "main": False,
                    },
                ],
            }
        ]
    }


def test_square_lists_every_profile_oldest_first_with_email_and_day_made():
    client = MagicMock()
    client.customers.list.return_value = iter(
        [
            SquareCustomer(
                id="C1",
                given_name="Sam",
                phone_number="+14085550123",
                email_address="sam@work.example",
                created_at="2025-03-02T01:00:00Z",
            )
        ]
    )
    gateway = SquareGateway(client, "L1", LA)
    [customer] = gateway.list_customers()
    assert client.customers.list.call_args.kwargs == {
        "limit": 100,
        "sort_field": "CREATED_AT",
        "sort_order": "ASC",
    }
    assert customer.email_address == "sam@work.example"
    assert customer.created_at.astimezone(LA).date() == date(2025, 3, 1)  # evening of Mar 1 there
