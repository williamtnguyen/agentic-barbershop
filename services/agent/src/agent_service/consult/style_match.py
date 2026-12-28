"""Rank cuts from the catalog for a face, hair and preferences.

1. Goals: each way the face leans away from balanced becomes a weighted goal on one of
   the catalog's dimensions, citing the principle behind it (docs/consult/PRINCIPLES.md).
   A long face wants less height and more side width (P3); a broad forehead over a narrow
   jaw wants weight moved down (P6). An average face has no strong goals, so most cuts
   score about the same (P1).
2. Score: for each base cut with each side treatment it allows, sum goal weight x effect,
   plus a small versatility prior that breaks ties for balanced faces. The sides count at
   half weight: the top decides which style suits a face, the sides only which fade or
   taper goes with it. (At full weight a high fade earned a buzz cut nearly the score of
   a pompadour on a round face.) Cuts the client's
   hair texture won't hold are left out (P13); when the texture isn't known yet, so are
   cuts made only for curly or coily hair. Penalties for fine or thinning hair under a
   cut that needs density (P11), a hairline it would expose (P10), and more upkeep or a
   different length than the client wants (P12, P15). When the photo gives the current
   length on top, a cut that needs months of growth first ranks a little lower.
3. Keep the best side treatment per base cut, rank, and attach the reasons. Statement
   cuts come after every everyday cut unless the client asked for something bold (P15).

Deterministic, so the same profile always gets the same ranking; the consultation agent
personalizes the top few.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, Field

from agent_service.consult.catalog import (
    BASE_CUTS,
    BEARDS,
    SIDES_BY_ID,
    BaseCut,
    Beard,
    Dimension,
    SideTreatment,
    Texture,
)
from agent_service.consult.face_profile import FaceMeasurements, lean

Density = Literal["fine", "medium", "thick"]


class Hair(BaseModel):
    """What's known about the client's hair, from the photo or their answers."""

    texture: Texture | None = None
    density: Density | None = None
    thinning: bool = False
    # Current length on top, from the photo. Decides which cuts are possible today.
    current_top_inches: float | None = Field(default=None, ge=0, le=24)


class Preferences(BaseModel):
    top_length: Literal["very short", "short", "medium", "long"] | None = None
    maintenance: Literal["low", "medium", "high"] | None = None
    jaw: Literal["soften", "emphasize"] = "soften"
    beard: Literal["yes", "no", "maybe"] = "maybe"
    # Classic keeps to everyday cuts; bold opens up statement cuts (mohawk, shag, mullet...).
    look: Literal["classic", "bold"] | None = None


@dataclass(frozen=True)
class Goal:
    dimension: Dimension
    weight: float  # + wants more of the dimension, - wants less
    principle: str
    reason: str


class Reason(BaseModel):
    principle: str
    text: str


class BarberNotes(BaseModel):
    """The technical spec for the barber: lengths, clipper guards, where the fade sits."""

    top: str
    sides: str
    beard: str | None = None


SideKind = Literal["scissor", "even", "taper", "fade", "undercut"]


class SideOption(BaseModel):
    """One way to cut the sides of a pick, for the client to choose while building it."""

    id: str
    name: str
    kind: SideKind
    level: Literal["low", "mid", "high", "drop", "burst"] | None
    weeks_between_cuts: int
    ask_for: str
    barber_notes: str
    recommended: bool
    # Why the recommended one suits this face, in a few words; None for the others.
    why: str | None = None


class BeardOption(BaseModel):
    id: str
    name: str
    ask_for: str
    barber_notes: str
    recommended: bool


def side_kind(side_id: str) -> tuple[SideKind, str | None]:
    """ "mid_fade" -> ("fade", "mid"); "scissor" -> ("scissor", None)."""
    if side_id in ("scissor", "even", "undercut"):
        return side_id, None  # type: ignore[return-value]
    level, _, kind = side_id.partition("_")
    return kind, level  # type: ignore[return-value]


class Recommendation(BaseModel):
    cut_id: str
    cut: str
    sides_id: str
    sides: str
    beard_id: str | None
    beard: str | None
    score: float
    weeks_between_cuts: int
    # A statement cut (P15): shown as the bold option unless the client asked for bold.
    statement: bool = False
    # Months to grow the top out first: 0 means it can be cut today; None means the current
    # length isn't known.
    months_to_grow: int | None = None
    # Plain words the client can say in the chair: for the whole pick, and for the top alone
    # (to go with the sides and beard the client builds).
    ask_for: str
    cut_ask_for: str = ""
    barber_notes: BarberNotes
    reasons: list[Reason]
    cautions: list[str]
    # Every way this cut's sides can go, the recommended one marked, in catalog order; and
    # beards, when the client is open to one. For building the cut (consult page).
    side_options: list[SideOption] = Field(default_factory=list)
    beard_options: list[BeardOption] = Field(default_factory=list)


# Leanings weaker than this aren't acted on. It's subtracted rather than used as a cutoff,
# so a goal fades in smoothly and a face near the edge doesn't flip between rankings.
MIN_GOAL = 0.15


def _pos(x: float) -> float:
    return max(0.0, x)


def goals_for(m: FaceMeasurements, prefs: Preferences | None = None) -> list[Goal]:
    prefs = prefs or Preferences()
    length = lean(m.length_to_cheek_width, "length")
    long_, short = _pos(length), _pos(-length)
    forehead = lean(m.forehead_to_cheek_width, "forehead")
    broad_forehead, narrow_forehead = _pos(forehead), _pos(-forehead)
    jaw = lean(m.jaw_to_cheek_width, "jaw_width")
    wide_jaw, narrow_jaw = _pos(jaw), _pos(-jaw)
    angle = lean(m.jaw_angle_deg, "jaw_angle")
    angular, rounded = _pos(-angle), _pos(angle)

    goals: list[Goal] = []

    def want(dimension: Dimension, weight: float, principle: str, reason: str) -> None:
        strength = abs(weight) - MIN_GOAL
        if strength > 0:
            goals.append(
                Goal(dimension, round(math.copysign(strength, weight), 3), principle, reason)
            )

    # P3 / P4: length.
    want("height", -long_, "P3", "your face is on the long side, so height would lengthen it")
    want("side_width", 0.8 * long_, "P3", "a little width at the sides balances a longer face")
    want("forehead_cover", 0.6 * long_, "P9", "covering some forehead shortens a longer face")
    want("chin_length", -0.6 * long_, "P3", "extra length at the chin would lengthen it further")
    round_ = min(short, max(rounded, 0.5 * short))
    want("height", short, "P4", "your face is on the short side, so height lengthens it")
    want("side_width", -0.8 * short, "P4", "close sides keep a shorter face from reading wide")
    want("softness", -0.5 * round_, "P4", "some sharper lines add angles to a rounder face")
    want("chin_length", 0.6 * short, "P4", "length at the chin lengthens a shorter face")
    want("forehead_cover", -0.6 * short, "P9", "a heavy fringe would shorten a shorter face")

    # P5: angular jaw, soften or emphasize.
    if prefs.jaw == "emphasize":
        want("softness", -0.6 * angular, "P5", "sharp lines show off your angular jaw")
        want("jaw_fullness", -0.6 * angular, "P5", "a heavy beard would hide the jaw line")
    else:
        want("softness", 0.6 * angular, "P5", "softer shapes ease an angular jaw")
    want(
        "side_width",
        -0.6 * min(wide_jaw, angular),
        "P5",
        "bulk at the sides would widen a square face",
    )

    # P6: broad forehead over a narrow jaw.
    heart = min(broad_forehead, narrow_jaw)
    want(
        "side_width", -0.25 * heart, "P6", "width at the temples would widen your forehead further"
    )
    want("softness", 0.4 * heart, "P6", "a softer outline eases the step from forehead to chin")
    want("forehead_cover", 0.5 * heart, "P6", "a fringe tones down a broad forehead")
    want("jaw_fullness", 0.8 * heart, "P6", "fullness toward the jaw balances a narrower chin")

    # P7: cheekbones widest.
    diamond = min(narrow_forehead, narrow_jaw)
    want("side_width", 0.6 * diamond, "P7", "some width at the temples balances your cheekbones")
    want("forehead_cover", 0.6 * diamond, "P7", "a fringe widens a narrower forehead")
    want("jaw_fullness", 0.6 * diamond, "P7", "fullness at the chin balances your cheekbones")
    want("chin_length", -0.8 * diamond, "P7", "extra chin length would sharpen the diamond shape")

    # P8: jaw widest.
    pear = min(narrow_forehead, wide_jaw)
    want("side_width", 0.6 * pear, "P8", "width higher up balances a wider jaw")
    want("height", 0.4 * pear, "P8", "volume on top balances a wider jaw")
    want("jaw_fullness", -0.8 * pear, "P8", "bulk at the jaw would widen it further")

    # P10: hairline.
    if m.hairline is not None:
        high = _pos(lean(m.hairline.upper_third_of_face, "hairline_height"))
        receding = _pos(lean(m.hairline.temple_recession, "recession"))
        want(
            "forehead_cover",
            max(high, receding),
            "P10",
            "bringing hair forward softens a higher or receding hairline",
        )

    return goals


# How much the sides count next to the top (see the module docstring).
SIDE_WEIGHT = 0.5


def _effect(dimension: Dimension, *items: BaseCut | SideTreatment | Beard) -> float:
    return sum(
        item.effects.get(dimension, 0.0) * (SIDE_WEIGHT if isinstance(item, SideTreatment) else 1)
        for item in items
    )


def _hairline_exposure_penalty(m: FaceMeasurements) -> float:
    if m.hairline is None:
        return 0.0
    high = _pos(lean(m.hairline.upper_third_of_face, "hairline_height"))
    receding = _pos(lean(m.hairline.temple_recession, "recession"))
    return max(high, receding)


INCHES_PER_MONTH = 0.5  # how fast hair grows, roughly


def months_to_grow(cut: BaseCut, hair: Hair) -> int | None:
    if hair.current_top_inches is None:
        return None
    short_by = cut.min_top_inches - hair.current_top_inches
    return max(0, math.ceil(round(short_by / INCHES_PER_MONTH, 6)))


def _penalties(
    cut: BaseCut, side: SideTreatment, m: FaceMeasurements, hair: Hair, prefs: Preferences
) -> tuple[float, list[str]]:
    penalty, cautions = 0.0, []
    if cut.needs_density and (hair.density == "fine" or hair.thinning):
        penalty += 1.0
        cautions.append("needs thicker hair to hold its shape (P11)")
    hairline = _hairline_exposure_penalty(m)
    if cut.top in ("very short", "short"):
        # Short tops make a receding or high hairline less noticeable (P10, P11).
        penalty -= 0.8 * hairline
    exposure = hairline * cut.exposes_hairline
    if exposure >= 0.2:
        penalty += 1.5 * exposure
        cautions.append("pulls hair off the forehead, which shows the hairline more (P10)")
    if prefs.maintenance == "low" and side.weeks_between_cuts < 4:
        penalty += 2.0 * (4 - side.weeks_between_cuts)
    if cut.statement:
        penalty += {"classic": 1.0, "bold": 0.0, None: 0.6}[prefs.look]
    # A cut available today beats one months away; a long wait counts, but doesn't rule it out.
    penalty += 0.15 * (months_to_grow(cut, hair) or 0)
    if prefs.top_length and prefs.top_length != cut.top:
        order = ["very short", "short", "medium", "long"]
        penalty += 0.4 * abs(order.index(prefs.top_length) - order.index(cut.top))
    return penalty, cautions


def _why(goals: list[Goal], item: SideTreatment | Beard) -> str | None:
    """The reason the item's own effects help this face most, if any do."""
    helps = [(g.weight * _effect(g.dimension, item), g) for g in goals]
    best = max(helps, key=lambda pair: pair[0], default=(0.0, None))
    return best[1].reason if best[1] is not None and best[0] > 0.1 else None


