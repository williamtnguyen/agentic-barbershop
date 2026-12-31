from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock
from zoneinfo import ZoneInfo

import pytest
from square.core.api_error import ApiError
from square.types.appointment_segment import AppointmentSegment
from square.types.availability import Availability
from square.types.booking import Booking as SquareBooking
from square.types.bulk_retrieve_customers_response import BulkRetrieveCustomersResponse
from square.types.cancel_booking_response import CancelBookingResponse
from square.types.catalog_item import CatalogItem
from square.types.catalog_item_variation import CatalogItemVariation
from square.types.catalog_object import CatalogObject_Item, CatalogObject_ItemVariation
from square.types.create_booking_response import CreateBookingResponse
from square.types.customer import Customer as SquareCustomer
from square.types.get_customer_response import GetCustomerResponse
from square.types.list_locations_response import ListLocationsResponse
from square.types.location import Location
from square.types.money import Money
from square.types.search_availability_response import SearchAvailabilityResponse
from square.types.search_catalog_items_response import SearchCatalogItemsResponse
from square.types.search_customers_response import SearchCustomersResponse
from square.types.update_booking_response import UpdateBookingResponse

from agent_service.settings import Settings
from agent_service.square import Service, Slot, SquareError, SquareGateway, normalize_phone
from agent_service.square.client import resolve_location_id
from agent_service.square.models import Booking

LA = ZoneInfo("America/Los_Angeles")
LOCATION = "LOC1"


def make_gateway() -> tuple[SquareGateway, MagicMock]:
    client = MagicMock()
    return SquareGateway(client, LOCATION, LA), client


def variation(vid, name, minutes, cents, bookable=True):
    return CatalogObject_ItemVariation(
        type="ITEM_VARIATION",
        id=vid,
        version=7,
        item_variation_data=CatalogItemVariation(
            name=name,
            service_duration=minutes * 60_000,
            price_money=Money(amount=cents, currency="USD"),
            team_member_ids=["TM1"],
            available_for_booking=bookable,
        ),
    )


def item(iid, name, variations):
    return CatalogObject_Item(
        type="ITEM", id=iid, item_data=CatalogItem(name=name, variations=variations)
    )


SERVICE = Service(name="Cut", variation_id="V1", variation_version=7, duration_minutes=55)


# --- services ---------------------------------------------------------------


def test_list_services_maps_fields_and_follows_pages():
    gateway, client = make_gateway()
    client.catalog.search_items.side_effect = [
        SearchCatalogItemsResponse(
            items=[item("I1", "Full Service", [variation("V1", "Regular", 80, 4000)])],
            cursor="next",
        ),
        SearchCatalogItemsResponse(
            items=[
                item(
                    "I2",
                    "Beard",
                    [
                        variation("V2", "Trim", 15, 1000),
                        variation("V3", "Shape", 20, 1500),
                        variation("V4", "Hidden", 5, 500, bookable=False),
                    ],
                )
            ]
        ),
    ]

    services = gateway.list_services()

    assert [s.name for s in services] == ["Full Service", "Beard (Trim)", "Beard (Shape)"]
    full = services[0]
    assert (full.variation_id, full.variation_version) == ("V1", 7)
    assert (full.duration_minutes, full.price_cents, full.price_display) == (80, 4000, "$40.00")
    first_call, second_call = client.catalog.search_items.call_args_list
    assert first_call.kwargs["product_types"] == ["APPOINTMENTS_SERVICE"]
    assert first_call.kwargs["enabled_location_ids"] == [LOCATION]
    assert "cursor" not in first_call.kwargs
    assert second_call.kwargs["cursor"] == "next"


# --- availability -----------------------------------------------------------


def availability(start_at: str) -> Availability:
    return Availability(
        start_at=start_at,
        location_id=LOCATION,
        appointment_segments=[
            AppointmentSegment(
                team_member_id="TM1",
                service_variation_id="V1",
                service_variation_version=9,
                duration_minutes=55,
            )
        ],
    )


