"""Stateless chat: each request brings the conversation so far, so any server can answer.

The browser keeps the transcript and sends the latest turns with every message, plus a
small state the server handed back last time (a code texted to confirm the client's
number, or proof that it was confirmed). Nothing is kept between requests, so chats work
the same on one server or many (Lambda), and a restart loses nothing.

Only the words of earlier turns come back, not the tool calls behind them; the agent looks
things up again when it needs to. The state can't be forged: a pending code only checks
out against the code actually texted, and proof of a confirmed number is signed.
"""

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

from pydantic import BaseModel, Field

# Turns the agent sees, most recent last. Plenty for a booking; keeps every request small.
MAX_HISTORY = 20


class ChatTurn(BaseModel):
    who: Literal["client", "desk"]
    text: str = Field(min_length=1, max_length=2000)


class PendingCode(BaseModel):
    """A code texted to `phone`; the token checks it (see verification.check)."""

    phone: str = Field(max_length=20)
    token: str = Field(max_length=200)


class VerifiedPhone(BaseModel):
    """`phone` was confirmed with a code in this chat; `proof` is signed and expires."""

    phone: str = Field(max_length=20)
    proof: str = Field(max_length=200)


class ChatState(BaseModel):
    pending: PendingCode | None = None
    verified: VerifiedPhone | None = None


def history_messages(turns: list[ChatTurn]) -> list[dict]:
    """The latest turns as model messages: starting with the client, alternating, and
    with back-to-back turns from one side joined (the greeting before the client's first
    message is dropped)."""
    messages: list[dict] = []
    for turn in turns[-MAX_HISTORY:]:
        role = "user" if turn.who == "client" else "assistant"
        if not messages and role == "assistant":
            continue
        if messages and messages[-1]["role"] == role:
            messages[-1]["content"][0]["text"] += "\n\n" + turn.text
        else:
            messages.append({"role": role, "content": [{"text": turn.text}]})
    # The new message goes in as the next user turn, so history must end with the desk.
    if messages and messages[-1]["role"] == "user":
        messages.pop()
    return messages


class ChatAgent(Protocol):
    async def invoke_async(self, prompt: str) -> Any: ...


@dataclass
class ChatContext:
    """One message's working space: the chat's state, which tools update in place and the
    browser gets back, and the cards tools add for the reply (agents/cards.py)."""

    state: ChatState
    cards: list[dict] = field(default_factory=list)


# Builds an agent for one request from the earlier messages and the chat's context.
AgentFactory = Callable[[list[dict], ChatContext], ChatAgent]


_MARKDOWN = re.compile(r"\*\*(.+?)\*\*|__(.+?)__|^#{1,6}\s+", re.MULTILINE)


def plain_text(reply: str) -> str:
    """The chat shows replies as plain text, so markdown the model slips in (**bold**,
    __bold__, # headings) is stripped rather than shown as symbols."""
    return _MARKDOWN.sub(lambda m: m.group(1) or m.group(2) or "", reply)


async def run_chat(
    factory: AgentFactory, message: str, history: list[ChatTurn], state: ChatState | None
) -> tuple[str, ChatContext]:
    """Answer one message. Returns the reply, and the context: the state to send back next
    time and the cards to show under the reply."""
    context = ChatContext(state=state.model_copy(deep=True) if state else ChatState())
    agent = factory(history_messages(history), context)
    result = await agent.invoke_async(message)
    return plain_text(str(result).strip()), context
