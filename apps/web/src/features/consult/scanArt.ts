/**
 * The result screen's picture: the photo taken when the face was measured, mirrored like
 * the live camera, with the mesh and the four measured lines drawn over it. The photo fills
 * the left of the picture (cropped to the face's height, centred on the face) and fades out
 * on its right into the page; the ratios stand there, off the face, on the page's own
 * colour, each with a pointer to the point it measures (ScanResult.tsx explains them).
 * Drawn on the device; nothing is uploaded.
 */
import { foreheadArc, foreheadLines, onForeheadArc } from "./forehead";
import { type Landmarks, LANDMARKS, type Point } from "./geometry";
import type { Hairline } from "./hairline";
import type { FaceConnections } from "./overlay";

/** The picture's size in canvas pixels: square, sharp on phones. */
export const SCAN_SIZE = { width: 720, height: 720 };
/** The photo's share of the picture's width; the strip to its right holds the ratios. */
const PHOTO_SHARE = 0.875;
export const PHOTO_WIDTH = Math.round(SCAN_SIZE.width * PHOTO_SHARE);
/** Lines and labels drawn this much bolder than at 1 canvas pixel per 2 screen pixels: the
 * picture shows at a little under half the screen's width, beside its explanations. */
const BOLD = 2.2;
const GREEN = "rgb(74 222 128)";
/** The ratio labels: about 11px tall on a phone. */
const LABEL_FONT = 50;
const LABEL_HEIGHT = 70;

/** The measured lines, in the order ScanResult numbers them. */
export const SCAN_LINES: { from: keyof typeof LANDMARKS; to: keyof typeof LANDMARKS }[] = [
  // Top to bottom, like the face: the length (from the top), forehead, cheekbones, jaw.
  { from: "foreheadTop", to: "chin" }, // 1 face length
  { from: "foreheadLeft", to: "foreheadRight" }, // 2 forehead
  { from: "cheekLeft", to: "cheekRight" }, // 3 cheekbones
  { from: "jawLeft", to: "jawRight" }, // 4 jaw
];

