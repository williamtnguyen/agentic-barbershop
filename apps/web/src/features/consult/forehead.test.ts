import { describe, expect, it } from "vitest";

import { FOREHEAD_ARC, foreheadArc, foreheadLines, onForeheadArc, TYPICAL_LIFT } from "./forehead";
import { type Landmarks, LANDMARKS, type Point } from "./geometry";

/** A face upright in a square frame: brows at 0.4, the mesh top at 0.3, the chin at 0.8; the
 * forehead arc runs temple (0.25, 0.4) over the top (0.5, 0.3) to temple (0.75, 0.4). */
function face(tilt = 0): Landmarks {
  const pts: Point[] = [];
  const put = (i: number, x: number, y: number) => {
    // turn about the face's middle by `tilt` radians
    const [cx, cy] = [0.5, 0.55];
    const [dx, dy] = [x - cx, y - cy];
    pts[i] = { x: cx + dx * Math.cos(tilt) - dy * Math.sin(tilt), y: cy + dx * Math.sin(tilt) + dy * Math.cos(tilt) };
  };
  FOREHEAD_ARC.forEach((index, i) => {
    const a = Math.PI * (i / (FOREHEAD_ARC.length - 1));
    put(index, 0.5 - 0.25 * Math.cos(a), 0.4 - 0.1 * Math.sin(a));
  });
  put(LANDMARKS.glabella, 0.5, 0.4);
  put(LANDMARKS.chin, 0.5, 0.8);
  return pts;
}

describe("foreheadArc", () => {
  it("lifts the middle of the forehead by a typical share when the hairline isn't known", () => {
    const arc = foreheadArc(face(), 1)!;
    const mid = FOREHEAD_ARC.indexOf(LANDMARKS.foreheadTop);
    expect(arc[mid].y).toBeCloseTo(0.3 - TYPICAL_LIFT * 0.1);
    expect(arc[mid].x).toBeCloseTo(0.5);
    // the temples stay put, so the outline still meets the sides of the face
    expect(arc[0]).toMatchObject({ x: expect.closeTo(0.25), y: expect.closeTo(0.4) });
    expect(arc.at(-1)).toMatchObject({ x: expect.closeTo(0.75), y: expect.closeTo(0.4) });
  });

  it("lifts it to the hairline when one was found", () => {
    // hairline at 0.22: (brows - hairline) / (chin - hairline) = 0.18 / 0.58
    const arc = foreheadArc(face(), 1, { upperThirdOfFace: 0.18 / 0.58, templeRecession: 0 })!;
    expect(arc[FOREHEAD_ARC.indexOf(LANDMARKS.foreheadTop)].y).toBeCloseTo(0.22);
  });

  it("doesn't run off the head on a stray reading, or lift a hairline below the mesh", () => {
    const high = foreheadArc(face(), 1, { upperThirdOfFace: 0.9, templeRecession: 0 })!;
    expect(high[FOREHEAD_ARC.indexOf(LANDMARKS.foreheadTop)].y).toBeCloseTo(0.3 - 1.2 * 0.1);
    const low = foreheadArc(face(), 1, { upperThirdOfFace: 0.07 / 0.47, templeRecession: 0 })!; // hairline at 0.33
    expect(low[FOREHEAD_ARC.indexOf(LANDMARKS.foreheadTop)].y).toBeCloseTo(0.3);
  });

  it("lifts along the head's own up when it's tilted", () => {
    const tilt = 0.3;
    const arc = foreheadArc(face(tilt), 1)!;
    const top = face(tilt)[LANDMARKS.foreheadTop];
    const moved = arc[FOREHEAD_ARC.indexOf(LANDMARKS.foreheadTop)];
    // straight up in the head's frame is (sin, -cos) of the tilt
    expect((moved.x - top.x) / (moved.y - top.y)).toBeCloseTo(Math.sin(tilt) / -Math.cos(tilt));
  });

  it("is null without the points", () => {
    expect(foreheadArc([], 1)).toBeNull();
  });
});

describe("foreheadLines", () => {
  it("draws the new outline and fills the forehead like the mesh", () => {
    const pts = face();
    const { outline, mesh } = foreheadLines(pts, foreheadArc(pts, 1)!);
    expect(outline).toHaveLength(FOREHEAD_ARC.length);
    expect(mesh).toHaveLength(FOREHEAD_ARC.length * 3 - 2);
    expect(onForeheadArc(109, 10)).toBe(true);
    expect(onForeheadArc(10, 152)).toBe(false);
  });
});