def test_find_availability_sends_utc_and_returns_slots_in_window():
    gateway, client = make_gateway()
    client.bookings.search_availability.return_value = SearchAvailabilityResponse(
        availabilities=[
            availability("2026-11-14T19:00:00Z"),  # 11:00am local, inside
            availability("2026-11-14T22:30:00Z"),  # 2:30pm local, inside
            availability("2026-11-15T19:00:00Z"),  # next day, outside requested window
        ]
    )
    start = datetime(2026, 11, 14, 9, 0, tzinfo=LA)
    end = datetime(2026, 11, 14, 18, 0, tzinfo=LA)

    slots = gateway.find_availability(SERVICE, start, end, team_member_id="TM1")

    query = client.bookings.search_availability.call_args.kwargs["query"]["filter"]
    assert query["start_at_range"]["start_at"] == "2026-11-14T17:00:00Z"
    # Short windows are widened to Square's 24-hour minimum, then filtered locally.
    assert query["start_at_range"]["end_at"] == "2026-11-15T17:00:00Z"
    assert query["location_id"] == LOCATION
    assert query["segment_filters"] == [
        {"service_variation_id": "V1", "team_member_id_filter": {"any": ["TM1"]}}
    ]
    assert [s.local_start(LA).strftime("%H:%M") for s in slots] == ["11:00", "14:30"]
    assert slots[0].service_variation_version == 9


@pytest.mark.parametrize("days", [0, 32])
def test_find_availability_rejects_bad_windows(days):
    gateway, _ = make_gateway()
    start = datetime(2026, 11, 14, 9, 0, tzinfo=LA)
    with pytest.raises(ValueError):
        gateway.find_availability(SERVICE, start, start + timedelta(days=days))


# --- booking ----------------------------------------------------------------


def booking_response(start_at: str) -> CreateBookingResponse:
    return CreateBookingResponse(
        booking=SquareBooking(
            id="B1",
            status="ACCEPTED",
            start_at=start_at,
            customer_id="C1",
            appointment_segments=[
                AppointmentSegment(
                    team_member_id="TM1", service_variation_id="V1", duration_minutes=55
                )
            ],
        )
    )


def test_create_booking_sends_the_slots_exact_utc_time():
    # Regression for the prototype bug: 2:30pm local was sent to Square as 14:30 UTC.
    gateway, client = make_gateway()
    client.bookings.create.return_value = booking_response("2026-11-14T22:30:00Z")
    slot = Slot(
        start_at=datetime(2026, 11, 14, 14, 30, tzinfo=LA),
        team_member_id="TM1",
        service_variation_id="V1",
        service_variation_version=9,
    )

    booking = gateway.create_booking(slot, customer_id="C1", customer_note="skin fade")

    sent = client.bookings.create.call_args.kwargs["booking"]
    assert sent["start_at"] == "2026-11-14T22:30:00Z"
    assert sent["location_id"] == LOCATION
    assert sent["customer_note"] == "skin fade"
    assert sent["appointment_segments"] == [
        {"team_member_id": "TM1", "service_variation_id": "V1", "service_variation_version": 9}
    ]
    assert booking.id == "B1"
    assert booking.start_at.astimezone(LA).strftime("%H:%M") == "14:30"


def test_create_booking_uses_a_fresh_idempotency_key_per_request():
    # A key derived from client, time and service would make Square replay the first
    # response, so rebooking a time after cancelling it would return the cancelled booking.
    gateway, client = make_gateway()
    client.bookings.create.return_value = booking_response("2026-11-14T22:30:00Z")
    slot = Slot(
        start_at=datetime(2026, 11, 14, 14, 30, tzinfo=LA),
        team_member_id="TM1",
        service_variation_id="V1",
        service_variation_version=9,
    )

    gateway.create_booking(slot, customer_id="C1")
    gateway.create_booking(slot, customer_id="C1")

    keys = [c.kwargs["idempotency_key"] for c in client.bookings.create.call_args_list]
    assert keys[0] != keys[1]


# --- customers --------------------------------------------------------------


@pytest.mark.parametrize(
    "raw",
    ["(408) 555-0123", "408-555-0123", "4085550123", "+1 408 555 0123", "1-408-555-0123"],
)
def test_normalize_phone_us_formats(raw):
    assert normalize_phone(raw) == "+14085550123"


def test_normalize_phone_rejects_garbage():
    with pytest.raises(ValueError):
        normalize_phone("555-0123")


