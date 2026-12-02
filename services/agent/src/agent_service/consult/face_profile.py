"""A face profile, region by region, from measurements taken in the browser.

The browser measures distances between MediaPipe face points and sends only ratios (see
apps/web/src/features/consult/geometry.ts), so the same face gives the same numbers at
any distance from the camera. This module turns them into words: each region of the face
on its own, plus the two closest overall shapes with how confident each is. A face can be
square up top and heart-shaped at the chin; the regions say so, and the overall shapes
come out close.

The cut-offs are a first pass, chosen to be sensible for MediaPipe's mesh (whose top
point sits below the hairline, so faces measure shorter than with a tape). They live in
one table so the evaluation set can tune them.
"""

import math
from typing import Literal

from pydantic import BaseModel, Field

# --- Input -------------------------------------------------------------------------


class Hairline(BaseModel):
    upper_third_of_face: float = Field(ge=0, le=1)
    temple_recession: float = Field(ge=-0.5, le=0.5)


class FaceMeasurements(BaseModel):
    """Ratios from the browser; see geometry.ts for how each is measured."""

    length_to_cheek_width: float = Field(gt=0.6, lt=2.5)
    forehead_to_cheek_width: float = Field(gt=0.3, lt=1.5)
    jaw_to_cheek_width: float = Field(gt=0.3, lt=1.5)
    chin_to_jaw_width: float = Field(gt=0.1, lt=1.2)
    temple_to_cheek_width: float = Field(gt=0.3, lt=1.5)
    jaw_angle_deg: float = Field(gt=80, lt=180)
    chin_length_to_face_length: float = Field(gt=0.05, lt=0.5)
    lower_to_middle_third: float = Field(gt=0.4, lt=2.5)
    hairline: Hairline | None = None
    hairline_hidden: bool = False


# --- Thresholds (first pass; tune with the evaluation set) --------------------------

# Each band is centred on the average synthetic face in apps/web/.../testFace.ts.
THRESHOLDS = {
    "length": (1.2, 1.42),  # length_to_cheek_width: short below, long above
    "forehead": (0.7, 0.82),  # forehead_to_cheek_width: narrow below, broad above
    "jaw_width": (0.74, 0.86),  # jaw_to_cheek_width: narrow below, wide above
    "jaw_angle": (128.0, 140.0),  # degrees: angular below, rounded above
    "chin_width": (0.31, 0.44),  # chin_to_jaw_width: pointed below, broad above
    "chin_length": (0.16, 0.23),  # chin_length_to_face_length: short below, long above
    "lower_third": (0.9, 1.15),  # lower_to_middle_third: short below, long above
    "hairline_height": (0.28, 0.36),  # upper_third_of_face: low below, high above
    "recession": (0.03, 0.08),  # temple_recession: none below, noticeable above
}


def _band(value: float, key: str, low: str, mid: str, high: str) -> str:
    lo, hi = THRESHOLDS[key]
    return low if value < lo else high if value > hi else mid


def lean(value: float, key: str) -> float:
    """-1 to 1: how far `value` leans below (-) or above (+) the middle of the band for `key`."""
    return 2 * _above(value, key) - 1


def _above(value: float, key: str) -> float:
    """0 to 1: how clearly `value` is above the band for `key` (0.5 at its middle)."""
    lo, hi = THRESHOLDS[key]
    return 1 / (1 + math.exp(-(value - (lo + hi) / 2) / ((hi - lo) / 4)))


def _below(value: float, key: str) -> float:
    return 1 - _above(value, key)


# --- Output ------------------------------------------------------------------------

Shape = Literal["oval", "round", "square", "oblong", "heart", "diamond", "triangle"]


class ShapeMatch(BaseModel):
    shape: Shape
    confidence: float


class Regions(BaseModel):
    length: Literal["short", "balanced", "long"]
    forehead: Literal["narrow", "medium", "broad"]
    cheekbones: Literal["prominent", "even"]
    jaw_width: Literal["narrow", "medium", "wide"]
    jaw_line: Literal["angular", "soft", "rounded"]
    chin: Literal["pointed", "medium", "broad"]
    chin_length: Literal["short", "medium", "long"]
    lower_face: Literal["short", "balanced", "long"]
    hairline: Literal["low", "medium", "high", "not visible"]
    temples: Literal["full", "slight recession", "receding", "not visible"]


class FaceProfile(BaseModel):
    shapes: list[ShapeMatch]  # best first; the top two are the ones to talk about
    regions: Regions
    prototype_shape: str  # the earlier tool's single label, kept for comparison
    summary: str


def prototype_shape(height_width_ratio: float, jaw_face_ratio: float) -> str:
    """The earlier prototype's classifier, unchanged (its "jaw" was the temple width)."""
    if height_width_ratio > 1.75:
        return "Oblong"
    elif height_width_ratio < 1.25:
        return "Round"
    elif jaw_face_ratio > 0.9:
        return "Square"
    elif jaw_face_ratio < 0.8:
        return "Heart"
    else:
        return "Oval"


