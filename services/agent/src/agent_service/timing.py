"""How long each request took, and how much of it was Square: for finding what's slow.

Every response carries a Server-Timing header, which the browser shows in its network
panel next to the request:

    Server-Timing: square;dur=812;desc="2 calls", app;dur=95, cold;dur=2100

- square: time spent waiting on Square, and how many calls;
- app: the rest of the request, ours;
- cold: on the first request after the server started, how long starting took.

The same numbers go in one log line per request (CloudWatch). Nothing personal is in
either: no paths with ids, no query strings, no bodies.
"""

import contextvars
import functools
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from fastapi import FastAPI, Request

logger = logging.getLogger(__name__)


@dataclass
class _Square:
    seconds: float = 0.0
    calls: int = 0


# The request's Square time. A mutable object, so calls made in worker threads (which run
# in a copy of the request's context) add to the same total.
_square: contextvars.ContextVar[_Square | None] = contextvars.ContextVar("square", default=None)
# Set once when the server starts: how long starting took, reported by its first request.
_cold_ms: list[float] = []


def started(ms: float) -> None:
    """Say how long the server took to start; the next request reports it."""
    _cold_ms[:] = [ms]


def timed[F: Callable[..., Any]](call: F) -> F:
    """Wrap a call to Square so its time counts toward the request's."""

    @functools.wraps(call)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        tally = _square.get()
        if tally is None:
            return call(*args, **kwargs)
        start = time.perf_counter()
        try:
            return call(*args, **kwargs)
        finally:
            tally.seconds += time.perf_counter() - start
            tally.calls += 1

    return wrapper  # type: ignore[return-value]


def header(total: float, square: _Square, cold_ms: float | None) -> str:
    parts = [
        f'square;dur={square.seconds * 1000:.0f};desc="{square.calls} calls"',
        f"app;dur={max(0.0, total - square.seconds) * 1000:.0f}",
    ]
    if cold_ms is not None:
        parts.append(f"cold;dur={cold_ms:.0f}")
    return ", ".join(parts)


def add_timing(app: FastAPI) -> None:
    @app.middleware("http")
    async def time_request(request: Request, call_next):
        tally = _Square()
        token = _square.set(tally)
        cold = _cold_ms.pop() if _cold_ms else None
        start = time.perf_counter()
        try:
            response = await call_next(request)
        finally:
            _square.reset(token)
        total = time.perf_counter() - start
        response.headers["Server-Timing"] = header(total, tally, cold)
        route = request.scope.get("route")
        logger.info(
            "timing %s %s %d total=%.0fms square=%.0fms/%d%s",
            request.method,
            getattr(route, "path", "?"),  # the route's pattern, never the ids in the path
            response.status_code,
            total * 1000,
            tally.seconds * 1000,
            tally.calls,
            f" cold={cold:.0f}ms" if cold is not None else "",
        )
        return response


def in_context[F: Callable[..., Any]](call: F) -> F:
    """Run `call` in a copy of this request's context: for worker threads, so their Square
    calls count toward the request."""
    context = contextvars.copy_context()

    @functools.wraps(call)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        return context.copy().run(call, *args, **kwargs)

    return wrapper  # type: ignore[return-value]
