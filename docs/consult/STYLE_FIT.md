# Which face shapes each style suits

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

| Style | Round | Square | Oblong | Heart | Diamond | Triangle |
|---|---|---|---|---|---|---|
| Buzz cut | ✓ | ✓ | – | – | ✗ | ✗ |
| Crew cut | ✓✓ | ✓✓ | ✗ | – | – | – |
| Ivy League | ✓ | ✓ | – | – | – | ✓ |
| French crop | ✓ | – | ✓ | ✓ | ✓✓ | – |
| Textured crop | ✓ | ✓ | – | ✓✓ | ✓ | – |
| Caesar cut | ✓ | – | ✓✓ | ✓ | ✓✓ | – |
| Textured fringe | – | ✓ | ✓✓ | ✓✓ | ✓✓ | ✓ |
| Classic side part | ✓ | ✓ | – | – | – | ✓ |
| Comb over | ✓ | ✓ | – | ✓ | ✓ | – |
| Side-swept | – | ✓ | ✓✓ | ✓✓ | ✓✓ | ✓ |
| Brush back | ✓✓ | ✓✓ | ✗ | – | ✗ | ✓ |
| Slick back | ✓✓ | ✓ | ✗ | ✗ | ✗ | – |
| Quiff | ✓✓ | ✓✓ | ✗ | – | ✗ | ✓ |
| Pompadour | ✓✓ | ✓✓ | ✗ | ✗ | ✗ | ✓ |
| Faux hawk | ✓✓ | ✓✓ | ✗ | – | ✗ | – |
| High top (bold) | ✓✓ | ✓✓ | ✗ | – | ✗ | ✓ |
| Curtains (middle part) | – | ✓ | ✓✓ | ✓✓ | ✓✓ | ✓ |
| Two-block | ✓ | ✓✓ | ✗ | ✓ | – | ✗ |
| Natural curls | ✓ | ✓✓ | ✗ | ✓✓ | ✓ | ✓ |
| Flow | ✗ | ✓ | ✓ | ✓ | ✓ | ✓✓ |
| Modern mullet (bold) | – | ✓✓ | – | ✓✓ | ✓✓ | – |
| Twists | ✓ | ✓✓ | ✗ | ✓ | ✓ | ✓ |
| Afro | – | ✓✓ | – | ✓ | ✓✓ | ✓✓ |
| Short back and sides | ✓ | ✓✓ | ✗ | ✓ | – | – |
| Flat top (bold) | ✓✓ | ✓ | ✗ | ✗ | – | ✓ |
| High and tight | ✓ | – | ✗ | – | – | – |
| Edgar cut | ✓ | ✗ | ✓ | ✓ | ✓ | – |
| Mod cut (bold) | ✗ | – | ✓✓ | ✓✓ | ✓✓ | ✓ |
| Shag (bold) | ✗ | ✓ | ✓✓ | ✓✓ | ✓✓ | ✓✓ |
| Wolf cut (bold) | – | ✓✓ | – | ✓✓ | ✓✓ | ✓ |
| Warrior cut | – | ✓ | ✓ | ✓✓ | ✓✓ | – |
| Mohawk (bold) | ✓✓ | ✓✓ | ✗ | – | ✗ | – |
| 360 waves | ✓ | ✓✓ | – | ✓ | – | – |
| Long layers (bold) | ✗ | ✓ | ✓ | ✓✓ | ✓✓ | – |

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
