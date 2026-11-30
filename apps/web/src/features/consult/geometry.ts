/**
 * Face measurements from MediaPipe Face Landmarker points.
 *
 * MediaPipe returns 478 points with x and y as fractions of the image's width and height.
 * Everything here converts to pixels first (otherwise a non-square frame would stretch
 * the face), measures distances between chosen points, and reports ratios of distances,
 * so moving closer to the camera, or shifting or tilting the head in the frame, doesn't
 * change them. Head turn does change widths, which is why the capture only accepts
 * frames facing the camera (see quality.ts).
 */

export interface Point {
  x: number;
  y: number;
  z?: number;
}

/** MediaPipe face mesh indices for the points we measure. */
export const LANDMARKS = {
  foreheadTop: 10, // highest point of the mesh, below the hairline
  glabella: 9, // between the brows
  subnasale: 2, // where the nose meets the upper lip
  lowerLip: 17,
  chin: 152,
  noseTip: 1,
  cheekLeft: 234,
  cheekRight: 454,
  foreheadLeft: 54,
  foreheadRight: 284,
  templeLeft: 227, // the prototype's "jaw" points; kept for its classifier
  templeRight: 447,
  jawLeft: 172, // jaw angles
  jawRight: 397,
  chinLeft: 176,
  chinRight: 400,
  ramusLeft: 132, // up the jaw line toward the ear, for the jaw angle
  ramusRight: 361,
  eyeOuterLeft: 33,
  eyeOuterRight: 263,
} as const;

export interface FaceMeasurements {
  /** Forehead-top-to-chin length over cheekbone width. */
  lengthToCheekWidth: number;
  foreheadToCheekWidth: number;
  jawToCheekWidth: number;
  chinToJawWidth: number;
  /** Prototype ratio: temple width over cheekbone width. */
  templeToCheekWidth: number;
  /** Degrees at the jaw corner between the jaw line and the chin; lower is more angular. */
  jawAngleDeg: number;
  /** Lower lip to chin, over forehead-top-to-chin length. */
  chinLengthToFaceLength: number;
  /** Lower face (nose base to chin) over mid face (brows to nose base). */
  lowerToMiddleThird: number;
}

export type Landmarks = readonly Point[];

const toPixels = (p: Point, width: number, height: number): Point => ({ x: p.x * width, y: p.y * height });

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Angle ABC in degrees. */
function angleAt(a: Point, b: Point, c: Point) {
  const v1 = { x: a.x - b.x, y: a.y - b.y };
  const v2 = { x: c.x - b.x, y: c.y - b.y };
  const cos = (v1.x * v2.x + v1.y * v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y));
  return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
}

/** Pixel position of a named point. */
export function pointAt(landmarks: Landmarks, name: keyof typeof LANDMARKS, width: number, height: number) {
  return toPixels(landmarks[LANDMARKS[name]], width, height);
}

export function measure(landmarks: Landmarks, width: number, height: number): FaceMeasurements {
  const p = (name: keyof typeof LANDMARKS) => pointAt(landmarks, name, width, height);
  const cheekWidth = distance(p("cheekLeft"), p("cheekRight"));
  const jawWidth = distance(p("jawLeft"), p("jawRight"));
  const faceLength = distance(p("foreheadTop"), p("chin"));
  const jawAngle = (angleAt(p("ramusLeft"), p("jawLeft"), p("chin")) + angleAt(p("ramusRight"), p("jawRight"), p("chin"))) / 2;

  return {
    lengthToCheekWidth: faceLength / cheekWidth,
    foreheadToCheekWidth: distance(p("foreheadLeft"), p("foreheadRight")) / cheekWidth,
    jawToCheekWidth: jawWidth / cheekWidth,
    chinToJawWidth: distance(p("chinLeft"), p("chinRight")) / jawWidth,
    templeToCheekWidth: distance(p("templeLeft"), p("templeRight")) / cheekWidth,
    jawAngleDeg: jawAngle,
    chinLengthToFaceLength: distance(p("lowerLip"), p("chin")) / faceLength,
    lowerToMiddleThird: distance(p("subnasale"), p("chin")) / distance(p("glabella"), p("subnasale")),
  };
}

/** Median of each measurement across frames, which ignores blinks and jitter. */
export function medianOf<T extends object>(frames: readonly T[]): T {
  const keys = Object.keys(frames[0]) as (keyof T)[];
  const out = {} as T;
  for (const key of keys) {
    const sorted = frames.map((f) => f[key] as number).sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    out[key] = (sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2) as T[keyof T];
  }
  return out;
}
