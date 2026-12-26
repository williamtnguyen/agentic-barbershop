/**
 * The forehead above the face mesh. MediaPipe's mesh stops partway up the forehead, so drawn
 * as it is the face looks cut off. This lifts the top of the face outline, temple to temple,
 * up to the hairline when the hair segmenter found it (hairline.ts), or by a typical share of
 * the forehead when it didn't: most in the middle, none at the temples, along the head's own
 * up (so a tilted head works). Only the drawing uses it; the measurements stay on the mesh.
 */

import { type Landmarks, LANDMARKS, type Point } from "./geometry";
import type { Hairline } from "./hairline";

/** The top of the face outline, temple to temple, through the top of the mesh. */
export const FOREHEAD_ARC = [127, 162, 21, 54, 103, 67, 109, 10, 338, 297, 332, 284, 251, 389, 356] as const;

const ON_ARC = new Set<number>(FOREHEAD_ARC);

/** Whether a mesh line runs along the top of the outline (it's redrawn higher). */
export const onForeheadArc = (start: number, end: number) => ON_ARC.has(start) && ON_ARC.has(end);

/** The lift in the middle when the hairline isn't known, as a share of brows-to-mesh-top. */
export const TYPICAL_LIFT = 0.4;
/** The most it lifts, as that share, so a stray hairline reading can't run off the head. */
const MOST_LIFT = 1.2;

/**
 * The forehead arc lifted to the hairline, in the landmarks' own coordinates (fractions of
 * the frame). `aspect` is the frame's width over its height. Null without the points.
 */
export function foreheadArc(landmarks: Landmarks, aspect: number, hairline?: Hairline | null): Point[] | null {
  const top = landmarks[LANDMARKS.foreheadTop];
  const brows = landmarks[LANDMARKS.glabella];
  const chin = landmarks[LANDMARKS.chin];
  if (!top || !brows || !chin || FOREHEAD_ARC.some((i) => !landmarks[i])) return null;
  // Work in a square space (x by the aspect), so directions and lengths aren't stretched.
  const sq = (p: Point) => ({ x: p.x * aspect, y: p.y });
  const t = sq(top);
  const b = sq(brows);
  const c = sq(chin);
  const len = Math.hypot(t.x - c.x, t.y - c.y) || 1;
  const up = { x: (t.x - c.x) / len, y: (t.y - c.y) / len };
  const forehead = Math.hypot(t.x - b.x, t.y - b.y);

  let lift = TYPICAL_LIFT * forehead;
  if (hairline && hairline.upperThirdOfFace < 1) {
    // upperThirdOfFace = (brows - hairline) / (chin - hairline), heights down the frame.
    const u = hairline.upperThirdOfFace;
    const hairY = (brows.y - u * chin.y) / (1 - u);
    lift = up.y < 0 ? (top.y - hairY) / -up.y : 0;
  }
  lift = Math.min(Math.max(lift, 0), MOST_LIFT * forehead);

  const n = FOREHEAD_ARC.length;
  return FOREHEAD_ARC.map((index, i) => {
    const p = sq(landmarks[index]);
    const w = Math.sin((Math.PI * i) / (n - 1)) ** 1.3; // the middle most, the temples not at all
    return { x: (p.x + up.x * lift * w) / aspect, y: p.y + up.y * lift * w };
  });
}

/** What to draw for the forehead: its new outline, and faint lines filling it like the mesh. */
export function foreheadLines(landmarks: Landmarks, lifted: Point[]): { outline: Point[]; mesh: [Point, Point][] } {
  const mesh: [Point, Point][] = [];
  const base = FOREHEAD_ARC.map((i) => landmarks[i]);
  const mid = base.map((p, i) => ({ x: (p.x + lifted[i].x) / 2, y: (p.y + lifted[i].y) / 2 }));
  for (let i = 0; i < base.length; i++) {
    mesh.push([base[i], lifted[i]]); // up from the mesh
    if (i > 0) {
      mesh.push([base[i - 1], base[i]]); // the old top, now inside the face
      mesh.push([mid[i - 1], mid[i]]); // a row halfway up
    }
  }
  return { outline: lifted, mesh };
}
