"""Draw the consult's style pictures: flat portraits for each style, keyed by drawing name.

Run from the repo root: `python3 scripts/style_art.py`. It writes three SVGs per style to
apps/web/public/style-art/ and how light each one's skin is to
apps/web/src/lib/styleArt.json (src/lib/styleArt.ts matches drawings to styles, and to the
client's skin tone when the scan has a photo).

Each style is a hair shape over a shared head, with strand lines clipped inside the hair so
the direction it's combed reads. Skin tones follow who usually wears the cut: tight curls
and waves on deeper skin, straight-hair cuts on lighter and olive skin, short clipper cuts
on everyone.
"""

import json
import math
import os
import random
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "apps/web/public/style-art")
TONES = os.path.join(ROOT, "apps/web/src/lib/styleArt.json")
os.makedirs(OUT, exist_ok=True)

DEEP = ["#5c3a26", "#6a412a", "#7b4a2f", "#8a5838"]
MID = ["#a87050", "#b98058", "#c48a62", "#9c6a48"]
LIGHT = ["#e8c4a2", "#f0d2b6", "#dfb48c", "#ebc9a0", "#d9a77e"]
HAIR_DARK = ["#16100d", "#1f1714", "#241a14"]
HAIR_BROWN = ["#2a1b12", "#3b2a1c", "#4a3322", "#1f1714"]
BGS = [
    ("#e9e3da", "#cfc3b3"),
    ("#dfe7ee", "#b8c9d8"),
    ("#eadfd6", "#d6b9a3"),
    ("#e3e6dc", "#c3cbb4"),
    ("#ece4ea", "#cdbcc9"),
]
SHIRTS = ["#1f2a37", "#2f2a26", "#3c4a3f", "#4a2f35", "#25303d"]

CX, CY, RX, RY = 200, 238, 90, 112
TOP = CY - RY  # 126
BROW = CY - 13  # the brows' line

# Which skin each style is drawn on (three portraits each, one per entry).
SKIN = {
    "waves": [DEEP, DEEP, MID],
    "curly_top": [DEEP, MID, DEEP],
    "buzz_cut": [MID, LIGHT, DEEP],
    "crew_cut": [LIGHT, DEEP, MID],
    "textured_crop": [LIGHT, MID, LIGHT],
    "warrior_cut": [LIGHT, MID, LIGHT],
    "edgar": [MID, MID, LIGHT],
    "faux_hawk": [LIGHT, MID, LIGHT],
}
STRAIGHT = [LIGHT, MID, LIGHT]


def ell(lift, side, y0):
    """The top of an ellipse round the head: from the left at y0 over to the right."""
    return f"M{CX - RX - side},{y0} A{RX + side},{RY + lift} 0 0 1 {CX + RX + side},{y0}"


def on_head(lift, y0):
    """The head's own outline (grown by `lift`) over the top, from the left at y0 to the right."""
    rx, ry = RX + lift, RY + lift
    x = rx * math.sqrt(max(0.0, 1 - ((y0 - CY) / ry) ** 2))
    return f"M{CX - x:.1f},{y0} A{rx},{ry} 0 0 1 {CX + x:.1f},{y0}"


def smooth(pts, tension=0.5):
    """A closed curve through the points (Catmull-Rom as cubic Beziers)."""
    n = len(pts)
    d = f"M{pts[0][0]:.1f},{pts[0][1]:.1f}"
    for k in range(n):
        p0, p1, p2, p3 = pts[k - 1], pts[k], pts[(k + 1) % n], pts[(k + 2) % n]
        c1 = (p1[0] + (p2[0] - p0[0]) * tension / 3, p1[1] + (p2[1] - p0[1]) * tension / 3)
        c2 = (p2[0] - (p3[0] - p1[0]) * tension / 3, p2[1] - (p3[1] - p1[1]) * tension / 3)
        d += f" C{c1[0]:.1f},{c1[1]:.1f} {c2[0]:.1f},{c2[1]:.1f} {p2[0]:.1f},{p2[1]:.1f}"
    return d + " Z"


def lines(paths, color, width, opacity):
    return "".join(
        f'<path d="{d}" stroke="{color}" stroke-opacity="{opacity}" stroke-width="{width}" fill="none" stroke-linecap="round"/>'
        for d in paths
    )


