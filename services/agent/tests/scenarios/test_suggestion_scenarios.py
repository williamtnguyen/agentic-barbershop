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
    suggestions = suggest_replies(model, turns)
    assert 1 <= len(suggestions) <= 3
    assert any(re.search(r"12|2:30|5", s) for s in suggestions), suggestions
    assert all(len(s) <= 60 for s in suggestions)