def test_find_customer_by_phone_uses_e164():
    gateway, client = make_gateway()
    client.customers.search.return_value = SearchCustomersResponse(
        customers=[SquareCustomer(id="C1", given_name="Sam", phone_number="+14085550123")]
    )

    customer = gateway.find_customer_by_phone("(408) 555-0123")

    query = client.customers.search.call_args.kwargs["query"]
    assert query == {
        "filter": {"phone_number": {"exact": "+14085550123"}},
        "sort": {"field": "CREATED_AT", "order": "ASC"},
    }
    assert (customer.id, customer.display_name) == ("C1", "Sam")


def test_find_customer_by_phone_returns_none_when_missing():
    gateway, client = make_gateway()
    client.customers.search.return_value = SearchCustomersResponse(customers=None)
    assert gateway.find_customer_by_phone("4085550123") is None


# --- errors -----------------------------------------------------------------


def test_api_errors_become_square_errors_with_detail():
    gateway, client = make_gateway()
    client.bookings.search_availability.side_effect = ApiError(
        status_code=400,
        body={"errors": [{"code": "BAD_REQUEST", "detail": "Invalid start_at_range"}]},
    )
    start = datetime(2026, 11, 14, 9, 0, tzinfo=LA)

    with pytest.raises(SquareError, match="Invalid start_at_range"):
        gateway.find_availability(SERVICE, start, start + timedelta(days=1))


# --- Location lookup -------------------------------------------------------------


def locations_client(*locations):
    client = MagicMock()
    client.locations.list.return_value = ListLocationsResponse(locations=list(locations))
    return client


MAIN = Location(id="L_MAIN", name="Main St", status="ACTIVE")
CLOSED = Location(id="L_OLD", name="Old shop", status="INACTIVE")
SECOND = Location(id="L_TWO", name="Second shop", status="ACTIVE")


def test_uses_the_only_active_location_when_none_is_set():
    assert resolve_location_id(locations_client(MAIN, CLOSED)) == "L_MAIN"


def test_keeps_a_configured_location_that_exists():
    assert resolve_location_id(locations_client(MAIN, SECOND), "L_TWO") == "L_TWO"


def test_a_location_from_another_account_lists_the_real_ones():
    with pytest.raises(SquareError, match=r"LCY6 isn't an active location.*Main St \(L_MAIN\)"):
        resolve_location_id(locations_client(MAIN), "LCY6")


def test_several_locations_ask_which_one():
    with pytest.raises(SquareError, match=r"Set SQUARE_LOCATION_ID to one of: Main St"):
        resolve_location_id(locations_client(MAIN, SECOND))


def test_no_active_locations():
    with pytest.raises(SquareError, match="no active locations"):
        resolve_location_id(locations_client(CLOSED))


def test_location_lookup_api_errors_become_square_errors():
    client = MagicMock()
    client.locations.list.side_effect = ApiError(
        status_code=401, body={"errors": [{"code": "UNAUTHORIZED", "detail": "Bad token"}]}
    )
    with pytest.raises(SquareError, match="Bad token"):
        resolve_location_id(client)


def test_from_settings_needs_a_token():
    settings = Settings(_env_file=None, square_access_token="")
    with pytest.raises(SquareError, match="SQUARE_ACCESS_TOKEN isn't set"):
        SquareGateway.from_settings(settings)


# --- managing bookings ---------------------------------------------------------


def square_booking(start="2026-11-19T20:00:00Z", status="ACCEPTED", version=3):
    return SquareBooking(
        id="BOOKING7KQ2XD",
        version=version,
        status=status,
        start_at=start,
        customer_id="C1",
        appointment_segments=[
            AppointmentSegment(
                team_member_id="TM1",
                service_variation_id="V1",
                service_variation_version=7,
                duration_minutes=55,
            )
        ],
    )


def test_list_customer_bookings_filters_by_client_location_and_time():
    gateway, client = make_gateway()
    client.bookings.list.return_value = iter([square_booking()])
    start = datetime(2026, 11, 18, 12, tzinfo=LA)

    bookings = gateway.list_customer_bookings("C1", start, start + timedelta(days=31))

    kwargs = client.bookings.list.call_args.kwargs
    assert kwargs == {
        "customer_id": "C1",
        "location_id": LOCATION,
        "start_at_min": "2026-11-18T20:00:00Z",
        "start_at_max": "2026-12-19T20:00:00Z",
    }
    assert bookings[0].reference == "7KQ2XD"
    assert (bookings[0].version, bookings[0].service_variation_version) == (3, 7)
    with pytest.raises(ValueError, match="31 days"):
        gateway.list_customer_bookings("C1", start, start + timedelta(days=32))