def comb(rnd, starts, end, n, bend=0.0, jitter=6):
    """n strands from points along `starts` (a function of t in 0..1) toward `end(t)`."""
    out = []
    for k in range(n):
        t = (k + rnd.uniform(0.2, 0.8)) / n
        (x0, y0), (x1, y1) = starts(t), end(t)
        mx, my = (x0 + x1) / 2 + bend * (y1 - y0) * 0.3, (y0 + y1) / 2 - bend * (x1 - x0) * 0.3
        out.append(
            f"M{x0:.1f},{y0:.1f} Q{mx + rnd.uniform(-jitter, jitter):.1f},{my:.1f} {x1:.1f},{y1:.1f}"
        )
    return out


def hair(style, rnd, H):
    """(hair path, sides: (top opacity, bottom opacity, fade to y) or None, strands, extra)"""
    # --- Short clipper cuts -------------------------------------------------------------
    if style == "buzz_cut":
        # Clipped close all over: inside the head's own outline, the scalp showing through.
        d = on_head(-1, CY - 34) + (
            f" L{CX + RX - 3},{CY - 34} C{CX + RX - 10},{TOP + 52} {CX + 50},{TOP + 40} {CX},{TOP + 40}"
            f" C{CX - 50},{TOP + 40} {CX - RX + 10},{TOP + 52} {CX - RX + 3},{CY - 34} Z"
        )
        dots = "".join(
            f'<circle cx="{rnd.uniform(CX - 86, CX + 86):.1f}" cy="{rnd.uniform(TOP - 2, CY - 34):.1f}" r="{rnd.uniform(0.9, 1.6):.1f}" fill="{H}" opacity=".9"/>'
            for _ in range(260)
        )
        return d, (0.5, 0.35, CY + 6), [], "<!--clip-->" + dots, 0.55
    if style == "crew_cut":
        # Short and spiky on top, a touch longer at the front, faded sides: a shorter warrior.
        pts = [(CX - RX + 4, CY - 52), (CX - RX + 4, TOP + 22), (CX - 80, TOP + 2)]
        x = CX - 76
        while x < CX + 74:
            step = rnd.uniform(8, 14)
            lift = 8 + 8 * math.sin((x - CX + 80) / 160 * math.pi) + rnd.uniform(-2, 7)
            lean = rnd.uniform(-4, 4)
            pts += [(x + step / 2 + lean, TOP - 4 - lift), (x + step, TOP - 2 + rnd.uniform(0, 4))]
            x += step
        pts += [
            (CX + 80, TOP + 2),
            (CX + RX - 4, TOP + 22),
            (CX + RX - 4, CY - 52),
            (CX + RX - 14, TOP + 42),
            (CX + 40, TOP + 32),
            (CX - 40, TOP + 32),
            (CX - RX + 14, TOP + 42),
        ]
        d = smooth(pts, 0.2)
        strands = comb(
            rnd,
            lambda t: (CX - 70 + 140 * t, TOP + 30),
            lambda t: (CX - 72 + 144 * t, TOP - 10),
            26,
            jitter=4,
        )
        return d, (0.85, 0.15, CY - 10), strands, "", 1
    if style == "textured_crop":
        fr = []
        for i in range(13):
            x = CX - 76 + i * (152 / 12)
            fr.append((x, TOP + 52 + (14 if i % 2 else 0) + rnd.uniform(-3, 3)))
        d = (
            f"M{CX - RX + 2},{CY - 62} C{CX - RX},{TOP - 6} {CX - 40},{TOP - 18} {CX},{TOP - 18} "
            f"C{CX + 40},{TOP - 18} {CX + RX},{TOP - 6} {CX + RX - 2},{CY - 62} "
            + " ".join(f"L{x:.1f},{y:.1f}" for x, y in reversed(fr))
            + " Z"
        )
        strands = comb(
            rnd,
            lambda t: (CX - 60 + 120 * t, TOP - 8),
            lambda t: (CX - 70 + 140 * t, TOP + 60),
            20,
            jitter=10,
        )
        return d, (0.85, 0.08, CY - 30), strands, "", 1
    if style == "edgar":
        # A mushroom: a rounded cap, widest at a blunt straight fringe down over the brows,
        # with a high skin fade under it.
        fringe = BROW - 2
        d = (
            f"M{CX - RX - 8},{fringe} C{CX - RX - 14},{TOP + 10} {CX - 60},{TOP - 26} {CX},{TOP - 26} "
            f"C{CX + 60},{TOP - 26} {CX + RX + 14},{TOP + 10} {CX + RX + 8},{fringe} Z"
        )
        strands = comb(
            rnd,
            lambda t: (CX - 30 + 60 * t, TOP - 20),
            lambda t: (CX - RX - 4 + (2 * RX + 8) * t, fringe - 2),
            34,
            jitter=3,
        )
        edge = f'<path d="M{CX - RX - 8},{fringe} L{CX + RX + 8},{fringe}" stroke="#000" stroke-opacity=".3" stroke-width="2.5"/>'
        return d, (0.75, 0.0, CY - 4), strands, edge, 1
    if style == "warrior_cut":
        # Textured all over, not just up: choppy pieces on the crown, some pushed up and some
        # falling forward over the forehead; faded sides.
        pts = [(CX - RX + 6, CY - 58), (CX - RX + 2, TOP + 18), (CX - 78, TOP - 8)]
        for k in range(12):
            x = CX - 66 + k * 12
            lift = 14 + 10 * math.sin(k / 11 * math.pi) + rnd.uniform(-5, 7)
            pts += [(x - 3, TOP - lift), (x + 4, TOP - lift + 9 + rnd.uniform(0, 5))]
        pts += [
            (CX + 78, TOP - 8),
            (CX + RX - 2, TOP + 18),
            (CX + RX - 6, CY - 58),
            (CX + RX - 14, TOP + 44),
        ]
        # The front: pieces falling forward onto the forehead, uneven.
        for k in range(9):
            x = CX + 64 - k * 16
            down = TOP + 52 + rnd.uniform(-6, 14) if k % 2 == 0 else TOP + 34 + rnd.uniform(-4, 4)
            pts.append((x, down))
        pts += [(CX - RX + 14, TOP + 44)]
        d = smooth(pts, 0.35)
        strands = comb(
            rnd,
            lambda t: (CX - 60 + 120 * t, TOP + 4),
            lambda t: (CX - 74 + 148 * t, TOP + 50),
            18,
            jitter=10,
        )
        strands += comb(
            rnd,
            lambda t: (CX - 60 + 120 * t, TOP + 10),
            lambda t: (CX - 70 + 140 * t + rnd.uniform(-12, 12), TOP - 22),
            18,
            jitter=10,
        )
        return d, (0.85, 0.12, CY - 30), strands, "", 1
    if style == "faux_hawk":
        # Faded sides (not shaved), the whole top kept, pushed in to a textured ridge that's
        # highest down the middle.
        pts = [
            (CX - RX + 4, CY - 54),
            (CX - RX + 2, TOP + 30),
            (CX - 70, TOP - 2),
            (CX - 50, TOP - 22),
        ]
        for k in range(7):
            x = CX - 36 + k * 12
            lift = 44 * math.cos((k - 3) / 3.4 * math.pi / 2)
            pts += [(x - 3, TOP - 22 - lift - rnd.uniform(4, 10)), (x + 3, TOP - 14 - lift * 0.8)]
        pts += [
            (CX + 50, TOP - 22),
            (CX + 70, TOP - 2),
            (CX + RX - 2, TOP + 30),
            (CX + RX - 4, CY - 54),
            (CX + RX - 14, TOP + 44),
            (CX + 40, TOP + 34),
            (CX - 40, TOP + 34),
            (CX - RX + 14, TOP + 44),
        ]
        d = smooth(pts, 0.25)
        strands = comb(
            rnd,
            lambda t: (CX - 70 + 140 * t, TOP + 34),
            lambda t: (CX - 24 + 48 * t, TOP - 70 + 30 * abs(t - 0.5)),
            24,
            jitter=3,
        )
        return d, (0.85, 0.2, CY - 10), strands, "", 1
    if style == "waves":
        # A little longer than a buzz, still the head's own shape, brushed into waves that
        # ripple out from the crown.
        d = on_head(5, CY - 36) + (
            f" L{CX + RX - 4},{CY - 40} C{CX + RX - 12},{TOP + 50} {CX + 50},{TOP + 38} {CX},{TOP + 38}"
            f" C{CX - 50},{TOP + 38} {CX - RX + 12},{TOP + 50} {CX - RX + 4},{CY - 40} Z"
        )
        arcs = []
        for k in range(8):
            y = TOP - 2 + k * 9
            w = 64 + k * 5
            arcs.append(
                f'<path d="M{CX - w},{y + 10} Q{CX - w / 2},{y - 4} {CX},{y + 4} T{CX + w},{y + 2}" '
                f'stroke="#fff" stroke-opacity=".2" stroke-width="3.2" fill="none" stroke-linecap="round"/>'
            )
            arcs.append(
                f'<path d="M{CX - w},{y + 14} Q{CX - w / 2},{y} {CX},{y + 8} T{CX + w},{y + 6}" '
                f'stroke="#000" stroke-opacity=".35" stroke-width="2.6" fill="none" stroke-linecap="round"/>'
            )
        return d, (0.95, 0.55, CY + 26), [], "<!--clip-->" + "".join(arcs), 1
    if style == "curly_top":
        circ = []
        for _ in range(46):
            a = rnd.uniform(math.pi * 1.05, math.pi * 1.95)
            r = rnd.uniform(0.55, 1.0)
            x = CX + math.cos(a) * (RX + 8) * r
            y = CY - 30 + math.sin(a) * (RY + 26) * r
            circ.append(
                f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{rnd.uniform(15, 24):.1f}" fill="{H}"/>'
            )
        for _ in range(18):
            x, y = rnd.uniform(CX - 70, CX + 70), rnd.uniform(TOP - 26, TOP + 10)
            circ.append(
                f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{rnd.uniform(14, 22):.1f}" fill="{H}"/>'
            )
        d = (
            ell(14, 4, CY - 60)
            + f" L{CX + RX - 6},{CY - 70} C{CX + 40},{CY - 100} {CX - 40},{CY - 100} {CX - RX + 6},{CY - 70} Z"
        )
        return d, (0.85, 0.15, CY - 30), [], "".join(circ), 1

    # --- Combed and scissor cuts --------------------------------------------------------
    if style == "side_part":
        # Short and neat: a hard part on the left, the top combed over to the right with a
        # little lift at the front, tapered sides. (Comb over is the same cut.)
        px = CX - 38
        d = (
            f"M{CX - RX + 2},{CY - 44} C{CX - RX - 2},{TOP + 6} {CX - 70},{TOP - 6} {px},{TOP - 8} "
            f"C{CX + 10},{TOP - 26} {CX + RX + 8},{TOP - 14} {CX + RX + 2},{CY - 44} "
            f"C{CX + RX - 8},{TOP + 56} {CX + 50},{TOP + 40} {CX + 6},{TOP + 42} "
            f"C{CX - 30},{TOP + 44} {CX - 56},{TOP + 46} {px},{TOP + 40} "
            f"C{CX - 70},{TOP + 46} {CX - RX + 8},{TOP + 60} {CX - RX + 2},{CY - 44} Z"
        )
        strands = comb(
            rnd,
            lambda t: (px + 6, TOP - 4 + 44 * t),
            lambda t: (CX + RX - 4, TOP + 6 + 60 * t),
            16,
            bend=-0.5,
            jitter=3,
        )
        strands += comb(
            rnd,
            lambda t: (px - 4, TOP - 2 + 40 * t),
            lambda t: (CX - RX + 6, TOP + 30 + 50 * t),
            7,
            bend=0.4,
            jitter=2,
        )
        part = f'<path d="M{px},{TOP - 8} L{px - 2},{TOP + 40}" stroke="#fff" stroke-opacity=".5" stroke-width="3"/>'
        return d, (0.9, 0.45, CY + 20), strands, part, 1
    if style == "pompadour":
        # A smooth, glossy roll: tallest at the front, swept up off the forehead and back,
        # with the sides slicked tight.
        d = (
            f"M{CX - RX + 4},{CY - 48} C{CX - RX - 6},{TOP + 6} {CX - 90},{TOP - 40} {CX - 60},{TOP - 62} "
            f"C{CX - 34},{TOP - 80} {CX + 34},{TOP - 80} {CX + 60},{TOP - 62} "
            f"C{CX + 90},{TOP - 40} {CX + RX + 6},{TOP + 6} {CX + RX - 4},{CY - 48} "
            f"C{CX + RX - 14},{TOP + 50} {CX + 50},{TOP + 30} {CX},{TOP + 28} "
            f"C{CX - 50},{TOP + 30} {CX - RX + 14},{TOP + 50} {CX - RX + 4},{CY - 48} Z"
        )
        strands = comb(
            rnd,
            lambda t: (CX - 70 + 140 * t, TOP + 32 - 8 * math.sin(t * math.pi)),
            lambda t: (CX - 44 + 88 * t, TOP - 74),
            26,
            bend=0.25,
            jitter=3,
        )
        shine = (
            f'<path d="M{CX - 46},{TOP - 54} C{CX - 24},{TOP - 76} {CX + 24},{TOP - 76} {CX + 46},{TOP - 54}" '
            f'stroke="#fff" stroke-opacity=".24" stroke-width="9" fill="none" stroke-linecap="round"/>'
            f'<path d="M{CX - 60},{TOP - 22} C{CX - 30},{TOP - 40} {CX + 30},{TOP - 40} {CX + 60},{TOP - 22}" '
            f'stroke="#fff" stroke-opacity=".12" stroke-width="6" fill="none" stroke-linecap="round"/>'
        )
        return d, (0.9, 0.5, CY + 10), strands, shine, 1
    if style == "brush_back":
        # Brushed straight back: hair rising off a clear forehead and running back over a
        # wide, slightly flat top, every strand pointing back to the crown; matte, textured.
        pts = [(CX - RX + 2, CY - 40), (CX - RX - 8, TOP + 8), (CX - 80, TOP - 30)]
        for k in range(12):
            x = CX - 66 + k * 12
            pts.append((x, TOP - 58 - 6 * math.sin(k / 11 * math.pi) + rnd.uniform(-4, 3)))
        pts += [
            (CX + 80, TOP - 30),
            (CX + RX + 8, TOP + 8),
            (CX + RX - 2, CY - 40),
            (CX + RX - 12, TOP + 52),
            (CX + 50, TOP + 32),
            (CX, TOP + 30),
            (CX - 50, TOP + 32),
            (CX - RX + 12, TOP + 52),
        ]
        d = smooth(pts, 0.5)
        # From the hairline up the front, then fanning back to a point behind the top.
        strands = comb(
            rnd,
            lambda t: (CX - 80 + 160 * t, TOP + 34 - 8 * math.sin(t * math.pi)),
            lambda t: (CX - 80 + 160 * t + (CX - (CX - 80 + 160 * t)) * 0.55, TOP - 62),
            40,
            jitter=3,
        )
        top = (
            f'<path d="M{CX - 84},{TOP - 40} C{CX - 40},{TOP - 66} {CX + 40},{TOP - 66} {CX + 84},{TOP - 40}" '
            f'stroke="#000" stroke-opacity=".28" stroke-width="16" fill="none" stroke-linecap="round"/>'
        )
        return d, (0.92, 0.5, CY + 20), strands, "<!--clip-->" + top, 1
    if style == "quiff":
        # Big and swept: the whole front lifted high off the forehead and rolled up and back
        # in one wave, the tip curling over; shorter sides.
        pts = [
            (CX - RX + 2, CY - 56),
            (CX - RX - 8, TOP + 2),
            (CX - 82, TOP - 36),
            (CX - 62, TOP - 76),
            (CX - 34, TOP - 106),
            (CX + 2, TOP - 124),
            (CX + 42, TOP - 122),
            (CX + 72, TOP - 104),
            (CX + 76, TOP - 86),
            (CX + 60, TOP - 78),
            (CX + 84, TOP - 58),
            (CX + RX + 6, TOP - 8),
            (CX + RX - 2, CY - 56),
            (CX + RX - 12, TOP + 48),
            (CX + 50, TOP + 30),
            (CX, TOP + 26),
            (CX - 50, TOP + 30),
            (CX - RX + 12, TOP + 48),
        ]
        d = smooth(pts, 0.5)
        strands = comb(
            rnd,
            lambda t: (CX - 70 + 140 * t, TOP + 28 - 6 * math.sin(t * math.pi)),
            lambda t: (CX - 46 + 116 * t, TOP - 118 + 34 * abs(t - 0.4)),
            30,
            bend=0.8,
            jitter=4,
        )
        roll = (
            f'<path d="M{CX - 70},{TOP - 30} C{CX - 50},{TOP - 90} {CX + 20},{TOP - 124} {CX + 70},{TOP - 98}" '
            f'stroke="#fff" stroke-opacity=".18" stroke-width="7" fill="none" stroke-linecap="round"/>'
        )
        return d, (0.9, 0.25, CY), strands, "<!--clip-->" + roll, 1
    if style == "mod_cut":
        # A rounded mop top: wispy, textured bangs over the brows, sides close to the head and
        # down over the tops of the ears.
        fringe = []
        for k in range(29):
            x = CX + 70 - k * (140 / 28) + rnd.uniform(-1.5, 1.5)
            sag = 6 * math.sin(k / 28 * math.pi)
            long = rnd.uniform(6, 22) if k % 2 else rnd.uniform(-10, 0)
            fringe.append((x, BROW + sag + long))
        d = (
            ell(24, 5, CY + 2)
            + f" L{CX + RX - 3},{CY + 8} L{CX + RX - 9},{CY - 2} L{CX + RX - 6},{CY - 30} C{CX + RX - 10},{BROW - 16} {CX + 78},{BROW - 6} {CX + 70},{BROW + 2} "
            + " ".join(f"L{x:.1f},{y:.1f}" for x, y in fringe)
            + f" C{CX - 78},{BROW - 6} {CX - RX + 10},{BROW - 16} {CX - RX + 6},{CY - 30} L{CX - RX + 9},{CY - 2} L{CX - RX + 3},{CY + 8} Z"
        )
        strands = comb(
            rnd,
            lambda t: (CX - 16 + 32 * t, TOP - 18),
            lambda t: (CX - 92 + 184 * t, BROW + 10 - 26 * (1 - abs(t - 0.5) * 2) ** 3),
            44,
            jitter=5,
        )
        return d, None, strands, "", 1
    if style == "wolf_cut":
        # Choppy layers: a full textured crown, piecey curtain bangs, and the ends flicking out
        # past the ears to the neck.
        crown = []
        for k in range(11):
            a = math.pi * (0.96 - k * 0.092)
            r = 1.0 + (0.07 if k % 2 else -0.01) + rnd.uniform(-0.02, 0.02)
            crown.append((CX + math.cos(a) * (RX + 22) * r, CY - 30 - math.sin(a) * (RY + 6) * r))
        right_side = [
            (CX + RX + 30, CY + 6),
            (CX + RX + 14, CY + 22),
            (CX + RX + 34, CY + 46),
            (CX + RX + 10, CY + 54),
            (CX + RX + 22, CY + 80),
            (CX + RX - 6, CY + 60),
            (CX + RX - 6, CY + 10),
        ]
        bangs = [
            (CX + RX - 10, CY - 26),
            (CX + 62, BROW + 10),
            (CX + 46, BROW - 8),
            (CX + 30, BROW + 6),
            (CX + 14, BROW - 34),
            (CX + 4, TOP + 36),
            (CX - 4, TOP + 36),
            (CX - 16, BROW - 30),
            (CX - 30, BROW + 8),
            (CX - 46, BROW - 8),
            (CX - 62, BROW + 12),
            (CX - RX + 10, CY - 26),
        ]
        left_side = [(x if False else 2 * CX - x, y) for x, y in reversed(right_side)]
        ring = left_side + crown + right_side + bangs
        d = smooth(ring, 0.55)
        strands = comb(
            rnd,
            lambda t: (CX - 24 + 48 * t, TOP - 14),
            lambda t: (CX - 124 + 248 * t, CY + 30 - 70 * (1 - abs(t - 0.5) * 2)),
            30,
            jitter=10,
        )
        return d, None, strands, "", 1
    if style in ("curtains", "split_60_40", "split_70_30"):
        # Partings with lots of volume: lift at the roots either side of the part, a full
        # crown, and the fringe draping down and out, flicking at the tips. The bigger side
        # of a 60/40 or 70/30 covers more of the forehead.
        px = {"curtains": CX, "split_60_40": CX - 20, "split_70_30": CX - 40}[style]
        # Each side of the fringe: the tip, a point halfway, and one by the part.
        right = {
            "curtains": [(CX + 62, BROW + 4), (CX + 28, BROW - 16), (CX + 10, TOP + 46)],
            "split_60_40": [(CX + 64, BROW + 8), (CX + 20, BROW - 6), (px + 12, TOP + 46)],
            "split_70_30": [(CX + 62, BROW + 10), (CX + 6, BROW + 2), (px + 14, TOP + 52)],
        }[style]
        left = {
            "curtains": [(CX - 62, BROW + 4), (CX - 28, BROW - 16), (CX - 10, TOP + 46)],
            "split_60_40": [(CX - 64, BROW - 4), (CX - 44, BROW - 24), (px - 10, TOP + 44)],
            "split_70_30": [
                (CX - RX + 8, BROW - 26),
                (CX - RX + 16, TOP + 66),
                (px - 10, TOP + 40),
            ],
        }[style]
        outer = [
            (CX - RX - 26, CY + 20),
            (CX - RX - 34, CY - 40),
            (CX - RX - 22, TOP - 10),
            *([(CX - 62, TOP - 50)] if px - 18 > CX - 50 else []),
            (px - 16, TOP - 62),
            (px, TOP - 52),
            (px + 16, TOP - 64),
            (CX + 62, TOP - 52),
            (CX + RX + 22, TOP - 10),
            (CX + RX + 34, CY - 40),
            (CX + RX + 26, CY + 20),
        ]
        rtip, rmid, rnear = right
        ltip, lmid, lnear = left
        inner = [
            (CX + RX - 4, CY + 6),
            (CX + RX - 2, BROW - 12),
            (rtip[0] + 14, rtip[1] - 2),
            rtip,
            rmid,
            rnear,
            (px + 2, TOP + 30),
            (px - 2, TOP + 30),
            lnear,
            lmid,
            ltip,
            (ltip[0] - 14, ltip[1] - 2),
            (CX - RX + 2, BROW - 12),
            (CX - RX + 4, CY + 6),
        ]
        d = smooth(outer + inner, 0.45)
        strands = comb(
            rnd,
            lambda t: (px + 6, TOP - 56 + 70 * t),
            lambda t: (rtip[0] + 20 * t - 70 * (1 - t), rtip[1] - 4 - 50 * (1 - t)),
            20,
            bend=-0.6,
            jitter=3,
        )
        strands += comb(
            rnd,
            lambda t: (px - 6, TOP - 56 + 70 * t),
            lambda t: (ltip[0] - 20 * t + 60 * (1 - t), ltip[1] - 4 - 50 * (1 - t)),
            14,
            bend=0.6,
            jitter=3,
        )
        part = f'<path d="M{px},{TOP - 50} L{px},{TOP + 26}" stroke="#fff" stroke-opacity=".4" stroke-width="2.5"/>'
        return d, None, strands, part, 1
    raise KeyError(style)


