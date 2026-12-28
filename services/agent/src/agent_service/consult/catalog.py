"""The style catalog: base cuts, side treatments and beards, combined at recommendation time.

A recommendation is a base cut (what happens on top) plus a side treatment (fade, taper,
scissor...), with a beard as an optional extra. Keeping them separate means a brush back
with a mid fade and a brush back with a taper aren't two entries.

Every item says what it does to how a face reads, on a few dimensions, from -2 to +2:

- height: volume on top (lengthens the face, P2)
- side_width: width at the sides and temples (widens the face, P2)
- forehead_cover: hair over the forehead (shortens and rounds the face, P9; hides the
  hairline, P10)
- softness: soft, textured outline (+) versus sharp lines and angles (-) (P5)
- jaw_fullness: fullness toward the jaw, chin or nape (P6, P7, P8)
- chin_length: length below the chin (lengthens the face, P4)

Principle IDs refer to docs/consult/PRINCIPLES.md.

Each item has two descriptions: `ask_for`, plain words a client can say in the chair,
and `barber_notes`, the technical spec for the barber (lengths in inches, clipper guards,
where the fade sits). Guard numbers are the common clipper sizes: #1 = 1/8", #2 = 1/4",
#3 = 3/8", #4 = 1/2"; "skin" is a foil or bare blade.
"""

from dataclasses import dataclass, field
from typing import Literal

Dimension = Literal[
    "height", "side_width", "forehead_cover", "softness", "jaw_fullness", "chin_length"
]
Texture = Literal["straight", "wavy", "curly", "coily"]
TopLength = Literal["very short", "short", "medium", "long"]

ALL_TEXTURES: frozenset[Texture] = frozenset({"straight", "wavy", "curly", "coily"})
SLEEK: frozenset[Texture] = frozenset({"straight", "wavy"})
NOT_COILY: frozenset[Texture] = frozenset({"straight", "wavy", "curly"})

FADES = ("low_fade", "mid_fade", "high_fade", "drop_fade", "burst_fade")
TAPERS = ("low_taper", "mid_taper", "high_taper")
EVERY_SIDE = (*FADES, *TAPERS, "scissor", "undercut")


@dataclass(frozen=True)
class BaseCut:
    id: str
    name: str
    top: TopLength
    effects: dict[Dimension, float]
    textures: frozenset[Texture]
    sides: tuple[str, ...]
    ask_for: str
    barber_notes: str
    # Needs enough hair per square inch to hold its shape (P11).
    needs_density: bool = False
    # How much it shows the front hairline, 0 to 2 (P10).
    exposes_hairline: float = 0.0
    # How widely it suits, 0 to 0.3. Only breaks near-ties, mostly for balanced faces (P1).
    versatility: float = 0.1
    # A bold look most clients choose on purpose rather than as a default (P15).
    statement: bool = False
    # Inches needed on top to cut it (the low end of its barber notes). Shorter hair has to
    # grow first; longer hair can always be cut down.
    min_top_inches: float = 0.0
    principles: tuple[str, ...] = field(default_factory=tuple)
    # On in the shop's catalog until the owner turns it off. The rest are off until turned
    # on, so the consult starts from the shop's own short list (style_catalog.py).
    default_on: bool = True


@dataclass(frozen=True)
class SideTreatment:
    id: str
    name: str
    effects: dict[Dimension, float]
    weeks_between_cuts: int
    ask_for: str
    barber_notes: str


@dataclass(frozen=True)
class Beard:
    id: str
    name: str
    effects: dict[Dimension, float]
    ask_for: str
    barber_notes: str