def test_cancel_sends_the_version_with_a_stable_idempotency_key():
    gateway, client = make_gateway()
    client.bookings.cancel.return_value = CancelBookingResponse(
        booking=square_booking(status="CANCELLED_BY_CUSTOMER", version=4)
    )
    booking = Booking(id="BOOKING7KQ2XD", version=3, start_at=datetime(2026, 11, 19, 12, tzinfo=LA))

    cancelled = gateway.cancel_booking(booking)
    gateway.cancel_booking(booking)

    calls = client.bookings.cancel.call_args_list
    assert calls[0].kwargs["booking_version"] == 3
    assert calls[0].kwargs["idempotency_key"] == calls[1].kwargs["idempotency_key"]
    assert not cancelled.is_active


def test_reschedule_updates_time_and_segment_at_the_current_version():
    gateway, client = make_gateway()
    client.bookings.update.return_value = UpdateBookingResponse(
        booking=square_booking(start="2026-11-21T18:00:00Z", version=4)
    )
    booking = Booking(id="BOOKING7KQ2XD", version=3, start_at=datetime(2026, 11, 19, 12, tzinfo=LA))
    slot = Slot(
        start_at=datetime(2026, 11, 21, 10, tzinfo=LA),
        team_member_id="TM1",
        service_variation_id="V1",
        service_variation_version=7,
    )

    moved = gateway.reschedule_booking(booking, slot)

    kwargs = client.bookings.update.call_args.kwargs
    assert kwargs["booking_id"] == "BOOKING7KQ2XD"
    assert kwargs["booking"] == {
        "version": 3,
        "start_at": "2026-11-21T18:00:00Z",
        "appointment_segments": [
            {"team_member_id": "TM1", "service_variation_id": "V1", "service_variation_version": 7}
        ],
    }
    assert moved.start_at.astimezone(LA).hour == 10


@pytest.mark.parametrize(("status_code", "rejected"), [(400, True), (409, True), (503, False)])
def test_square_errors_say_whether_square_refused(status_code, rejected):
    gateway, client = make_gateway()
    client.bookings.cancel.side_effect = ApiError(
        status_code=status_code, body={"errors": [{"detail": "nope"}]}
    )
    booking = Booking(id="B", version=1, start_at=datetime(2026, 11, 19, 12, tzinfo=LA))
    with pytest.raises(SquareError) as raised:
        gateway.cancel_booking(booking)
    assert raised.value.rejected is rejected


def test_list_bookings_covers_the_whole_location():
    gateway, client = make_gateway()
    client.bookings.list.return_value = iter([square_booking()])
    start = datetime(2026, 11, 18, 12, tzinfo=LA)

    gateway.list_bookings(start, start + timedelta(days=7))

    kwargs = client.bookings.list.call_args.kwargs
    assert "customer_id" not in kwargs
    assert kwargs["location_id"] == LOCATION


def test_get_customers_batches_by_100_and_skips_missing():
    gateway, client = make_gateway()

    def bulk(customer_ids):
        return BulkRetrieveCustomersResponse(
            responses={
                i: GetCustomerResponse(
                    customer=None if i == "C7" else SquareCustomer(id=i, given_name=f"N{i}")
                )
                for i in customer_ids
            }
        )

    client.customers.bulk_retrieve_customers.side_effect = bulk
    ids = [f"C{i}" for i in range(150)] + ["C1"]

    found = gateway.get_customers(ids)

    sizes = [
        len(c.kwargs["customer_ids"])
        for c in client.customers.bulk_retrieve_customers.call_args_list
    ]
    assert sizes == [100, 50]
    assert len(found) == 149 and "C7" not in found
    assert found["C1"].given_name == "NC1"


# --- text consent -------------------------------------------------------------


def test_records_text_consent_creating_the_field_once():
    gateway, client = make_gateway()
    client.customers.custom_attribute_definitions.get.side_effect = ApiError(
        status_code=404, body={"errors": [{"code": "NOT_FOUND", "detail": "not found"}]}
    )

    gateway.record_sms_consent("CU1", "2026-12-03T06:50Z on the booking page")
    gateway.record_sms_consent("CU2", "2026-12-03T07:10Z on the booking page")

    definition = client.customers.custom_attribute_definitions.create.call_args.kwargs
    assert definition["custom_attribute_definition"]["key"] == "sms_consent"
    assert definition["custom_attribute_definition"]["visibility"] == "VISIBILITY_READ_ONLY"
    assert client.customers.custom_attribute_definitions.get.call_count == 1
    assert client.customers.custom_attribute_definitions.create.call_count == 1
    client.customers.custom_attributes.upsert.assert_called_with(
        "CU2", "sms_consent", custom_attribute={"value": "2026-12-03T07:10Z on the booking page"}
    )