SKINS_USED = {}


def lightness(hex_color):
    """CIE L* (0 black to 100 white) of an sRGB colour."""
    lin = [
        ((c / 255 + 0.055) / 1.055) ** 2.4 if c / 255 > 0.04045 else c / 255 / 12.92
        for c in (int(hex_color[k : k + 2], 16) for k in (1, 3, 5))
    ]
    y = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
    return 116 * (y ** (1 / 3) if y > 0.008856 else 7.787 * y + 16 / 116) - 16


def svg(style, i):
    rnd = random.Random(f"{style}-{i}")
    skins = SKIN.get(style, STRAIGHT)[i % 3]
    skin = rnd.choice(skins)
    H = rnd.choice(HAIR_DARK if skins is DEEP else HAIR_BROWN)
    b0, b1 = BGS[(sum(map(ord, style)) + i) % len(BGS)]
    shirt = rnd.choice(SHIRTS)
    top, sides, strands, extra, alpha = hair(style, rnd, H)
    shade = f'<radialGradient id="sk" cx=".38" cy=".35" r=".8"><stop offset="0" stop-color="{skin}" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".22"/></radialGradient>'
    side_svg = ""
    if sides:
        o0, o1, fade_to = sides
        side_svg = f'<linearGradient id="fd" x1="0" y1="{TOP + 40}" x2="0" y2="{fade_to}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="{H}" stop-opacity="{o0}"/><stop offset="1" stop-color="{H}" stop-opacity="{o1}"/></linearGradient>'
        side_paint = (
            f'<g clip-path="url(#head)"><path d="M{CX - RX},{TOP + 20} L{CX - RX + 30},{TOP + 20} C{CX - RX + 22},{TOP + 70} {CX - RX + 18},{fade_to - 20} {CX - RX + 12},{fade_to + 10} L{CX - RX},{fade_to + 10} Z '
            f'M{CX + RX},{TOP + 20} L{CX + RX - 30},{TOP + 20} C{CX + RX - 22},{TOP + 70} {CX + RX - 18},{fade_to - 20} {CX + RX - 12},{fade_to + 10} L{CX + RX},{fade_to + 10} Z" fill="url(#fd)"/></g>'
        )
    else:
        side_paint = ""
    clip = (
        extra.startswith("<!--clip-->") or 'stroke="#fff" stroke-opacity=".4"' in extra
    )  # a part line stays inside the hair
    texture = lines(strands, "#000", 2.4, 0.3) + lines(strands[::2], "#fff", 1.8, 0.16)
    SKINS_USED[(style, i)] = skin
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500" width="400" height="500">
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{b0}"/><stop offset="1" stop-color="{b1}"/></linearGradient>
{side_svg}{shade}<clipPath id="head"><ellipse cx="{CX}" cy="{CY}" rx="{RX}" ry="{RY}"/></clipPath>
<clipPath id="hc"><path d="{top}"/></clipPath>
<filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="10"/></filter></defs>
<rect width="400" height="500" fill="url(#bg)"/>
<ellipse cx="{CX}" cy="490" rx="190" ry="120" fill="{shirt}"/>
<path d="M{CX - 36},{CY + 70} L{CX - 40},{CY + 170} Q{CX},{CY + 196} {CX + 40},{CY + 170} L{CX + 36},{CY + 70} Z" fill="{skin}"/>
<path d="M{CX - 40},{CY + 150} Q{CX},{CY + 176} {CX + 40},{CY + 150} L{CX + 40},{CY + 170} Q{CX},{CY + 196} {CX - 40},{CY + 170} Z" fill="#000" opacity=".12"/>
<ellipse cx="{CX - RX + 2}" cy="{CY + 6}" rx="15" ry="25" fill="{skin}"/><ellipse cx="{CX + RX - 2}" cy="{CY + 6}" rx="15" ry="25" fill="{skin}"/>
<ellipse cx="{CX}" cy="{CY}" rx="{RX}" ry="{RY}" fill="{skin}"/>
<ellipse cx="{CX}" cy="{CY}" rx="{RX}" ry="{RY}" fill="url(#sk)"/>
{side_paint}
<path d="M{CX - 46},{CY - 12} q16,-8 30,-2" stroke="{H}" stroke-width="7" stroke-linecap="round" fill="none"/>
<path d="M{CX + 16},{CY - 14} q14,-6 30,2" stroke="{H}" stroke-width="7" stroke-linecap="round" fill="none"/>
<path d="M{CX - 40},{CY + 14} q9,5 18,0 M{CX + 22},{CY + 14} q9,5 18,0" stroke="#000" stroke-opacity=".35" stroke-width="3.5" stroke-linecap="round" fill="none"/>
<path d="M{CX + 2},{CY + 22} q8,22 -4,30" stroke="#000" stroke-opacity=".14" stroke-width="5" stroke-linecap="round" fill="none"/>
<path d="M{CX - 18},{CY + 72} q18,8 36,0" stroke="#000" stroke-opacity=".18" stroke-width="4" stroke-linecap="round" fill="none"/>
<path d="{top}" fill="{H}" fill-opacity="{alpha}"/><g clip-path="url(#hc)">{texture}{extra if clip else ""}</g>{"" if clip else extra}
<ellipse cx="{CX - 40}" cy="{TOP - 6}" rx="60" ry="22" fill="#fff" opacity=".05" filter="url(#soft)"/>
</svg>'''


STYLES = [
    "side_part",
    "split_70_30",
    "split_60_40",
    "curtains",
    "pompadour",
    "brush_back",
    "quiff",
    "faux_hawk",
    "mod_cut",
    "wolf_cut",
    "edgar",
    "textured_crop",
    "crew_cut",
    "buzz_cut",
    "warrior_cut",
    "waves",
    "curly_top",
]
for st in STYLES:
    for i in range(3):
        with open(os.path.join(OUT, f"{st}-{i}.svg"), "w") as f:
            f.write(svg(st, i))
with open(TONES, "w") as f:
    tones = {st: [round(lightness(SKINS_USED[(st, i)]), 1) for i in range(3)] for st in STYLES}
    json.dump(tones, f, indent=2)
    f.write("\n")
print(len(STYLES) * 3, "drawn in", OUT)