def _shape_scores(m: FaceMeasurements) -> dict[Shape, float]:
    long_ = _above(m.length_to_cheek_width, "length")
    short = _below(m.length_to_cheek_width, "length")
    balanced = 1 - abs(long_ - short)
    broad_forehead = _above(m.forehead_to_cheek_width, "forehead")
    narrow_forehead = _below(m.forehead_to_cheek_width, "forehead")
    wide_jaw = _above(m.jaw_to_cheek_width, "jaw_width")
    narrow_jaw = _below(m.jaw_to_cheek_width, "jaw_width")
    angular = _below(m.jaw_angle_deg, "jaw_angle")
    rounded = _above(m.jaw_angle_deg, "jaw_angle")
    pointed = _below(m.chin_to_jaw_width, "chin_width")
    even_widths = 1 - abs(m.forehead_to_cheek_width - m.jaw_to_cheek_width) / 0.25
    cheeks_widest = min(narrow_forehead, narrow_jaw)

    def avg(*xs: float) -> float:
        return sum(xs) / len(xs)

    def middle(value: float, key: str) -> float:
        """1 at the centre of the band, falling to 0 well outside it."""
        return 1 - abs(2 * _above(value, key) - 1)

    return {
        # Oval is the balanced face: in the middle on every measure.
        "oval": avg(
            balanced,
            middle(m.forehead_to_cheek_width, "forehead"),
            middle(m.jaw_to_cheek_width, "jaw_width"),
            middle(m.jaw_angle_deg, "jaw_angle"),
            middle(m.chin_to_jaw_width, "chin_width"),
        ),
        "round": avg(short, rounded, 1 - narrow_jaw, 1 - long_),
        "square": avg(1 - long_, angular, wide_jaw, max(0.0, even_widths)),
        "oblong": avg(long_, max(0.0, even_widths), 1 - pointed * 0.5),
        "heart": avg(broad_forehead, narrow_jaw, pointed),
        "diamond": avg(cheeks_widest, pointed, 1 - broad_forehead),
        "triangle": avg(narrow_forehead, wide_jaw, 1 - pointed),
    }


def _hairline(m: FaceMeasurements) -> tuple[str, str]:
    if m.hairline is None:
        return "not visible", "not visible"
    height = _band(m.hairline.upper_third_of_face, "hairline_height", "low", "medium", "high")
    temples = _band(
        m.hairline.temple_recession, "recession", "full", "slight recession", "receding"
    )
    return height, temples


def profile(m: FaceMeasurements) -> FaceProfile:
    scores = _shape_scores(m)
    total = sum(s**3 for s in scores.values())  # sharpen so the leader stands out
    shapes = sorted(
        (ShapeMatch(shape=k, confidence=round(v**3 / total, 3)) for k, v in scores.items()),
        key=lambda s: s.confidence,
        reverse=True,
    )
    hairline, temples = _hairline(m)
    cheeks_prominent = (
        m.forehead_to_cheek_width < THRESHOLDS["forehead"][0] + 0.03
        and m.jaw_to_cheek_width < THRESHOLDS["jaw_width"][0] + 0.03
    )
    regions = Regions(
        length=_band(m.length_to_cheek_width, "length", "short", "balanced", "long"),
        forehead=_band(m.forehead_to_cheek_width, "forehead", "narrow", "medium", "broad"),
        cheekbones="prominent" if cheeks_prominent else "even",
        jaw_width=_band(m.jaw_to_cheek_width, "jaw_width", "narrow", "medium", "wide"),
        jaw_line=_band(m.jaw_angle_deg, "jaw_angle", "angular", "soft", "rounded"),
        chin=_band(m.chin_to_jaw_width, "chin_width", "pointed", "medium", "broad"),
        chin_length=_band(m.chin_length_to_face_length, "chin_length", "short", "medium", "long"),
        lower_face=_band(m.lower_to_middle_third, "lower_third", "short", "balanced", "long"),
        hairline=hairline,
        temples=temples,
    )
    return FaceProfile(
        shapes=shapes,
        regions=regions,
        prototype_shape=prototype_shape(m.length_to_cheek_width, m.temple_to_cheek_width),
        summary=_summary(shapes, regions),
    )


def _summary(shapes: list[ShapeMatch], r: Regions) -> str:
    first, second = shapes[0], shapes[1]
    lead = (
        f"Mostly {first.shape}"
        if first.confidence - second.confidence > 0.15
        else f"Between {first.shape} and {second.shape}"
    )
    parts = [
        f"{r.forehead} forehead",
        f"{r.jaw_line} {r.jaw_width} jaw",
        f"{r.chin} chin",
        f"{r.length} length",
    ]
    if r.cheekbones == "prominent":
        parts.insert(1, "prominent cheekbones")
    if r.hairline != "not visible":
        parts.append(
            f"{r.hairline} hairline"
            + (f", {r.temples} at the temples" if r.temples != "full" else "")
        )
    return f"{lead}: " + ", ".join(parts) + "."
