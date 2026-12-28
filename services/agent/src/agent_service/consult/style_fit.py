"""How well each cut suits each face shape, for showing on a style (the Gallery).

The consult ranks cuts for one measured face (style_match.recommend). This answers the
other way round: for one cut, which face shapes it suits. It scores the cut against a
typical face of each shape with the same goals and effects the consult uses, so the two
can't disagree, and turns the score into a level.

A level comes from how well the cut meets the face's goals, not from its place in a
ranking: a ranking also marks down statement cuts and upkeep, which says nothing about
whether a cut suits a face. An oval face has nothing to correct, so every cut suits it
(P1).

The table for the built-in catalog is in docs/consult/STYLE_FIT.md; regenerate it from
services/agent with `uv run python -m agent_service.consult.style_fit > <that file>`.
"""

import re
from collections.abc import Sequence
from functools import cache
from typing import Literal

from pydantic import BaseModel

from agent_service.consult.catalog import BASE_CUTS, SIDES_BY_ID, BaseCut
from agent_service.consult.face_profile import FaceMeasurements
from agent_service.consult.style_match import (
    Goal,
    Hair,
    Preferences,
    _effect,
    _penalties,
    goals_for,
    months_to_grow,
)

Shape = Literal["oval", "round", "square", "oblong", "heart", "diamond", "triangle"]
Fit = Literal["great", "good", "neutral", "avoid"]

# A typical face of each shape: clearly that shape, not an extreme one. The bands these
# fall in are face_profile.THRESHOLDS.
_EVERY_FACE = {
    "chin_to_jaw_width": 0.38,
    "temple_to_cheek_width": 0.9,
    "chin_length_to_face_length": 0.2,
    "lower_to_middle_third": 1.0,
}
_RATIOS = (
    "length_to_cheek_width",
    "forehead_to_cheek_width",
    "jaw_to_cheek_width",
    "jaw_angle_deg",
)
TYPICAL_FACES: dict[Shape, dict[str, float]] = {
    shape: dict(zip(_RATIOS, ratios, strict=True))
    for shape, ratios in {
        # face length, forehead and jaw width (each over cheekbone width), jaw angle
        "oval": (1.31, 0.76, 0.80, 134),
        "round": (1.12, 0.76, 0.82, 146),
        "square": (1.25, 0.80, 0.92, 122),
        "oblong": (1.55, 0.76, 0.80, 134),
        "heart": (1.30, 0.88, 0.68, 136),
        "diamond": (1.32, 0.64, 0.68, 134),
        "triangle": (1.30, 0.64, 0.92, 132),
    }.items()
}
SHAPES: tuple[Shape, ...] = tuple(TYPICAL_FACES)

# What a beard does (chin length, fullness at the jaw) isn't the haircut's job.
_BEARD_ONLY = {"chin_length"}


@cache
def _goals(shape: Shape) -> tuple[Goal, ...]:
    face = FaceMeasurements(**_EVERY_FACE, **TYPICAL_FACES[shape])
    return tuple(g for g in goals_for(face) if g.dimension not in _BEARD_ONLY)


def _fit(cut: BaseCut, goals: Sequence[Goal]) -> tuple[float, str]:
    """How well the cut, with its best sides for these goals, meets them; and those sides."""
    return max(
        (sum(g.weight * _effect(g.dimension, cut, SIDES_BY_ID[side]) for g in goals), side)
        for side in cut.sides
    )


def _score(cut: BaseCut, shape: Shape) -> float:
    return _fit(cut, _goals(shape))[0]


@cache
def _best(shape: Shape) -> float:
    """The best score any built-in cut gets for this face: what 'great' is measured against."""
    return max(_score(cut, shape) for cut in BASE_CUTS)


def _level(score: float, best: float) -> Fit:
    if best < 0.2:
        return "great"  # nothing to correct: anything goes (P1)
    if score >= 0.5 * best:
        return "great"
    if score >= 0.1 * best:
        return "good"
    if score > -0.25 * best:
        return "neutral"
    return "avoid"


def fit_by_shape(cut: BaseCut) -> dict[Shape, Fit]:
    """Which face shapes the cut suits. The goals per shape are worked out once; scoring one
    cut is a few dozen multiplications."""
    return {shape: _level(_score(cut, shape), _best(shape)) for shape in SHAPES}


LOWER: dict[Fit, Fit] = {"great": "good", "good": "neutral", "neutral": "avoid", "avoid": "avoid"}


class PersonalFit(BaseModel):
    """How well one cut suits one client: their measured face and what's known of their hair."""

    cut_id: str
    fit: Fit
    # Why it suits them, or what works against it: plain sentences from the principles.
    reasons: list[str]
    cautions: list[str]
    # False when their hair texture won't hold it (P13); True when it will or isn't known.
    holds: bool
    # Months to grow the top out first: 0 means it can be cut today; None, length unknown.
    months_to_grow: int | None
    # How much of what the face asks for the cut gives, against the best any built-in cut
    # gives (0-100): the same measure as the level, before cautions. 100 for every cut on a
    # face with nothing to correct.
    match: int = 100


def _match(score: float, best: float) -> int:
    if best < 0.2:
        return 100  # nothing to correct (P1), as in _level
    return max(0, min(100, round(100 * score / best)))


def _plain(text: str) -> str:
    return re.sub(r"\s*\(P\d+\)$", "", text)


