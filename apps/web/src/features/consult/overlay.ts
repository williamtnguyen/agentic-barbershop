/**
 * The live face overlay: a faint full mesh, brighter contours in the status colour, and
 * the lines the consult actually measures, so the client can see what's being read.
 *
 * Drawn on a canvas the size of the video frame, mirrored by CSS along with the video, so
 * nothing here draws text.
 */

import { foreheadArc, foreheadLines, onForeheadArc } from "./forehead";
import { type Landmarks, LANDMARKS, type Point } from "./geometry";

export interface Connection {
  start: number;
  end: number;
}

export interface FaceConnections {
  mesh: Connection[];
  contours: Connection[];
  irises: Connection[];
}

export interface OverlayState {
  /** The frame passes every check. */
  ok: boolean;
  /** 0 to 1: how far through the hold-still second. */
  progress: number;
}

export const COLORS = {
  adjusting: "245 158 11", // amber
  good: "34 197 94", // green
  guide: "255 255 255",
};

/** The measured distances, drawn as guide lines (see geometry.ts). */
export const GUIDES: [keyof typeof LANDMARKS, keyof typeof LANDMARKS][] = [
  ["foreheadLeft", "foreheadRight"],
  ["cheekLeft", "cheekRight"],
  ["jawLeft", "jawRight"],
  ["foreheadTop", "chin"],
];

function strokeConnections(
  ctx: CanvasRenderingContext2D,
  landmarks: Landmarks,
  connections: Connection[],
  width: number,
  height: number,
) {
  ctx.beginPath();
  for (const { start, end } of connections) {
    const a = landmarks[start];
    const b = landmarks[end];
    if (!a || !b) continue;
    ctx.moveTo(a.x * width, a.y * height);
    ctx.lineTo(b.x * width, b.y * height);
  }
  ctx.stroke();
}

function strokeSegments(ctx: CanvasRenderingContext2D, segments: [Point, Point][], width: number, height: number) {
  ctx.beginPath();
  for (const [a, b] of segments) {
    ctx.moveTo(a.x * width, a.y * height);
    ctx.lineTo(b.x * width, b.y * height);
  }
  ctx.stroke();
}

function strokeLine(ctx: CanvasRenderingContext2D, points: Point[], width: number, height: number) {
  ctx.beginPath();
  points.forEach((p, i) => (i ? ctx.lineTo(p.x * width, p.y * height) : ctx.moveTo(p.x * width, p.y * height)));
  ctx.stroke();
}

export function drawFace(
  ctx: CanvasRenderingContext2D,
  landmarks: Landmarks | null,
  connections: FaceConnections,
  { ok, progress }: OverlayState,
) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  if (!landmarks) return;

  const unit = width / 900; // line widths scale with the frame
  // The mesh stops partway up the forehead: draw the forehead up to a typical hairline.
  const lifted = foreheadArc(landmarks, width / height);
  const forehead = lifted ? foreheadLines(landmarks, lifted) : null;
  const contours = forehead ? connections.contours.filter((c) => !onForeheadArc(c.start, c.end)) : connections.contours;
  const status = ok ? COLORS.good : COLORS.adjusting;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // 1. The full mesh: faint, filling in as the hold-still second completes.
  ctx.save();
  ctx.lineWidth = Math.max(0.5, 0.7 * unit);
  ctx.strokeStyle = `rgb(${ok ? COLORS.good : COLORS.guide} / ${0.16 + 0.24 * progress})`;
  strokeConnections(ctx, landmarks, connections.mesh, width, height);
  if (forehead) strokeSegments(ctx, forehead.mesh, width, height);
  ctx.restore();

  // 2. Eyes, brows, lips and the face outline, with a soft glow in the status colour.
  ctx.save();
  ctx.lineWidth = Math.max(1, 1.8 * unit);
  ctx.strokeStyle = `rgb(${status} / 0.95)`;
  ctx.shadowColor = `rgb(${status} / 0.8)`;
  ctx.shadowBlur = 8 * unit;
  strokeConnections(ctx, landmarks, contours, width, height);
  if (forehead) strokeLine(ctx, forehead.outline, width, height);
  strokeConnections(ctx, landmarks, connections.irises, width, height);
  ctx.restore();

  // 3. What's measured: dashed guide lines with a dot at each measured point.
  ctx.save();
  ctx.lineWidth = Math.max(1, 1.4 * unit);
  ctx.strokeStyle = `rgb(${COLORS.guide} / 0.85)`;
  ctx.setLineDash([6 * unit, 5 * unit]);
  ctx.beginPath();
  for (const [from, to] of GUIDES) {
    const a = landmarks[LANDMARKS[from]];
    const b = landmarks[LANDMARKS[to]];
    ctx.moveTo(a.x * width, a.y * height);
    ctx.lineTo(b.x * width, b.y * height);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = `rgb(${status})`;
  ctx.strokeStyle = "rgb(255 255 255)";
  ctx.lineWidth = Math.max(1, 1.2 * unit);
  for (const name of new Set(GUIDES.flat())) {
    const p = landmarks[LANDMARKS[name]];
    ctx.beginPath();
    ctx.arc(p.x * width, p.y * height, Math.max(2.5, 4 * unit), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}
