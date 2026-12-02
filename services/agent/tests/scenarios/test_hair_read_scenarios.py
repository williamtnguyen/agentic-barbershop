"""Hair reads with a real model (run with: uv run pytest -m scenario -v).

The repo can't hold a real client's photo, so these check the safe side: with no person
in the picture, the model says it can't tell instead of inventing hair. Try real reads
yourself in the Consult tab.
"""

from pathlib import Path

import pytest

from agent_service.consult.hair_read import read_hair

pytestmark = pytest.mark.scenario

NO_PERSON = Path(__file__).parents[1] / "consult_fixtures" / "no-person.jpg"


def test_no_person_no_guesses(model):
    read = read_hair(model, NO_PERSON.read_bytes())
    assert read.texture is None
    assert read.density is None
    assert read.top_length_inches is None
    assert not read.thinning
    assert read.note  # says why