BASE_CUTS: tuple[BaseCut, ...] = (
    BaseCut(
        "buzz_cut",
        "Buzz cut",
        "very short",
        # Flat to the head: it takes height away rather than leaving it as it was (P2, P9).
        {"height": -0.5, "side_width": -1, "softness": -1},
        ALL_TEXTURES,
        ("even", *FADES, *TAPERS),
        "Same guard all over the top, clean lined-up edges.",
        '#2–#4 (¼–½") all over the top, cut against the grain; hairline lined up.',
        principles=("P5", "P10", "P11"),
        versatility=0.2,
        min_top_inches=0.25,
    ),
    BaseCut(
        "crew_cut",
        "Crew cut",
        "short",
        {"height": 0.5, "side_width": -0.5, "softness": -0.5},
        ALL_TEXTURES,
        (*FADES, *TAPERS, "scissor"),
        "Short on top, slightly longer at the front, graduating to the crown.",
        '1–1½" at the front, graduating to ¾" at the crown; clipper-over-comb through the top.',
        principles=("P4", "P10"),
        versatility=0.25,
        min_top_inches=1,
    ),
    BaseCut(
        "ivy_league",
        "Ivy League",
        "short",
        {"height": 0.5, "softness": -0.25},
        SLEEK,
        (*TAPERS, "scissor", "low_fade"),
        "Crew cut with enough length at the front to part and sweep to the side.",
        '1½–2" at the front, enough to part, graduating to 1" at the crown.',
        principles=("P1", "P13"),
        versatility=0.2,
        min_top_inches=1.5,
        default_on=False,
    ),
    BaseCut(
        "french_crop",
        "French crop",
        "short",
        {"forehead_cover": 1.5, "softness": -0.5},
        NOT_COILY,
        (*FADES, *TAPERS, "undercut"),
        "Short textured top pushed forward to a blunt, straight fringe.",
        '1–2", point-cut, pushed forward to a blunt fringe at mid-forehead.',
        principles=("P9", "P10", "P7"),
        versatility=0.2,
        min_top_inches=1,
        default_on=False,
    ),
    BaseCut(
        "textured_crop",
        "Textured crop",
        "short",
        {"height": 0.5, "forehead_cover": 1, "softness": 0.5},
        NOT_COILY,
        (*FADES, *TAPERS, "undercut"),
        "Choppy, point-cut texture on top, worn forward with a short textured fringe.",
        '1–2", point-cut and texturized, worn forward with a short choppy fringe.',
        principles=("P7", "P10", "P11"),
        versatility=0.3,
        min_top_inches=1,
    ),
    BaseCut(
        "caesar",
        "Caesar cut",
        "short",
        {"forehead_cover": 1.5, "softness": -0.5},
        ALL_TEXTURES,
        (*FADES, *TAPERS, "even"),
        "Even short length on top combed forward to a short, straight fringe.",
        '¾–1" even all over, combed forward to a short fringe cut straight across.',
        principles=("P9", "P10"),
        versatility=0.1,
        min_top_inches=0.75,
        default_on=False,
    ),
    BaseCut(
        "textured_fringe",
        "Textured fringe",
        "medium",
        {"height": 0.5, "forehead_cover": 1.5, "side_width": 0.5, "softness": 1},
        NOT_COILY,
        (*TAPERS, "low_fade", "mid_fade", "scissor"),
        "Longer, messy texture on top falling forward over the forehead.",
        '2–3", point-cut, falling forward to the brows; bulk removed at the parietal ridge.',
        principles=("P3", "P6", "P7", "P10"),
        versatility=0.2,
        min_top_inches=2,
        default_on=False,
    ),
    BaseCut(
        "side_part",
        "Classic side part",
        "short",
        {"height": 0.5, "softness": -0.25},
        SLEEK,
        (*TAPERS, "scissor", "low_fade", "mid_fade"),
        "Neat side part, top combed across, a little lift at the front.",
        '2–3" at the front to 1½" at the crown, parted at the natural recession.',
        exposes_hairline=0.5,
        principles=("P1", "P13"),
        versatility=0.3,
        min_top_inches=2,
    ),
    BaseCut(
        "comb_over",
        "Comb over",
        "medium",
        {"height": 0.5, "forehead_cover": 0.5, "softness": 0},
        SLEEK,
        (*FADES, *TAPERS, "undercut"),
        "Deep side part with the top combed over; hard part optional.",
        '3–4" combed over from a deep side part; razor hard part optional.',
        needs_density=True,
        exposes_hairline=1,
        principles=("P11", "P13"),
        versatility=0.25,
        min_top_inches=3,
    ),
    BaseCut(
        "side_swept",
        "Side-swept",
        "medium",
        {"forehead_cover": 1, "side_width": 0.5, "softness": 1},
        NOT_COILY,
        (*TAPERS, "scissor", "low_fade"),
        "Medium length swept across the forehead and over the temples.",
        '3–4", layered and swept across the forehead over the temples; soft perimeter.',
        principles=("P3", "P6", "P7"),
        versatility=0.15,
        min_top_inches=3,
        default_on=False,
    ),
    BaseCut(
        "brush_back",
        "Brush back",
        "medium",
        {"height": 1, "forehead_cover": -1},
        SLEEK,
        (*FADES, *TAPERS, "undercut"),
        "Medium top brushed straight back with natural lift.",
        '3–4" at the front to 2" at the crown, layered so it lifts as it brushes back.',
        exposes_hairline=1,
        principles=("P4",),
        versatility=0.2,
        min_top_inches=3,
        default_on=False,
    ),
    BaseCut(
        "slick_back",
        "Slick back",
        "medium",
        {"height": 0.5, "forehead_cover": -1.5, "softness": -0.5},
        SLEEK,
        (*FADES, *TAPERS, "undercut"),
        "Longer top combed straight back with a polished finish.",
        '4–6", lightly layered so it lies flat, combed straight back from the hairline.',
        exposes_hairline=1.5,
        principles=("P10", "P13"),
        versatility=0.1,
        min_top_inches=4,
        default_on=False,
    ),
    BaseCut(
        "quiff",
        "Quiff",
        "medium",
        {"height": 1.5, "forehead_cover": -0.5, "softness": 0.5},
        SLEEK,
        (*FADES, *TAPERS, "undercut"),
        "Longer at the front, blow-dried up and back with texture.",
        'Front 3–4" graduating to 1½–2" at the crown; texturize the front, blow-dry up and back.',
        needs_density=True,
        exposes_hairline=0.5,
        principles=("P2", "P4", "P5"),
        versatility=0.25,
        min_top_inches=3,
    ),
    BaseCut(
        "pompadour",
        "Pompadour",
        "medium",
        {"height": 2, "forehead_cover": -1, "softness": -0.5},
        SLEEK,
        (*FADES, *TAPERS, "undercut"),
        "Lots of height swept up and back from the front; less height for a brush back.",
        'Front 4–6" graduating to 2" at the crown; weight kept at the front, swept up and back.',
        needs_density=True,
        exposes_hairline=1,
        principles=("P2", "P4", "P10"),
        versatility=0.1,
        min_top_inches=4,
    ),
    BaseCut(
        "faux_hawk",
        "Faux hawk",
        "medium",
        {"height": 1.5, "side_width": -0.5, "softness": -0.5},
        NOT_COILY,
        (*FADES, "undercut"),
        "Top pushed up toward the centre, sides kept short.",
        'Centre strip 2–3", shorter toward the parietal ridge, pushed up to a peak.',
        exposes_hairline=0.5,
        principles=("P2", "P4"),
        versatility=0.05,
        min_top_inches=2,
        default_on=False,
    ),
    BaseCut(
        "high_top",
        "High top",
        "medium",
        {"height": 2, "side_width": -0.5, "softness": -1},
        frozenset({"coily", "curly"}),
        (*FADES, *TAPERS),
        "Tall, flat-topped shape on top, sides faded.",
        '3–6", shaped flat and square from the parietal ridge up, sharp corners.',
        principles=("P4", "P10", "P13"),
        versatility=0.1,
        min_top_inches=3,
        statement=True,
        default_on=False,
    ),
    BaseCut(
        "curtains",
        "Curtains (middle part)",
        "medium",
        {"forehead_cover": 1, "side_width": 0.5, "softness": 1.5},
        SLEEK,
        (*TAPERS, "scissor", "undercut"),
        "Middle part with each side falling to frame the forehead.",
        '4–6" with a middle part, layered so each side falls to frame the temples.',
        exposes_hairline=0.3,
        principles=("P3", "P6", "P9"),
        versatility=0.15,
        min_top_inches=4,
        default_on=False,
    ),
    BaseCut(
        "two_block",
        "Two-block",
        "medium",
        {"height": 0.5, "forehead_cover": 1, "side_width": -0.5, "softness": 0.5},
        SLEEK,
        ("undercut",),
        "Longer top falling over short, disconnected sides.",
        '4–5" falling over disconnected sides; weight line at the parietal ridge.',
        principles=("P6", "P9"),
        versatility=0.15,
        min_top_inches=4,
        default_on=False,
    ),
    BaseCut(
        "curly_top",
        "Natural curls",
        "short",
        {"height": 1, "forehead_cover": 0.5, "softness": 1.5},
        frozenset({"wavy", "curly"}),
        (*FADES, *TAPERS),
        "Natural curls kept a few inches long on top, sides tightened.",
        'Curls 2–3" on top, cut dry curl by curl to keep the shape.',
        principles=("P13",),
        versatility=0.2,
        min_top_inches=2,
    ),
    BaseCut(
        "flow",
        "Flow",
        "long",
        {"height": 0.5, "forehead_cover": -0.5, "side_width": 1, "softness": 1.5},
        NOT_COILY,
        ("scissor",),
        "Layered, collar-length hair pushed back behind the ears.",
        'Collar length (5–7"), long layers, pushed back behind the ears; weight kept at the nape.',
        needs_density=True,
        exposes_hairline=0.5,
        principles=("P3", "P8", "P13"),
        versatility=0.1,
        min_top_inches=5,
        default_on=False,
    ),
    BaseCut(
        "mullet",
        "Modern mullet",
        "medium",
        {"height": 0.5, "forehead_cover": 0.5, "softness": 1, "jaw_fullness": 0.5},
        NOT_COILY,
        ("burst_fade", "low_taper", "scissor"),
        "Textured top and fringe, short sides, length kept at the back.",
        '2–3" textured with a fringe; 3–5" kept at the nape.',
        needs_density=True,
        principles=("P6",),
        versatility=0.05,
        min_top_inches=2,
        statement=True,
        default_on=False,
    ),
    BaseCut(
        "twists",
        "Twists",
        "medium",
        {"height": 1, "forehead_cover": 0.5, "softness": 1},
        frozenset({"coily"}),
        (*TAPERS, "low_fade", "mid_fade"),
        "Two-strand or sponge twists on top, edges lined up.",
        '3–5" in two-strand or sponge twists; hairline lined up.',
        principles=("P13",),
        versatility=0.1,
        min_top_inches=3,
        default_on=False,
    ),
    BaseCut(
        "afro",
        "Afro",
        "medium",
        {"height": 1.5, "side_width": 1.5, "softness": 2},
        frozenset({"coily", "curly"}),
        (*TAPERS, "scissor"),
        "Rounded natural shape, picked out and shaped evenly.",
        'Picked out to 3" or more and shaped evenly round; edges lined up.',
        principles=("P8", "P13"),
        versatility=0.1,
        min_top_inches=3,
        default_on=False,
    ),
    BaseCut(
        "short_back_and_sides",
        "Short back and sides",
        "short",
        {"height": 0.5, "side_width": -0.5},
        ALL_TEXTURES,
        ("scissor", *TAPERS, "low_fade"),
        "A neat, classic cut: some length on top, short and tidy at the back and sides.",
        '1½–2" on top, graduated down the back; sides scissor-over-comb or a #3–#4 taper.',
        principles=("P1", "P12"),
        versatility=0.25,
        min_top_inches=1.5,
        default_on=False,
    ),
    BaseCut(
        "flat_top",
        "Flat top",
        "short",
        {"height": 1.5, "softness": -1.5},
        ALL_TEXTURES,
        ("high_fade", "mid_fade", "high_taper"),
        "Top cut flat and level like a table, with short sides.",
        '1–2" on top, clipper-over-comb level across, square corners at the parietal ridge.',
        principles=("P2", "P4", "P5"),
        versatility=0.05,
        min_top_inches=1,
        statement=True,
        default_on=False,
    ),
    BaseCut(
        "high_and_tight",
        "High and tight",
        "very short",
        {"height": 0.25, "softness": -1},
        ALL_TEXTURES,
        ("high_fade", "high_taper"),
        "Very short on top with the sides faded to skin up high.",
        '½" or a #4 (½") on top; skin up to the parietal ridge with a tight blend.',
        principles=("P5", "P10"),
        versatility=0.1,
        min_top_inches=0.5,
        default_on=False,
    ),
    BaseCut(
        "edgar",
        "Edgar cut",
        "short",
        {"forehead_cover": 1.5, "softness": -1.5},
        NOT_COILY,
        ("mid_fade", "high_fade", "drop_fade"),
        "Short top combed forward to a straight, blunt line across the forehead.",
        '1–1½" on top combed forward; fringe line cut straight across with a trimmer.',
        principles=("P9", "P10"),
        versatility=0.05,
        min_top_inches=1,
    ),
    BaseCut(
        "mod_cut",
        "Mod cut",
        "medium",
        {"forehead_cover": 1.5, "side_width": 0.75, "softness": 0.5},
        SLEEK,
        ("scissor", "low_taper"),
        "A rounded, longer cut with a full fringe and hair over the tops of the ears.",
        '3–4" on top, graduated to a rounded shape at the back; heavy fringe to the brows.',
        principles=("P3", "P7", "P9"),
        versatility=0.05,
        min_top_inches=3,
        statement=True,
    ),
    BaseCut(
        "shag",
        "Shag",
        "medium",
        {"height": 0.5, "forehead_cover": 1, "side_width": 1, "softness": 2},
        NOT_COILY,
        ("scissor",),
        "Choppy layers all over with a wispy fringe and movement around the ears and neck.",
        '3–5", heavy internal layering, point-cut and razored ends; texturized at the nape.',
        needs_density=True,
        principles=("P3", "P8", "P13"),
        versatility=0.05,
        min_top_inches=3,
        statement=True,
        default_on=False,
    ),
    BaseCut(
        "wolf_cut",
        "Wolf cut",
        "medium",
        {"height": 1, "forehead_cover": 1, "side_width": 0.5, "softness": 1.5, "jaw_fullness": 0.5},
        NOT_COILY,
        ("scissor", "low_taper"),
        "Shaggy, layered top with volume at the crown, a fringe, and length left at the back.",
        '3–4" at the crown in short layers for lift, 3–5" at the nape; razored, choppy fringe.',
        needs_density=True,
        principles=("P6", "P13"),
        versatility=0.05,
        min_top_inches=3,
        statement=True,
    ),
    BaseCut(
        "warrior_cut",
        "Warrior cut",
        "medium",
        {
            "height": 0.5,
            "forehead_cover": 1.5,
            "side_width": 0.25,
            "softness": 1,
            "jaw_fullness": 0.5,
        },
        NOT_COILY,
        (*TAPERS, "low_fade", "mid_fade", "scissor"),
        "Choppy, textured layers on top falling into a messy fringe, a little length at the back.",
        '3–4" on top, point-cut and razored to a broken fringe at the brows; 2–3" at the nape.',
        needs_density=True,
        principles=("P3", "P6", "P7", "P10"),
        versatility=0.15,
        min_top_inches=3,
    ),
    BaseCut(
        "mohawk",
        "Mohawk",
        "medium",
        {"height": 1.5, "side_width": -0.5, "softness": -1},
        ALL_TEXTURES,
        ("burst_fade", "high_fade", "undercut"),
        "A strip of longer hair down the middle of the head with short sides.",
        '2–4" through a 2–3" wide centre strip from the hairline to the nape.',
        principles=("P2", "P4"),
        versatility=0.03,
        min_top_inches=2,
        statement=True,
    ),
    BaseCut(
        "waves",
        "360 waves",
        "very short",
        {"side_width": -0.5, "softness": 0.5},
        frozenset({"coily", "curly"}),
        ("even", "low_taper", "mid_taper", "low_fade"),
        "Short, even top brushed into waves, with lined-up edges.",
        '#1–#2 (⅛–¼") even on top, cut with the grain to keep the wave pattern; crisp line-up.',
        principles=("P13",),
        versatility=0.15,
        min_top_inches=0.25,
    ),
    BaseCut(
        "long_layers",
        "Long layers",
        "long",
        {"height": 0.25, "side_width": 1, "softness": 2, "jaw_fullness": 1},
        NOT_COILY,
        ("scissor",),
        "Shoulder-length hair with long layers that take out weight and add movement.",
        '6" or more, long layers from the cheekbones down; point- and slide-cut to remove weight.',
        needs_density=True,
        principles=("P3", "P8", "P13"),
        versatility=0.05,
        min_top_inches=6,
        statement=True,
        default_on=False,
    ),
)

