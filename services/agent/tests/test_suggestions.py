import pytest
from fastapi.testclient import TestClient

from agent_service.agents.suggestions import Turn, suggest_replies
from agent_service.app import create_app

TURNS = [
    {"who": "client", "text": "Can I get a cut Thursday?"},
    {"who": "desk", "text": "Thursday has 12:00, 2:30 and 5:00 PM open. Which works?"},
]


def test_suggests_short_replies_from_the_latest_turns(scripted_model):
    model = scripted_model(
        [
            {
                "tool": "Suggestions",
                "input": {
                    "suggestions": [
                        '"2:30 PM works"',
                        "2:30 pm works",  # same again
                        "Anything earlier in the day, maybe tomorrow morning or the day after?",
                        "12:00 works",
                        "5:00 PM works",
                    ]
                },
            }
        ]
    )
    turns = [Turn(who="client", text=f"older {i}") for i in range(5)] + [Turn(**t) for t in TURNS]
    assert suggest_replies(model, turns) == ["2:30 PM works", "12:00 works", "5:00 PM works"]
    # Only the latest six turns go to the model.
    shown = model.requests[0]["content"][0]["text"]
    assert "older 0" not in shown and "client: older 1" in shown
    assert "desk: Thursday has 12:00, 2:30 and 5:00 PM open." in shown


@pytest.fixture
def client(scripted_model):
    def make(steps):
        return TestClient(create_app(suggestions_model=scripted_model(steps)))

    return make


def test_suggestions_endpoint(client):
    steps = [{"tool": "Suggestions", "input": {"suggestions": ["2:30 PM works"]}}]
    response = client(steps).post("/chat/suggestions", json={"turns": TURNS})
    assert response.status_code == 200
    assert response.json() == {"suggestions": ["2:30 PM works"]}


@pytest.mark.parametrize(
    "turns",
    [
        [],
        [{"who": "client", "text": "hi"}] * 7,  # more than the latest six
        [{"who": "barber", "text": "hi"}],
        [{"who": "client", "text": ""}],
    ],
)
def test_suggestions_endpoint_rejects_bad_turns(client, turns):
    assert client([]).post("/chat/suggestions", json={"turns": turns}).status_code == 422


def test_suggestions_endpoint_says_so_when_the_model_fails(client):
    response = client([]).post("/chat/suggestions", json={"turns": TURNS})
    assert response.status_code == 502
