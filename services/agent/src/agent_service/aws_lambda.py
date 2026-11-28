"""AWS Lambda entry point: the same FastAPI app, behind API Gateway at /api.

Settings come from environment variables, as everywhere else. Secrets are kept in SSM
Parameter Store under SETTINGS_PARAMETER_PATH, one parameter per setting and named after
it (for example /agentic-barbershop/SQUARE_ACCESS_TOKEN). They are loaded into the
environment once per cold start, before settings are first read, and override the
plain values the stack sets.
"""

import os
from typing import Any

from mangum import Mangum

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


def build_handler(app: Any = None) -> Mangum:
    if app is None:
        path = os.environ.get("SETTINGS_PARAMETER_PATH")
        if path:
            os.environ.update(load_parameters(path))
        from agent_service.app import create_app

        app = create_app()
    return Mangum(served_under(API_BASE_PATH, app), lifespan="off")


handler = build_handler() if os.environ.get("AWS_LAMBDA_FUNCTION_NAME") else None