def fit_for(
    cuts: Sequence[BaseCut], face: FaceMeasurements, hair: Hair, prefs: Preferences | None = None
) -> list[PersonalFit]:
    """How well each cut suits this client: the same goals and levels as fit_by_shape, for
    their own face (and their choice for an angular jaw); a level lower for a caution (thin
    hair under a cut that needs density, a hairline it would show), and not ideal if their
    hair won't hold it."""
    goals = tuple(g for g in goals_for(face, prefs) if g.dimension not in _BEARD_ONLY)
    best = max(_fit(cut, goals)[0] for cut in (*BASE_CUTS, *cuts))
    out = []
    for cut in cuts:
        score, side = _fit(cut, goals)
        level = _level(score, best)
        match = _match(score, best)
        helps = sorted(
            ((g.weight * _effect(g.dimension, cut, SIDES_BY_ID[side]), g.reason) for g in goals),
            reverse=True,
        )
        reasons = list(dict.fromkeys(r for v, r in helps if v > 0.1))[:2]
        if level == "avoid":
            reasons = list(dict.fromkeys(r for v, r in sorted(helps) if v < -0.1))[:2]
        _, cautions = _penalties(cut, SIDES_BY_ID[side], face, hair, Preferences())
        cautions = [_plain(c) for c in cautions]
        if cautions:
            level = LOWER[level]
        holds = hair.texture is None or hair.texture in cut.textures
        if not holds:
            level, reasons = "avoid", []  # the face doesn't matter if the hair won't hold it
            cautions.insert(0, f"won't hold in {hair.texture} hair")
        out.append(
            PersonalFit(
                cut_id=cut.id,
                fit=level,
                reasons=reasons,
                cautions=cautions,
                holds=holds,
                months_to_grow=months_to_grow(cut, hair),
                match=match,
            )
        )
    return out


class Ask(BaseModel):
    """One thing a face asks of a haircut, in a few words for a chip."""

    dimension: str
    label: str


# What each way of shaping the face is called, wanting more of it and wanting less.
_ASK_LABELS = {
    "height": ("Height on top", "Less height"),
    "side_width": ("Fuller sides", "Close sides"),
    "softness": ("Soft shapes", "Sharp lines"),
    "forehead_cover": ("A fringe", "Forehead clear"),
    "jaw_fullness": ("Fullness at the jaw", "Less bulk at the jaw"),
}
ASK_MIN = 0.15  # a goal weaker than this isn't worth a chip


def asks_for(face: FaceMeasurements, prefs: Preferences | None = None, limit: int = 4) -> list[Ask]:
    """What this face asks of a haircut, strongest first: the goals the picks are scored on
    (style_match.goals_for), summed per dimension. Empty for a face with nothing to correct."""
    totals: dict[str, float] = {}
    for g in goals_for(face, prefs):
        if g.dimension in _ASK_LABELS:
            totals[g.dimension] = totals.get(g.dimension, 0.0) + g.weight
    strongest = sorted(
        ((d, w) for d, w in totals.items() if abs(w) >= ASK_MIN), key=lambda dw: -abs(dw[1])
    )
    return [Ask(dimension=d, label=_ASK_LABELS[d][0 if w > 0 else 1]) for d, w in strongest[:limit]]


SYMBOL = {"great": "✓✓", "good": "✓", "neutral": "–", "avoid": "✗"}


def fit_table_markdown() -> str:
    """docs/consult/STYLE_FIT.md: every built-in cut against every face shape."""
    head = "| Style | " + " | ".join(s.capitalize() for s in SHAPES if s != "oval") + " |"
    rule = "|---" * len(SHAPES) + "|"
    rows = []
    for cut in BASE_CUTS:
        fit = fit_by_shape(cut)
        bold = " (bold)" if cut.statement else ""
        cells = " | ".join(SYMBOL[fit[s]] for s in SHAPES if s != "oval")
        rows.append(f"| {cut.name}{bold} | {cells} |")
    return f"""# Which face shapes each style suits

Generated from the consult's own rules by `agent_service/consult/style_fit.py`; don't edit
by hand. Change the principles (PRINCIPLES.md) or the catalog and regenerate:

    cd services/agent
    uv run python -m agent_service.consult.style_fit > ../../docs/consult/STYLE_FIT.md

Each style is scored against a typical face of each shape, with the same goals and effects
the consult ranks cuts with, so this table, the Gallery's "face shapes it suits" and the
consult's picks always agree. An oval face suits every style (P1), so it has no column.
Bold styles suit faces like any other; the consult only holds them back until a client
asks for something bold (P15).

✓✓ great · ✓ good · – neutral · ✗ avoid

{head}
{rule}
{chr(10).join(rows)}

## How a face shape turns into goals

- **Round or short:** height on top, close sides, some sharper lines; no heavy fringe (P4, P9).
- **Oblong or long:** no extra height, a little width at the sides, a fringe (P3, P9).
- **Square or angular jaw:** soft texture (or sharp lines, if the client wants to show the
  jaw off), no bulk at the sides (P5).
- **Heart:** a fringe, a softer outline, fullness toward the jaw and nape (P6).
- **Diamond:** a fringe and some width at the temples, fullness at the chin (P7).
- **Triangle:** volume and width up top, nothing heavy at the jaw (P8).
- **Oval:** nothing to correct (P1).

The sides count at half the weight of the top: the top decides which style suits a face,
the sides which fade or taper goes with it.
"""


if __name__ == "__main__":
    print(fit_table_markdown(), end="")