SIDE_TREATMENTS: tuple[SideTreatment, ...] = (
    SideTreatment(
        "even",
        "Same length all over",
        {},
        3,
        "One guard length all over.",
        "Same guard as the top on the sides and back; tapered neckline.",
    ),
    SideTreatment(
        "scissor",
        "Scissor-cut sides",
        {"side_width": 0.5, "softness": 1},
        5,
        "Sides cut with scissors, kept natural, ears tidy.",
        'Scissor-over-comb, 1" or longer, ears outlined, natural neckline.',
    ),
    SideTreatment(
        "low_taper",
        "Low taper",
        {"side_width": -0.25, "softness": 0.5},
        5,
        "Taper only at the sideburns and neckline.",
        '#1 (⅛") at the sideburns and nape only, blended up to #3–#4 (⅜–½").',
    ),
    SideTreatment(
        "mid_taper",
        "Mid taper",
        {"side_width": -0.5, "softness": 0.25},
        4,
        "Taper starting around the temples, blending into the top.",
        '#1 (⅛") at the hairline, blended through the temples to #4 (½") below the parietal ridge.',
    ),
    SideTreatment(
        "high_taper",
        "High taper",
        {"side_width": -0.75, "height": 0.25},
        4,
        "Taper starting high on the sides, length kept on top.",
        '#1 (⅛") at the hairline, blended to #3–#4 (⅜–½") just below the parietal ridge.',
    ),
    SideTreatment(
        "low_fade",
        "Low fade",
        {"side_width": -0.75, "softness": -0.25},
        3,
        "Fade to skin just above the ears.",
        'Skin from ½" above the ears, blended #1–#2 up to #3 (⅜") below the parietal ridge.',
    ),
    SideTreatment(
        "mid_fade",
        "Mid fade",
        {"side_width": -1, "height": 0.25, "softness": -0.5},
        3,
        "Fade to skin starting at the temples.",
        'Skin up to the temples, blended #1–#2 up to #3 (⅜") at the parietal ridge.',
    ),
    SideTreatment(
        "high_fade",
        "High fade",
        {"side_width": -1.5, "height": 0.5, "softness": -1},
        2,
        "Fade to skin starting high, near the top of the head.",
        "Skin up to just below the parietal ridge, blended tight through #1–#2 into the top.",
    ),
    SideTreatment(
        "drop_fade",
        "Drop fade",
        {"side_width": -1, "softness": -0.25},
        3,
        "Fade that curves down behind the ear toward the nape.",
        'Skin above the ear, dropping behind it below the occipital bone, blended to #3 (⅜").',
    ),
    SideTreatment(
        "burst_fade",
        "Burst fade",
        {"side_width": -0.75, "jaw_fullness": 0.25},
        3,
        "Fade that arcs around the ear, length kept at the neck.",
        'Skin in an arc around the ear, blended to #3 (⅜"); length kept at the nape.',
    ),
    SideTreatment(
        "undercut",
        "Undercut",
        {"side_width": -1.5, "softness": -1},
        3,
        "Short, disconnected sides with a clear line under the top.",
        '#1–#2 (⅛–¼") up to the parietal ridge, disconnected from the top, no blend.',
    ),
)

