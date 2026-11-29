"""Shared setup for real-model scenarios (run with: uv run pytest -m scenario -v)."""

import pytest

from agent_service.settings import get_settings
from agent_service.wiring import build_model


@pytest.fixture(scope="session")
def model():
    settings = get_settings()
    try:
        built = build_model(settings)
    except ValueError as error:
        pytest.skip(str(error))
    if settings.model_provider == "bedrock":
        import boto3

        if boto3.Session().get_credentials() is None:
            pytest.skip("no AWS credentials for Bedrock")
    return built


class Chat:
    def __init__(self, agent):
        self.agent = agent
        self.transcript: list[str] = []

    def say(self, text: str) -> str:
        reply = str(self.agent(text)).strip()
        self.transcript += [f"client: {text}", f"desk:   {reply}"]
        return reply

    def tool_calls(self, name: str) -> list[dict]:
        calls = []
        for message in self.agent.messages:
            for block in message["content"]:
                use = block.get("toolUse")
                if use and use["name"] == name:
                    calls.append(use["input"])
        return calls

    def __str__(self) -> str:
        return "\n".join(self.transcript)


@pytest.fixture
def chat_with():
    """chat_with(agent) -> Chat, a transcript-keeping wrapper for asserts."""
    return Chat