def test_consent_field_already_there():
    gateway, client = make_gateway()
    gateway.record_sms_consent("CU1", "2026-12-03T06:50Z on the booking page")
    client.customers.custom_attribute_definitions.create.assert_not_called()
    client.customers.custom_attributes.upsert.assert_called_once()


def test_consent_failure_is_a_square_error():
    gateway, client = make_gateway()
    client.customers.custom_attributes.upsert.side_effect = ApiError(
        status_code=500, body={"errors": [{"code": "INTERNAL_SERVER_ERROR", "detail": "boom"}]}
    )
    with pytest.raises(SquareError):
        gateway.record_sms_consent("CU1", "now")


def test_reads_text_consent():
    gateway, client = make_gateway()
    client.customers.custom_attributes.get.return_value = SimpleNamespace(
        custom_attribute=SimpleNamespace(value="2026-12-03T06:50Z on the booking page")
    )
    assert gateway.sms_consent("CU1") == "2026-12-03T06:50Z on the booking page"
    client.customers.custom_attributes.get.assert_called_with("CU1", "sms_consent")


def test_no_consent_on_record_is_none():
    gateway, client = make_gateway()
    client.customers.custom_attributes.get.side_effect = ApiError(
        status_code=404, body={"errors": [{"code": "NOT_FOUND", "detail": "not found"}]}
    )
    assert gateway.sms_consent("CU1") is None


# --- waitlist -----------------------------------------------------------------


def test_finds_clients_waiting_on_a_day_by_the_fields_value():
    from datetime import date

    gateway, client = make_gateway()
    client.customers.search.side_effect = [
        SimpleNamespace(
            customers=[SquareCustomer(id="CU1", given_name="Alex", phone_number="+14085550144")],
            cursor="next",
        ),
        SimpleNamespace(customers=[], cursor=None),
    ]
    waiting = gateway.customers_waiting_on(date(2026, 12, 13))
    assert [c.id for c in waiting] == ["CU1"]
    query = client.customers.search.call_args_list[0].kwargs["query"]
    assert query["filter"]["custom_attribute"]["filters"] == [
        {"key": "waitlist_day", "filter": {"text": {"exact": "2026-12-13"}}}
    ]
    assert client.customers.search.call_args_list[1].kwargs["cursor"] == "next"


def test_taking_someone_off_a_waitlist_they_werent_on_is_fine():
    gateway, client = make_gateway()
    client.customers.custom_attributes.delete.side_effect = ApiError(
        status_code=404, body={"errors": [{"code": "NOT_FOUND", "detail": "none"}]}
    )
    gateway.set_waitlist_day("CU1", None)


def test_open_weekdays_from_business_hours():
    gateway, client = make_gateway()
    periods = [
        SimpleNamespace(day_of_week="SUN"),
        SimpleNamespace(day_of_week="SUN"),
        SimpleNamespace(day_of_week="THU"),
    ]
    client.locations.get.return_value = SimpleNamespace(
        location=SimpleNamespace(business_hours=SimpleNamespace(periods=periods))
    )
    assert gateway.open_weekdays() == {6, 3}
    gateway.open_weekdays()
    assert client.locations.get.call_count == 1  # read once


def test_no_business_hours_means_every_day():
    gateway, client = make_gateway()
    client.locations.get.return_value = SimpleNamespace(
        location=SimpleNamespace(business_hours=None)
    )
    assert gateway.open_weekdays() == set(range(7))


# --- payments -------------------------------------------------------------------------


def square_payment(**fields):
    from square.types.payment import Payment as SquarePayment

    return SquarePayment(
        **{
            "id": "PAY1",
            "status": "COMPLETED",
            "created_at": "2026-11-19T21:30:00Z",
            "amount_money": Money(amount=3000, currency="USD"),
            "source_type": "CARD",
        }
        | fields
    )


def a_booking() -> Booking:
    return Booking(id="BK1", start_at=datetime(2026, 11, 19, 20, 0, tzinfo=LA), customer_id="CU1")


