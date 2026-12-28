"""Short-lived memory of Square's slowest, most repeated answers, on each server.

Every booking request needs the service list, and the booking pages ask for the same
availability again and again as a client flips between days and months. Square's
availability search takes about a second, so each server keeps:

- the service list for SERVICES_TTL (it changes when the owner edits the catalog, which is
  rare; a catalog webhook clears it sooner on the server that gets it);
- each availability answer for AVAILABILITY_TTL, cleared at once when a booking is made,
  moved or cancelled through this server, or a booking webhook arrives.

A slot taken elsewhere within that minute can still show; booking it fails at Square,
which never double-books, and the client picks another. Square stays the system of record:
nothing here outlives the server, and bookings themselves are never kept.
"""

import threading
import time
from collections.abc import Callable
from datetime import datetime
from typing import Any

from agent_service.square.backend import BookingBackend
from agent_service.square.models import Booking, Service, Slot
from agent_service.timing import timed

SERVICES_TTL = 300.0  # seconds
AVAILABILITY_TTL = 60.0


class CachedBackend:
    """A BookingBackend that remembers the service list and availability for a short while.
    Every other call goes straight through (and is timed)."""

    def __init__(self, inner: BookingBackend, clock: Callable[[], float] = time.monotonic) -> None:
        self._inner = inner
        self._clock = clock
        self._lock = threading.Lock()
        self._services: tuple[float, list[Service]] | None = None
        self._availability: dict[tuple, tuple[float, list[Slot]]] = {}

    @property
    def tz(self):
        return self._inner.tz

    def __getattr__(self, name: str) -> Any:
        value = getattr(self._inner, name)
        return timed(value) if callable(value) else value

    # --- remembered --------------------------------------------------------------

    def list_services(self) -> list[Service]:
        now = self._clock()
        with self._lock:
            if self._services and now - self._services[0] < SERVICES_TTL:
                return list(self._services[1])
        services = timed(self._inner.list_services)()
        with self._lock:
            self._services = (now, services)
        return list(services)

    def find_availability(
        self,
        service: Service,
        start: datetime,
        end: datetime,
        team_member_id: str | None = None,
    ) -> list[Slot]:
        key = (service.variation_id, service.duration_minutes, start, end, team_member_id)
        now = self._clock()
        with self._lock:
            found = self._availability.get(key)
            if found and now - found[0] < AVAILABILITY_TTL:
                return list(found[1])
        slots = timed(self._inner.find_availability)(service, start, end, team_member_id)
        with self._lock:
            # Drop what's expired as we go, so the memory stays small.
            self._availability = {
                k: v for k, v in self._availability.items() if now - v[0] < AVAILABILITY_TTL
            }
            self._availability[key] = (now, slots)
        return list(slots)

    # --- changes clear what they change ---------------------------------------------

    def create_booking(
        self, slot: Slot, customer_id: str, customer_note: str | None = None
    ) -> Booking:
        try:
            return timed(self._inner.create_booking)(slot, customer_id, customer_note)
        finally:
            self.forget_availability()  # booked or not (it may have been taken): ask again

    def cancel_booking(self, booking: Booking) -> Booking:
        try:
            return timed(self._inner.cancel_booking)(booking)
        finally:
            self.forget_availability()

    def reschedule_booking(self, booking: Booking, slot: Slot) -> Booking:
        try:
            return timed(self._inner.reschedule_booking)(booking, slot)
        finally:
            self.forget_availability()

    def forget_availability(self) -> None:
        with self._lock:
            self._availability.clear()

    def forget(self) -> None:
        """Forget everything: the catalog changed."""
        with self._lock:
            self._availability.clear()
            self._services = None


def cache_of(backend: Any) -> CachedBackend | None:
    """The CachedBackend inside a backend's wrappers (texting wraps it), if there is one."""
    seen = 0
    while backend is not None and seen < 5:
        if isinstance(backend, CachedBackend):
            return backend
        backend = getattr(backend, "__dict__", {}).get("_inner")  # not getattr: wrappers delegate
        seen += 1
    return None
