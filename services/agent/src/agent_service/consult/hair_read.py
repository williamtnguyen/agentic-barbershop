"""Read the client's hair from one photo, with Claude.

The face scan measures face shape on the device; a photo adds what landmarks can't see:
hair type, thickness, thinning, how long it is on top now, and any beard. The answers
pre-fill the consult's hair questions (the client can change them) and feed the same
scoring as typed answers. The photo is used for this one request and never stored.
"""

from typing import TYPE_CHECKING, Literal

from pydantic import BaseModel, Field

from agent_service.consult.catalog import Texture
from agent_service.consult.style_match import Density

if TYPE_CHECKING:
    from strands.models import Model

SYSTEM_PROMPT = """\
You help a barber prepare for a consultation. You get one photo of a client taken by \
their phone's front camera, and you report what you can see of their hair.

Report only what the photo shows clearly. When something isn't clear (a hat, poor \
light, hair pulled back, the top out of frame), leave that field empty rather than guess.

- texture: straight, wavy, curly or coily, from the hair's natural pattern.
- density: fine (thin strands, scalp shows through easily), medium or thick.
- thinning: true only for clear thinning on top or at the crown; a receding temple \
alone doesn't count.
- top_length_inches: about how long the hair on top is now, in inches; 0 for shaved.
- beard: none, stubble, short or full.
- note: one or two short sentences to the client about their hair, warm and plain, \
the way a good barber would say it. Hair only: face shape is measured separately. \
Never comment on looks, age, ethnicity, skin or weight, and don't name or describe \
the person.

If there's no person or no hair visible, leave every field empty and say so in the note."""


class HairRead(BaseModel):
    """What one photo shows of the client's hair. Empty fields mean "couldn't tell"."""

    texture: Texture | None = Field(default=None, description="Natural hair pattern.")
    density: Density | None = Field(default=None, description="Hair thickness overall.")
    thinning: bool = Field(default=False, description="Clear thinning on top or at the crown.")
    top_length_inches: float | None = Field(
        default=None, ge=0, le=24, description="Current length on top, in inches."
    )
    beard: Literal["none", "stubble", "short", "full"] | None = Field(
        default=None, description="Facial hair now."
    )
    note: str = Field(default="", max_length=400, description="One or two sentences to the client.")


def read_hair(model: "Model", photo: bytes) -> HairRead:
    """Ask the model what the photo shows. `photo` is a JPEG."""
    from strands import Agent  # loaded on first use (see app.py)

    agent = Agent(model=model, system_prompt=SYSTEM_PROMPT, tools=[], callback_handler=None)
    result = agent(
        [
            {"text": "Here's the client's photo. What can you see of their hair?"},
            {"image": {"format": "jpeg", "source": {"bytes": photo}}},
        ],
        structured_output_model=HairRead,
    )
    return result.structured_output
