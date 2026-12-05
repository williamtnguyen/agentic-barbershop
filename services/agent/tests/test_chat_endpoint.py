import asyncio

import pytest
from fastapi.testclient import TestClient

from agent_service.app import create_app
from agent_service.chat_session import MAX_HISTORY, ChatTurn, history_messages


class EchoAgent:
    """Stands in for a model-backed agent: says what it was given."""

    def __init__(self, messages, context):
        self.messages = messages
        self.state = context.state

    async def invoke_async(self, prompt):
        await asyncio.sleep(0)
        return f"  heard {prompt} after {len(self.messages)} earlier messages  "


class FailingAgent(EchoAgent):
    async def invoke_async(self, prompt):
        raise RuntimeError("model is down")


@pytest.fixture
def agents():
    return []


@pytest.fixture
def client(agents):
    def factory(messages, context):
        agent = EchoAgent(messages, context)
        agents.append(agent)
        return agent

    return TestClient(create_app(factory))


def test_a_reply_and_the_state_to_send_back(client):
    response = client.post("/chat", json={"message": "hi"})

    assert response.status_code == 200
    assert response.json() == {
        "reply": "heard hi after 0 earlier messages",
        "state": {"pending": None, "verified": None},
        "cards": [],
    }


def test_each_message_brings_its_own_history_and_state(client, agents):
    # No server memory: a fresh agent per message, built from what the browser sent.
    history = [
        {"who": "desk", "text": "How can we help?"},  # the greeting, before the client spoke
        {"who": "client", "text": "need a cut"},
        {"who": "desk", "text": "Which day?"},
    ]
    state = {"pending": {"phone": "+14085550123", "token": "1.sig"}, "verified": None}
    reply = client.post("/chat", json={"message": "saturday?", "history": history, "state": state})

    assert reply.json()["reply"] == "heard saturday? after 2 earlier messages"
    assert agents[0].messages == [
        {"role": "user", "content": [{"text": "need a cut"}]},
        {"role": "assistant", "content": [{"text": "Which day?"}]},
    ]
    assert agents[0].state.pending.phone == "+14085550123"
    assert reply.json()["state"]["pending"]["token"] == "1.sig"


def test_web_chat_never_trusts_a_typed_phone_number(client):
    # Anyone can call /chat, so a phone in the request is ignored: the factory has no way
    # to receive it, and the agent treats the caller as unknown.
    response = client.post("/chat", json={"message": "hi", "phone": "4085550123"})
    assert response.status_code == 200


@pytest.mark.parametrize(
    "payload",
    [
        {"message": ""},
        {"message": "   "},
        {"message": "x" * 2001},
        {"message": "hi", "history": [{"who": "barber", "text": "hey"}]},
        {"message": "hi", "history": [{"who": "client", "text": ""}]},
        {"message": "hi", "history": [{"who": "client", "text": "a"}] * 61},
        {"message": "hi", "state": {"pending": {"phone": "+1", "token": "x" * 201}}},
    ],
)
def test_bad_requests_are_rejected(client, payload):
    assert client.post("/chat", json=payload).status_code == 422


def test_agent_failure_returns_502():
    client = TestClient(create_app(FailingAgent))
    response = client.post("/chat", json={"message": "hi"})
    assert response.status_code == 502


# --- history ------------------------------------------------------------------


def turns(*pairs):
    return [ChatTurn(who=who, text=text) for who, text in pairs]


def test_history_starts_with_the_client_and_alternates():
    messages = history_messages(
        turns(
            ("desk", "Hi!"),
            ("client", "cut please"),
            ("client", "on saturday"),
            ("desk", "10 or 2?"),
        )
    )
    assert [m["role"] for m in messages] == ["user", "assistant"]
    assert messages[0]["content"][0]["text"] == "cut please\n\non saturday"


def test_history_ending_with_the_client_drops_that_turn():
    # A message with no reply (it failed) is sent again as the new message.
    messages = history_messages(turns(("client", "a"), ("desk", "b"), ("client", "c")))
    assert [m["content"][0]["text"] for m in messages] == ["a", "b"]


def test_only_the_latest_turns_are_kept():
    many = turns(*[("client" if i % 2 == 0 else "desk", f"t{i}") for i in range(50)])
    messages = history_messages(many)
    assert len(messages) <= MAX_HISTORY
    assert messages[-1]["content"][0]["text"] == "t49"


def test_health_needs_no_model_or_square_config():
    response = TestClient(create_app()).get("/health")
    assert response.status_code == 200


def test_markdown_in_a_reply_is_shown_as_plain_text():
    from agent_service.chat_session import plain_text

    assert plain_text("**Full Service** $40\n## Times\n__noon__ or 2:30, 3 * 2") == (
        "Full Service $40\nTimes\nnoon or 2:30, 3 * 2"
    )
