"""Next best actions: short replies the client can tap after each front desk answer.

Runs as its own small model call after the reply arrives, so it never slows the reply
down. The app sends the latest turns, which keeps this stateless (any server can answer).

A suggestion is either a reply the client sends, or an action that opens another part of
the app (the consult or the booking calendar). Suggestions never carry personal details:
the model is told not to, and anything that looks like a phone number, email or booking
reference is dropped here as well.
"""

import re
from typing import TYPE_CHECKING, Literal

from pydantic import BaseModel, Field

if TYPE_CHECKING:
    from strands.models import Model

MAX_TURNS = 6
MAX_SUGGESTIONS = 3
MAX_LENGTH = 60

SYSTEM_PROMPT = """\
You suggest what a client might tap next in a barbershop's chat with its front desk. \
Given the latest turns, write up to 3 short replies in the client's own voice, 2 to 6 \
words each.

Make them the most useful next steps:
- If the desk offered options (times, days, services), offer the likeliest ones word \
for word, like "2:30 PM works".
- If the desk asked when the client wants to come in, offer likely answers, like "This \
week", "Next week" or "Any time works".
- While the client is browsing or asking questions: the natural follow-ups, like \
checking another day, asking the price, or changing a booking.
- If the desk asked for personal details (name, phone number, email, booking \
reference), never suggest values for them: only the client knows those. Suggest at \
most one or two ways to change direction instead, such as "Show me the services", or \
none at all.
- Never repeat what the client already said, and nothing the desk can't help with.
- No greetings, and thanks only when the conversation is wrapping up.

Two suggestions can open another part of the app instead of sending a message:
- action "consult": the style consultation, which reads face shape and hair and picks \
cuts. Offer it (as "Help me pick a cut") when the client is unsure what cut to get.
- action "book": the booking calendar. Offer it (as "See the calendar") only when the \
client asks to look through times themselves. Never offer it while the desk is asking \
when they'd like to come in or offering times: the desk finds the times in the chat.
Leave action empty for an ordinary reply.

Return no suggestions when none would help."""


class Turn(BaseModel):
    who: Literal["client", "desk"]
    text: str = Field(min_length=1, max_length=2000)


class Suggestion(BaseModel):
    text: str = Field(description="What the pill says, in the client's voice.")
    action: Literal["consult", "book"] | None = Field(
        default=None, description="Open this part of the app instead of sending the text."
    )


class Suggestions(BaseModel):
    """Replies the client can tap next."""

    suggestions: list[Suggestion] = Field(
        default_factory=list, description="Up to 3 short suggestions."
    )


PERSONAL = [
    re.compile(r"\d[\d\s().-]{6,}\d"),  # phone numbers
    re.compile(r"\S+@\S+\.\w+"),  # emails
    re.compile(r"#?\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6}\b"),  # booking references
    re.compile(r"\bmy name is\b", re.IGNORECASE),
    re.compile(r"\b[Ii]'?m [A-Z][a-z]+ [A-Z][a-z]+"),  # "I'm Sam Lee"
]


def _personal(text: str) -> bool:
    return any(p.search(text) for p in PERSONAL)


def _clean(suggestions: list[Suggestion]) -> list[Suggestion]:
    seen, out = set(), []
    for item in suggestions:
        text = item.text.strip().strip('"')
        if not text or len(text) > MAX_LENGTH or text.lower() in seen or _personal(text):
            continue
        seen.add(text.lower())
        out.append(Suggestion(text=text, action=item.action))
    return out[:MAX_SUGGESTIONS]


def suggest_replies(model: "Model", turns: list[Turn]) -> list[Suggestion]:
    transcript = "\n".join(f"{t.who}: {t.text}" for t in turns[-MAX_TURNS:])
    from strands import Agent  # loaded on first use (see app.py)

    agent = Agent(model=model, system_prompt=SYSTEM_PROMPT, tools=[], callback_handler=None)
    result = agent(
        f"<conversation>\n{transcript}\n</conversation>", structured_output_model=Suggestions
    )
    return _clean(result.structured_output.suggestions)
