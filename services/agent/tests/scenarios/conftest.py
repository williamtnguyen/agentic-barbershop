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
        # Scenarios only run when asked for (-m scenario), so no model is a failure to
        # see, not a quiet skip.
        pytest.fail(f"can't reach the model: {error}", pytrace=False)
    if settings.model_provider == "bedrock":
        import boto3

        # The same profile the app uses (AWS_PROFILE in .env), not just the default one.
        session = boto3.Session(profile_name=settings.aws_profile or None)
        if session.get_credentials() is None:
            profile = settings.aws_profile or "default"
            pytest.fail(
                f"no AWS credentials for Bedrock (profile {profile}); "
                "sign in with `aws sso login --sso-session shop --use-device-code`",
                pytrace=False,
            )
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

    # pytest shows an assert's message with repr(): make that the transcript, with the
    # tools called, so a failure says what the agent did.
    def __repr__(self) -> str:
        tools = []
        for message in self.agent.messages:
            for block in message["content"]:
                if use := block.get("toolUse"):
                    tools.append(f"  tool {use['name']}({use['input']})")
                if result := block.get("toolResult"):
                    text = str(result.get("content"))[:300]
                    tools.append(f"    -> {text}")
        return "\n".join(["", *self.transcript, "tools:", *tools])


@pytest.fixture
def chat_with():
    """chat_with(agent) -> Chat, a transcript-keeping wrapper for asserts."""
    return Chat