export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The part of the photo (in its pixels) to show: as tall as the square the live camera
 * showed (from the photo's middle), and PHOTO_SHARE as wide, centred on the face (`faceX`,
 * a share of the photo's width) as far as the photo allows.
 */
export function scanCrop(photoWidth: number, photoHeight: number, faceX = 0.5): Crop {
  const side = Math.min(photoWidth, photoHeight);
  const width = side * PHOTO_SHARE;
  const x = Math.min(photoWidth - width, Math.max(0, faceX * photoWidth - width / 2));
  return { x, y: (photoHeight - side) / 2, width, height: side };
}

/** Where a face point lands on the picture: cropped, scaled and mirrored into the photo's part. */
export function toScan(p: Point, crop: Crop, photoWidth: number, photoHeight: number): Point {
  const x = (p.x * photoWidth - crop.x) / crop.width;
  const y = (p.y * photoHeight - crop.y) / crop.height;
  return { x: (1 - x) * PHOTO_WIDTH, y: y * SCAN_SIZE.height };
}

/** Gap between stacked labels, and from the picture's edge. */
const LABEL_GAP = 14;
const EDGE = 12;

export interface PlacedLabel {
  /** The point the label points to: the length line's top, or a width line's right end. */
  anchor: Point;
  /** The label's centre. */
  x: number;
  y: number;
  width: number;
}

/**
 * Stack centres at least `gap` apart, each as close to where it wants to be as it can,
 * within [top, bottom]: push down past the one above, then back up if the last ran over.
 */
export function stack(wanted: number[], gap: number, top: number, bottom: number): number[] {
  const order = wanted.map((y, i) => [y, i]).sort((a, b) => a[0] - b[0]);
  const placed: number[] = [];
  order.forEach(([y], k) => placed.push(Math.max(y, top, k ? placed[k - 1] + gap : top)));
  for (let k = placed.length - 1; k >= 0; k--) {
    placed[k] = Math.min(placed[k], k === placed.length - 1 ? bottom : placed[k + 1] - gap);
  }
  const out: number[] = [];
  order.forEach(([, i], k) => (out[i] = placed[k]));
  return out;
}

/** Where each line's label goes: right-aligned in the strip right of the photo, at the
 * height of the point it measures, moved apart where two would overlap. */
export function placeLabels(at: (i: number) => Point, widths: number[]): PlacedLabel[] {
  const anchors = SCAN_LINES.map(({ from, to }, i) => {
    const a = at(LANDMARKS[from]);
    const b = at(LANDMARKS[to]);
    if (i === 0) return a.y <= b.y ? a : b; // the length: its top
    return a.x >= b.x ? a : b; // a width: its right end
  });
  const half = LABEL_HEIGHT / 2;
  const ys = stack(
    anchors.map((p) => p.y),
    LABEL_HEIGHT + LABEL_GAP,
    half + EDGE,
    SCAN_SIZE.height - half - EDGE,
  );
  return anchors.map((anchor, i) => ({
    anchor,
    x: SCAN_SIZE.width - EDGE - widths[i] / 2,
    y: ys[i],
    width: widths[i],
  }));
}

/** The page's colours the labels use (they sit on the page, not the photo). */
export interface Ink {
  /** Pills and pointers. */
  accent: string;
  /** Text on a pill. */
  onAccent: string;
}

/** How far the photo's right edge fades into the page, in canvas pixels. */
const FADE = 220;
/** The photo's rounded corners on the left, in canvas pixels (about 8px on a phone). */
const CORNER = 38;

/**
 * Draw the scan picture on a SCAN_SIZE canvas, with `labels` (one per SCAN_LINES) on the
 * lines. `reveal` draws the lines on one after another (ScanResult.tsx): 1.5 is the first
 * line with its label and half the second; the default is all of them.
 */
export function drawScan(
  ctx: CanvasRenderingContext2D,
  photo: CanvasImageSource & { width: number; height: number },
  landmarks: Landmarks,
  connections: FaceConnections | null,
  labels: string[],
  ink: Ink,
  hairline: Hairline | null = null,
  reveal: number = SCAN_LINES.length,
) {
  const shown = (i: number) => Math.min(1, Math.max(0, reveal - i));
  const { width: W, height: H } = SCAN_SIZE;
  const faceX = (landmarks[LANDMARKS.cheekLeft].x + landmarks[LANDMARKS.cheekRight].x) / 2;
  const crop = scanCrop(photo.width, photo.height, faceX);
  const at = (i: number) => toScan(landmarks[i], crop, photo.width, photo.height);

  ctx.clearRect(0, 0, W, H);
  ctx.save();
  ctx.beginPath();
  // The face's drawing stays on the photo, rounded on the left.
  ctx.moveTo(PHOTO_WIDTH, 0);
  ctx.lineTo(CORNER, 0);
  ctx.arcTo(0, 0, 0, CORNER, CORNER);
  ctx.lineTo(0, H - CORNER);
  ctx.arcTo(0, H, CORNER, H, CORNER);
  ctx.lineTo(PHOTO_WIDTH, H);
  ctx.closePath();
  ctx.clip();
  ctx.save();
  ctx.translate(PHOTO_WIDTH, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(photo, crop.x, crop.y, crop.width, crop.height, 0, 0, PHOTO_WIDTH, H);
  ctx.restore();
  // Darken a little so the lines read on any skin tone and light.
  ctx.fillStyle = "rgb(0 0 0 / 0.28)";
  ctx.fillRect(0, 0, PHOTO_WIDTH, H);

  ctx.lineCap = "round";
  // The mesh stops partway up the forehead: draw the forehead up to the hairline (when found).
  const lifted = foreheadArc(landmarks, photo.width / photo.height, hairline);
  const forehead = lifted ? foreheadLines(landmarks, lifted) : null;
  if (connections) {
    ctx.lineWidth = 0.8 * BOLD;
    ctx.strokeStyle = "rgb(255 255 255 / 0.28)";
    ctx.beginPath();
    for (const { start, end } of connections.mesh) {
      if (!landmarks[start] || !landmarks[end]) continue;
      const a = at(start);
      const b = at(end);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    for (const [p, q] of forehead?.mesh ?? []) {
      const a = toScan(p, crop, photo.width, photo.height);
      const b = toScan(q, crop, photo.width, photo.height);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
    ctx.lineWidth = 1.6 * BOLD;
    ctx.strokeStyle = "rgb(255 255 255 / 0.75)";
    ctx.beginPath();
    for (const { start, end } of connections.contours) {
      if (!landmarks[start] || !landmarks[end] || (forehead && onForeheadArc(start, end))) continue;
      const a = at(start);
      const b = at(end);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    forehead?.outline.forEach((p, i) => {
      const a = toScan(p, crop, photo.width, photo.height);
      if (i) ctx.lineTo(a.x, a.y);
      else ctx.moveTo(a.x, a.y);
    });
    ctx.stroke();
  }

  // The measured lines: length dashed, widths solid, a dot at each end.
  ctx.strokeStyle = GREEN;
  ctx.fillStyle = GREEN;
  ctx.lineWidth = 3 * BOLD;
  SCAN_LINES.forEach(({ from, to }, i) => {
    const part = shown(i);
    if (part <= 0) return;
    const a = at(LANDMARKS[from]);
    const end = at(LANDMARKS[to]);
    // Drawn from one end toward the other, an ease-out so it lands softly.
    const t = 1 - (1 - part) ** 2;
    const b = { x: a.x + (end.x - a.x) * t, y: a.y + (end.y - a.y) * t };
    ctx.setLineDash(i === 0 ? [10 * BOLD, 9 * BOLD] : []);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const p of part >= 1 ? [a, b] : [a]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5 * BOLD, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  // Fade the photo (and what's drawn on it) out on the right, into the page.
  ctx.globalCompositeOperation = "destination-out";
  const edge = ctx.createLinearGradient(PHOTO_WIDTH - FADE, 0, PHOTO_WIDTH, 0);
  edge.addColorStop(0, "rgb(0 0 0 / 0)");
  edge.addColorStop(0.5, "rgb(0 0 0 / 0.35)");
  edge.addColorStop(1, "rgb(0 0 0 / 1)");
  ctx.fillStyle = edge;
  ctx.fillRect(PHOTO_WIDTH - FADE, 0, FADE, H);
  ctx.globalCompositeOperation = "source-over";
  ctx.restore(); // the clip

  // The ratios in the strip, each pointing to the point it measures.

  ctx.font = `600 ${LABEL_FONT}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const widths = labels.map((text) => (text ? ctx.measureText(text).width + 34 : 0));
  placeLabels(at, widths).forEach(({ anchor, x, y, width }, i) => {
    const text = labels[i];
    // A line's label fades in as the line lands.
    const alpha = Math.min(1, Math.max(0, (shown(i) - 0.7) / 0.3));
    if (!text || alpha <= 0) return;
    ctx.globalAlpha = alpha;
    const left = x - width / 2;
    // The pointer: out to the right from the point, then over to the label.
    if (anchor.x < left - 16) {
      ctx.strokeStyle = ink.accent;
      ctx.lineWidth = 1.2 * BOLD;
      ctx.globalAlpha = 0.85 * alpha;
      ctx.beginPath();
      ctx.moveTo(anchor.x, anchor.y);
      const elbow = Math.max(anchor.x + 10, left - 26);
      ctx.lineTo(elbow, y);
      ctx.lineTo(left, y);
      ctx.stroke();
      ctx.globalAlpha = alpha;
    }
    ctx.fillStyle = ink.accent;
    pill(ctx, left, y - LABEL_HEIGHT / 2, width, LABEL_HEIGHT);
    ctx.fill();
    ctx.fillStyle = ink.onAccent;
    ctx.fillText(text, x, y + 2);
    ctx.globalAlpha = 1;
  });
}

/** A pill-shaped path (arcs, for iPhones older than canvas roundRect). */
function pill(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const r = h / 2;
  ctx.beginPath();
  ctx.arc(x + r, y + r, r, Math.PI / 2, (Math.PI * 3) / 2);
  ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.closePath();
}
