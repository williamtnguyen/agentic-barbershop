"""AWS Lambda entry point: the same FastAPI app, behind API Gateway at /api.

Settings come from environment variables, as everywhere else. Secrets are kept in SSM
Parameter Store under SETTINGS_PARAMETER_PATH, one parameter per setting and named after
it (for example /agentic-barbershop/SQUARE_ACCESS_TOKEN). They are loaded into the
environment once per cold start, before settings are first read, and override the
plain values the stack sets.
"""

import logging
import os
import time
from typing import Any

from mangum import Mangum

_IMPORTED = time.perf_counter()  # when this server started loading, for the cold-start time

logger = logging.getLogger(__name__)

API_BASE_PATH = "/api"


def load_parameters(path: str, ssm: Any = None) -> dict[str, str]:
    """All parameters directly under `path`, decrypted, keyed by their last name segment."""
    if ssm is None:
        import boto3

        ssm = boto3.client("ssm")
    values: dict[str, str] = {}
    for page in ssm.get_paginator("get_parameters_by_path").paginate(
        Path=path, WithDecryption=True
    ):
        for parameter in page["Parameters"]:
            values[parameter["Name"].rsplit("/", 1)[-1]] = parameter["Value"]
    return values


def served_under(prefix: str, app: Any) -> Any:
    """Tell the app it lives under `prefix`, so its docs and redirects include it.

    API Gateway passes the full path (/api/health); with root_path set, the app routes
    /health. This is the server-level root path FastAPI recommends.
    """

    async def wrapped(scope: dict, receive: Any, send: Any) -> None:
        if scope["type"] in ("http", "websocket"):
            scope = {**scope, "root_path": prefix}
        await app(scope, receive, send)

    return wrapped


def is_warm_ping(event: Any) -> bool:
    """The every-few-minutes ping that keeps a server loaded (infra: KeepWarm)."""
    return isinstance(event, dict) and (
        event.get("warm") is True or event.get("source") == "aws.events"
    )


def build_handler(app: Any = None) -> Any:
    """The API function's handler: the app under /api. A warm ping returns at once, having
    kept this server (and the app it loaded at start) ready for the next visitor."""
    if app is None:
        _load_settings_once()
        from agent_service.app import create_app

        app = create_app()
    serve = Mangum(served_under(API_BASE_PATH, app), lifespan="off")

    from agent_service.timing import started

    started((time.perf_counter() - _IMPORTED) * 1000)

    def handle(event: Any, context: Any = None) -> Any:
        if is_warm_ping(event):
            return {"warm": True}
        return serve(event, context)

    return handle


_settings_loaded = False


def _load_settings_once() -> None:
    global _settings_loaded
    path = os.environ.get("SETTINGS_PARAMETER_PATH")
    if path and not _settings_loaded:
        os.environ.update(load_parameters(path))
        _settings_loaded = True


def inbound_text_handler(event: dict, context: Any = None, *, texter=None, backend=None) -> dict:
    """Texts from clients, delivered by SNS from the shop number's two-way channel."""
    from agent_service.settings import get_settings
    from agent_service.texting import build_texter, handle_inbound, inbound_messages
    from agent_service.wiring import build_backend

    _load_settings_once()
    settings = get_settings()
    texter = texter or build_texter(settings)
    if texter is None:
        return {"forwarded": 0}
    backend = backend or build_backend(settings)
    forwarded = sum(
        handle_inbound(message, texter, backend, settings.owner_mobile)
        for message in inbound_messages(event)
    )
    return {"forwarded": forwarded}


def reminder_handler(
    event: dict, context: Any = None, *, texts=None, backend=None, now=None
) -> dict:
    """Runs hourly; at REMINDER_HOUR (shop time) texts tomorrow's clients a reminder, and
    yesterday's clients who haven't paid how to pay (when PAYMENT_HANDLES is set)."""
    from datetime import UTC, datetime

    from agent_service.appointment_texts import AppointmentTexts, send_reminders
    from agent_service.payments import send_payment_reminders
    from agent_service.settings import get_settings
    from agent_service.square.client import SquareGateway
    from agent_service.texting import build_texter

    _load_settings_once()
    settings = get_settings()
    clock = now or (lambda: datetime.now(UTC))
    if clock().astimezone(settings.tz).hour != settings.reminder_hour:
        return {"reminded": 0, "payment_reminders": 0}
    if texts is None:
        texter = build_texter(settings)
        if texter is None:
            return {"reminded": 0, "payment_reminders": 0}
        backend = backend or SquareGateway.from_settings(settings)
        texts = AppointmentTexts(backend, texter, settings.business_name, settings.site_url)
    reminded = send_reminders(texts, backend, clock)
    try:
        unpaid = send_payment_reminders(texts, backend, settings.payment_handles, clock)
    except Exception:
        logger.exception("payment reminders failed")
        unpaid = 0
    return {"reminded": reminded, "payment_reminders": unpaid}


def leaderboard_handler(event: dict, context: Any = None, *, backend=None, store=None) -> dict:
    """Runs daily (and on the admin page's rebuild, with {"rebuild": true}): saves the
    leaderboard counts for months that have settled (leaderboard.py)."""
    from agent_service.leaderboard import freeze
    from agent_service.leaderboard_store import S3Store
    from agent_service.settings import get_settings
    from agent_service.square.client import SquareGateway

    _load_settings_once()
    settings = get_settings()
    backend = backend or SquareGateway.from_settings(settings)
    store = store or S3Store(settings.data_bucket)
    summary = freeze(backend, store, rebuild=bool(event.get("rebuild")))
    logger.info("leaderboard counts saved: %s", summary)
    return summary


def pause_ai_handler(event: dict, context: Any = None, *, ssm=None, lambda_client=None) -> dict:
    """Runs when a usage alarm goes off (CloudWatch alarm action): sets AI_PAUSED and
    reloads the API function so new requests read it (usage.py). The owner turns AI back
    on by deleting the parameter and reloading (docs/AWS.md)."""
    from datetime import UTC, datetime

    data = event.get("alarmData", {})
    if data.get("state", {}).get("value") != "ALARM":
        return {"paused": False}
    path = os.environ["SETTINGS_PARAMETER_PATH"]
    api = os.environ["API_FUNCTION_NAME"]
    if ssm is None or lambda_client is None:
        import boto3

        ssm = ssm or boto3.client("ssm")
        lambda_client = lambda_client or boto3.client("lambda")
    ssm.put_parameter(Name=f"{path}/AI_PAUSED", Value="true", Type="String", Overwrite=True)
    alarm = data.get("alarmName", "a usage alarm")
    lambda_client.update_function_configuration(
        FunctionName=api,
        Description=f"AI paused by {alarm} at {datetime.now(UTC):%Y-%m-%dT%H:%MZ}"[:256],
    )
    logger.warning("AI paused by %s", alarm)
    return {"paused": True}


# The API function builds the app at import; the texts functions don't need it.
handler = (
    build_handler()
    if os.environ.get("AWS_LAMBDA_FUNCTION_NAME") and os.environ.get("LAMBDA_ROLE") != "texts"
    else None
)