def _best_beard(goals: list[Goal], prefs: Preferences) -> Beard | None:
    if prefs.beard == "no":
        return None
    beard_dims = {"jaw_fullness", "chin_length"}
    if not any(g.dimension in beard_dims for g in goals):
        return None
    # A beard's outline counts too: rounded to soften a jaw, squared to add angles (P5).
    relevant = [g for g in goals if g.dimension in beard_dims | {"softness"}]
    scored = [(sum(g.weight * _effect(g.dimension, b) for g in relevant), b) for b in BEARDS]
    score, beard = max(scored, key=lambda pair: pair[0])
    return beard if score > 0.1 and beard.id != "clean" else None


def _bold_last(by_score: list, cuts: Sequence[BaseCut], prefs: Preferences) -> list:
    """Statement cuts are a choice the client makes on purpose (P15). A client who wants
    something bold gets them on merit; one who wants classic cuts doesn't get them; one who
    hasn't said gets everyday cuts first and at most one statement cut after the top three,
    as the bold option."""
    if prefs.look == "bold":
        return by_score
    statement = {c.id for c in cuts if c.statement}
    everyday = [kv for kv in by_score if kv[0] not in statement]
    bold = [kv for kv in by_score if kv[0] in statement]
    if prefs.look == "classic":
        return everyday + bold
    rest = sorted(everyday[3:] + bold[:1], key=lambda kv: (-kv[1][0], kv[0]))
    return everyday[:3] + rest + bold[1:]


