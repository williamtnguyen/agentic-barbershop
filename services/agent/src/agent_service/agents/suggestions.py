"""Next best actions: short replies the client can tap after each front desk answer.

Runs as its own small model call after the reply arrives, so it never slows the reply
down. The app sends the latest turns, which keeps this stateless (any server can answer).
"""

from typing import Literal

from pydantic import BaseModel, Field
from strands import Agent
from strands.models import Model

MAX_TURNS = 6
MAX_SUGGESTIONS = 3
MAX_LENGTH = 60

SYSTEM_PROMPT = """\
You suggest what a client might tap next in a barbershop's chat with its front desk. \
Given the latest turns, write up to 3 short replies in the client's own voice, 2 to 6 \
words each.

Make them the most useful next steps:
- If the desk asked a question or offered options (times, days, services), answer it: \
offer the likeliest options word for word, like "2:30 PM works".
- Otherwise the natural follow-ups: book, check another day, ask the price, change or \
cancel a booking, ask about a cut.
- Never repeat what the client already said, and nothing the desk can't help with.
- No greetings, and thanks only when the conversation is wrapping up.

Return no suggestions when none would help."""


class Turn(BaseModel):
    who: Literal["client", "desk"]
    text: str = Field(min_length=1, max_length=2000)


class Suggestions(BaseModel):
    """Replies the client can tap next."""

    suggestions: list[str] = Field(default_factory=list, description="Up to 3 short replies.")


def _clean(suggestions: list[str]) -> list[str]:
    seen, out = set(), []
    for text in suggestions:
        text = text.strip().strip('"')
        if text and len(text) <= MAX_LENGTH and text.lower() not in seen:
            seen.add(text.lower())
            out.append(text)
    return out[:MAX_SUGGESTIONS]


def suggest_replies(model: Model, turns: list[Turn]) -> list[str]:
    transcript = "\n".join(f"{t.who}: {t.text}" for t in turns[-MAX_TURNS:])
    agent = Agent(model=model, system_prompt=SYSTEM_PROMPT, tools=[], callback_handler=None)
    result = agent(
        f"<conversation>\n{transcript}\n</conversation>", structured_output_model=Suggestions
    )
    return _clean(result.structured_output.suggestions)