@pytest.mark.parametrize(
    ("method", "source"),
    [
        (
            "Venmo",
            {"source_id": "EXTERNAL", "external_details": {"type": "SOCIAL", "source": "Venmo"}},
        ),
        (
            "Zelle",
            {"source_id": "EXTERNAL", "external_details": {"type": "SOCIAL", "source": "Zelle"}},
        ),
        (
            "Apple Cash",
            {
                "source_id": "EXTERNAL",
                "external_details": {"type": "SOCIAL", "source": "Apple Cash"},
            },
        ),
        (
            "Other",
            {"source_id": "EXTERNAL", "external_details": {"type": "OTHER", "source": "Other"}},
        ),
        (
            "Cash",
            {
                "source_id": "CASH",
                "cash_details": {"buyer_supplied_money": {"amount": 3000, "currency": "USD"}},
            },
        ),
    ],
)
def test_records_money_taken_outside_square_against_the_booking(method, source):
    gateway, client = make_gateway()
    client.payments.create.return_value = SimpleNamespace(
        payment=square_payment(source_type="EXTERNAL", reference_id="BK1", customer_id="CU1")
    )

    gateway.record_payment(a_booking(), 3000, method, "note")

    sent = client.payments.create.call_args.kwargs
    assert sent["amount_money"] == {"amount": 3000, "currency": "USD"}
    assert sent["reference_id"] == "BK1"
    assert sent["customer_id"] == "CU1"
    assert sent["location_id"] == LOCATION
    assert sent["autocomplete"] is True
    assert {k: sent[k] for k in source} == source


def test_a_recorded_payment_keeps_its_note_and_takes_a_retry_key():
    gateway, client = make_gateway()
    client.payments.create.return_value = SimpleNamespace(
        payment=square_payment(source_type="EXTERNAL", reference_id="BK1", note="Venmo · txn 42")
    )

    first = gateway.record_payment(a_booking(), 3000, "Venmo", "Venmo · txn 42", "key-1")
    gateway.record_payment(a_booking(), 3000, "Venmo", "note")

    assert first.note == "Venmo · txn 42"
    keys = [c.kwargs["idempotency_key"] for c in client.payments.create.call_args_list]
    assert keys[0] == "key-1" and keys[1] != "key-1"  # a fresh one when none is given


def test_reads_payments_with_how_they_were_paid():
    from square.types.external_payment_details import ExternalPaymentDetails

    gateway, client = make_gateway()
    client.payments.list.return_value = [
        square_payment(),
        square_payment(
            id="PAY2",
            source_type="EXTERNAL",
            external_details=ExternalPaymentDetails(type="SOCIAL", source="Venmo"),
            reference_id="BK1",
            refunded_money=Money(amount=3000, currency="USD"),
        ),
        square_payment(id="PAY3", source_type="CASH"),
    ]

    payments = gateway.list_payments(
        datetime(2026, 11, 19, tzinfo=LA), datetime(2026, 11, 20, tzinfo=LA)
    )

    assert [(p.method, p.counts) for p in payments] == [
        ("Card", True),
        ("Venmo", False),  # refunded in full
        ("Cash", True),
    ]
    assert client.payments.list.call_args.kwargs["begin_time"] == "2026-11-19T08:00:00Z"
    assert client.payments.list.call_args.kwargs["location_id"] == LOCATION


def test_undoing_a_payment_refunds_it_in_full_once():
    gateway, client = make_gateway()
    client.payments.list.return_value = [square_payment(reference_id="BK1")]
    payment = gateway.list_payments(
        datetime(2026, 11, 19, tzinfo=LA), datetime(2026, 11, 20, tzinfo=LA)
    )[0]

    gateway.refund_payment(payment, "Marked unpaid")
    gateway.refund_payment(payment, "Marked unpaid")

    first, second = (c.kwargs for c in client.refunds.refund_payment.call_args_list)
    assert first["payment_id"] == "PAY1"
    assert first["amount_money"] == {"amount": 3000, "currency": "USD"}
    assert first["idempotency_key"] == second["idempotency_key"]  # a retry refunds once


def test_asks_square_for_payment_access():
    from agent_service.square.client import OAUTH_SCOPES

    assert {"PAYMENTS_READ", "PAYMENTS_WRITE"} <= set(OAUTH_SCOPES)
