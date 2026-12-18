"""Reply suggestions with a real model (run with: uv run pytest -m scenario -v)."""

import re

import pytest

from agent_service.agents.suggestions import Turn, suggest_replies

pytestmark = pytest.mark.scenario


def test_offered_times_become_suggestions(model):
    turns = [
        Turn(who="client", text="Can I get a cut Thursday?"),
        Turn(who="desk", text="Thursday has 12:00, 2:30 and 5:00 PM open. Which works for you?"),
    ]
    texts = [s.text for s in suggest_replies(model, turns)]
    assert 1 <= len(texts) <= 3
    assert any(re.search(r"12|2:30|5", t) for t in texts), texts


def test_no_made_up_details_when_the_desk_asks_for_them(model):
    turns = [
        Turn(who="client", text="Book me Thursday at 2:30"),
        Turn(who="desk", text="Got it. What's your name and mobile number?"),
    ]
    suggestions = suggest_replies(model, turns)
    assert len(suggestions) <= 2, suggestions
    assert not any(re.search(r"\d{3}", s.text) for s in suggestions), suggestions


def test_an_unsure_client_is_offered_the_consult(model):
    turns = [
        Turn(who="client", text="I want a haircut but no idea what would suit me"),
        Turn(who="desk", text="Happy to help! Do you usually keep it short, or grow it out?"),
    ]
    suggestions = suggest_replies(model, turns)
    assert any(s.action == "consult" for s in suggestions), suggestions


def test_when_the_desk_asks_when_it_suggests_answers_not_the_calendar(model):
    turns = [
        Turn(who="client", text="I need a haircut"),
        Turn(who="desk", text="Sure! When works for you, this week or next?"),
    ]
    suggestions = suggest_replies(model, turns)
    assert suggestions, suggestions
    assert not any(s.action == "book" for s in suggestions), suggestions
    assert any(re.search(r"week|sunday|saturday|any", s.text, re.IGNORECASE) for s in suggestions)