def recommend(
    m: FaceMeasurements,
    hair: Hair | None = None,
    prefs: Preferences | None = None,
    limit: int = 5,
    cuts: Sequence[BaseCut] = BASE_CUTS,
) -> list[Recommendation]:
    """`cuts` is the catalog to pick from: the shop's (style_catalog.active_cuts) when
    serving the consult, the built-in one otherwise."""
    hair, prefs = hair or Hair(), prefs or Preferences()
    goals = goals_for(m, prefs)
    beard = _best_beard(goals, prefs)
    beard_options = (
        []
        if prefs.beard == "no"
        else [
            BeardOption(
                id=b.id,
                name="No beard" if b.id == "clean" else b.name,
                ask_for=b.ask_for,
                barber_notes=b.barber_notes,
                recommended=b.id == (beard.id if beard else "clean"),
            )
            for b in BEARDS
        ]
    )
    hair_goals = [g for g in goals if g.dimension not in {"jaw_fullness", "chin_length"}]

    best: dict[str, tuple[float, SideTreatment, list[str]]] = {}
    for cut in cuts:
        if hair.texture is not None and hair.texture not in cut.textures:
            continue  # won't hold in this hair (P13)
        if hair.texture is None and not cut.textures & {"straight", "wavy"}:
            continue  # made for curly or coily hair only; wait until we know the texture
        for side_id in cut.sides:
            side = SIDES_BY_ID[side_id]
            fit = sum(g.weight * _effect(g.dimension, cut, side) for g in goals)
            penalty, cautions = _penalties(cut, side, m, hair, prefs)
            score = fit + cut.versatility - penalty
            if cut.id not in best or score > best[cut.id][0]:
                best[cut.id] = (score, side, cautions)

    ranked = _bold_last(sorted(best.items(), key=lambda kv: (-kv[1][0], kv[0])), cuts, prefs)
    ranked = ranked[:limit]
    by_id = {c.id: c for c in cuts}
    out = []
    for cut_id, (score, side, cautions) in ranked:
        cut = by_id[cut_id]
        contributions = sorted(
            (
                (g.weight * _effect(g.dimension, cut, side), g)
                for g in hair_goals
                if g.weight * _effect(g.dimension, cut, side) > 0.1
            ),
            key=lambda pair: -pair[0],
        )
        reasons, seen = [], set()
        for _, g in contributions:
            if g.reason not in seen:
                seen.add(g.reason)
                reasons.append(Reason(principle=g.principle, text=g.reason))
        out.append(
            Recommendation(
                cut_id=cut.id,
                cut=cut.name,
                sides_id=side.id,
                sides=side.name,
                beard_id=beard.id if beard else None,
                beard=beard.name if beard else None,
                score=round(score, 3),
                weeks_between_cuts=side.weeks_between_cuts,
                statement=cut.statement,
                months_to_grow=months_to_grow(cut, hair),
                cut_ask_for=cut.ask_for,
                ask_for=f"{cut.ask_for} {side.ask_for}"
                + (f" Beard: {beard.ask_for}" if beard else ""),
                barber_notes=BarberNotes(
                    top=cut.barber_notes,
                    sides=side.barber_notes,
                    beard=beard.barber_notes if beard else None,
                ),
                reasons=reasons[:3],
                cautions=cautions,
                side_options=[
                    SideOption(
                        id=option.id,
                        name=option.name,
                        kind=side_kind(option.id)[0],
                        level=side_kind(option.id)[1],  # type: ignore[arg-type]
                        weeks_between_cuts=option.weeks_between_cuts,
                        ask_for=option.ask_for,
                        barber_notes=option.barber_notes,
                        recommended=option.id == side.id,
                        why=_why(hair_goals, option) if option.id == side.id else None,
                    )
                    for option in (SIDES_BY_ID[i] for i in cut.sides)
                ],
                beard_options=beard_options,
            )
        )
    return out
