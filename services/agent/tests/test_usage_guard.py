import base64
import json

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.aws_lambda import pause_ai_handler
from agent_service.usage import CHAT_PAUSED, READ_PAUSED, record_model_call

from .test_chat_endpoint import EchoAgent

JPEG = b"\xff\xd8\xff" + b"0" * 64


class Unreachable:
    """A model that must not be called."""

    def __getattr__(self, name):
        raise AssertionError("the model was called while AI was paused")


def paused_app():
    def factory(messages, context):
        raise AssertionError("the chat agent was built while AI was paused")

    return TestClient(
        create_app(
            factory, consult_model=Unreachable(), suggestions_model=Unreachable(), ai_paused=True
        )
    )


def test_paused_chat_says_so_and_points_to_booking():
    response = paused_app().post("/chat", json={"message": "hi"})
    assert response.status_code == 503
    assert response.json()["detail"] == CHAT_PAUSED


def test_paused_suggestions_are_just_empty():
    response = paused_app().post(
        "/chat/suggestions", json={"turns": [{"who": "desk", "text": "Hi, how can I help?"}]}
    )
    assert response.status_code == 200
    assert response.json() == {"suggestions": []}


def test_paused_photo_read_sends_people_to_the_questions():
    photo = base64.b64encode(JPEG).decode()
    response = paused_app().post("/consult/read", json={"photo": photo})
    assert response.status_code == 503
    assert response.json()["detail"] == READ_PAUSED


def test_booking_still_works_while_paused(fake_square, clock):
    client = TestClient(create_app(backend=fake_square, clock=clock, ai_paused=True))
    assert client.get("/services").status_code == 200


def test_counts_each_chat_turn_on_lambda(capsys, monkeypatch):
    monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME", "Shop-prod-Api")
    client = TestClient(create_app(EchoAgent, ai_paused=False))
    assert client.post("/chat", json={"message": "hi"}).status_code == 200

    lines = [json.loads(line) for line in capsys.readouterr().out.splitlines() if "_aws" in line]
    assert len(lines) == 1
    assert lines[0]["ModelCalls"] == 1
    assert lines[0]["kind"] == "chat"
    assert lines[0]["_aws"]["CloudWatchMetrics"] == [
        {
            "Namespace": "Shop",
            "Dimensions": [[]],
            "Metrics": [{"Name": "ModelCalls", "Unit": "Count"}],
        }
    ]


def test_counts_nothing_off_lambda(capsys, monkeypatch):
    monkeypatch.delenv("AWS_LAMBDA_FUNCTION_NAME", raising=False)
    record_model_call("chat")
    assert capsys.readouterr().out == ""


# --- the pause handler ------------------------------------------------------------------


class Recorder:
    def __init__(self):
        self.calls = []

    def __getattr__(self, name):
        return lambda **kwargs: self.calls.append((name, kwargs))


@pytest.fixture
def lambda_env(monkeypatch):
    monkeypatch.setenv("SETTINGS_PARAMETER_PATH", "/agentic-barbershop")
    monkeypatch.setenv("API_FUNCTION_NAME", "Shop-prod-Api")


def alarm(state):
    return {
        "source": "aws.cloudwatch",
        "alarmData": {"alarmName": "Shop-prod-ModelCallsPerHour", "state": {"value": state}},
    }


def test_an_alarm_pauses_ai_and_reloads_the_api(lambda_env):
    ssm, lam = Recorder(), Recorder()

    assert pause_ai_handler(alarm("ALARM"), ssm=ssm, lambda_client=lam) == {"paused": True}

    assert ssm.calls == [
        (
            "put_parameter",
            {
                "Name": "/agentic-barbershop/AI_PAUSED",
                "Value": "true",
                "Type": "String",
                "Overwrite": True,
            },
        )
    ]
    [(name, kwargs)] = lam.calls
    assert name == "update_function_configuration"
    assert kwargs["FunctionName"] == "Shop-prod-Api"
    assert kwargs["Description"].startswith("AI paused by Shop-prod-ModelCallsPerHour at ")


def test_an_alarm_settling_back_to_ok_changes_nothing(lambda_env):
    ssm, lam = Recorder(), Recorder()
    assert pause_ai_handler(alarm("OK"), ssm=ssm, lambda_client=lam) == {"paused": False}
    assert ssm.calls == [] and lam.calls == []


def test_reads_the_pause_from_settings(monkeypatch):
    from agent_service.settings import Settings

    assert Settings(_env_file=None).ai_paused is False
    assert Settings(_env_file=None, ai_paused="true").ai_paused is True
