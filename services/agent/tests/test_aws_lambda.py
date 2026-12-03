import json
import os

import boto3
from botocore.stub import Stubber

from agent_service.app import create_app
from agent_service.aws_lambda import build_handler, load_parameters

PATH = "/agentic-barbershop"


def test_loads_parameters_by_setting_name_across_pages():
    ssm = boto3.client("ssm", region_name="us-west-2")
    stub = Stubber(ssm)
    first = {"Path": PATH, "WithDecryption": True}
    stub.add_response(
        "get_parameters_by_path",
        {
            "Parameters": [{"Name": f"{PATH}/SQUARE_ACCESS_TOKEN", "Value": "tok"}],
            "NextToken": "n1",
        },
        first,
    )
    stub.add_response(
        "get_parameters_by_path",
        {"Parameters": [{"Name": f"{PATH}/SQUARE_MODE", "Value": "live"}]},
        first | {"NextToken": "n1"},
    )
    with stub:
        values = load_parameters(PATH, ssm)

    assert values == {"SQUARE_ACCESS_TOKEN": "tok", "SQUARE_MODE": "live"}
    stub.assert_no_pending_responses()


def http_api_event(method: str, path: str, body: dict | None = None) -> dict:
    """A minimal API Gateway HTTP API (payload 2.0) event."""
    return {
        "version": "2.0",
        "routeKey": "$default",
        "rawPath": path,
        "rawQueryString": "",
        "headers": {"host": "example.com", "content-type": "application/json"},
        "requestContext": {
            "http": {"method": method, "path": path, "sourceIp": "1.2.3.4", "protocol": "HTTP/1.1"},
            "stage": "$default",
        },
        "body": json.dumps(body) if body is not None else None,
        "isBase64Encoded": False,
    }


def test_serves_the_app_under_the_api_prefix(fake_square, clock):
    handler = build_handler(create_app(backend=fake_square, clock=clock))

    health = handler(http_api_event("GET", "/api/health"), None)
    services = handler(http_api_event("GET", "/api/services"), None)

    assert health["statusCode"] == 200
    assert json.loads(health["body"])["status"] == "ok"
    assert [s["id"] for s in json.loads(services["body"])] == ["SV_FULL", "SV_CLIPPER", "SV_BEARD"]


def test_docs_and_redirects_include_the_prefix(fake_square, clock):
    handler = build_handler(create_app(backend=fake_square, clock=clock))

    docs = handler(http_api_event("GET", "/api/docs"), None)
    spec = handler(http_api_event("GET", "/api/openapi.json"), None)
    root = handler(http_api_event("GET", "/api/"), None)

    assert "/api/openapi.json" in docs["body"]
    assert spec["statusCode"] == 200
    assert root["headers"]["location"] == "/api/docs"


def test_cold_start_loads_parameters_before_settings(monkeypatch):
    monkeypatch.setenv("SETTINGS_PARAMETER_PATH", PATH)
    monkeypatch.setattr("agent_service.aws_lambda._settings_loaded", False)
    monkeypatch.setenv("BUSINESS_NAME", "Env Shop")  # restored after the test
    monkeypatch.setattr(
        "agent_service.aws_lambda.load_parameters",
        lambda path: {"BUSINESS_NAME": "Param Shop"} if path == PATH else {},
    )

    build_handler()

    assert os.environ["BUSINESS_NAME"] == "Param Shop"