BEARDS: tuple[Beard, ...] = (
    Beard("clean", "Clean shaven", {}, "Clean shave.", "Clean shave, with the grain."),
    Beard(
        "stubble",
        "Stubble",
        {"jaw_fullness": 0.25, "softness": -0.25},
        "A few days' stubble.",
        "⅛–3/16\" (3–5 mm) all over; neckline one finger above the Adam's apple.",
    ),
    Beard(
        "short_boxed",
        "Short boxed beard",
        {"jaw_fullness": 0.75, "chin_length": 0.25},
        "Short beard with clean cheek and neck lines.",
        "¼–½\" all over, sharp cheek line, neckline two fingers above the Adam's apple.",
    ),
    Beard(
        "rounded",
        "Rounded beard",
        {"jaw_fullness": 0.5, "chin_length": 0.5, "softness": 1},
        "Short-to-medium beard shaped round at the jaw.",
        '½–1", rounded at the chin, soft cheek line.',
    ),
    Beard(
        "full",
        "Full beard",
        {"jaw_fullness": 1.5, "chin_length": 1},
        "Fuller beard with length at the chin.",
        '1–2" at the chin, sides kept to ½–¾" so it doesn\'t widen the face.',
    ),
    Beard(
        "goatee",
        "Goatee",
        {"chin_length": 1, "jaw_fullness": 0.25},
        "Chin beard and moustache, cheeks clean.",
        'Chin and moustache ¼–½", cheeks and jaw clean-shaven.',
    ),
)

SIDES_BY_ID = {s.id: s for s in SIDE_TREATMENTS}
