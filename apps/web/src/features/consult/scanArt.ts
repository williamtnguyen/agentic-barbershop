/**
 * The result screen's picture: the photo taken when the face was measured, framed exactly
 * like the live camera (the same square from the middle, mirrored), with the mesh and the
 * four measured lines drawn over it, each with its ratio (ScanResult.tsx explains them).
 * It looks like the scan the client just watched. Drawn on their device; nothing is uploaded.
 */
import { type Landmarks, LANDMARKS, type Point } from "./geometry";
import type { FaceConnections } from "./overlay";

/** The picture's size in canvas pixels: square like the live camera, sharp on phones. */
export const SCAN_SIZE = { width: 720, height: 720 };
/** Lines and labels drawn this much bolder than at 1 canvas pixel per 2 screen pixels: the
 * picture shows at a little under half the screen's width, beside its explanations. */
const BOLD = 2.2;
const GREEN = "rgb(74 222 128)";
/** The ratio labels: about 11px tall on a phone. */
const LABEL_FONT = 50;
const LABEL_HEIGHT = 70;

/** The measured lines, in the order ScanResult numbers them. */
export const SCAN_LINES: { from: keyof typeof LANDMARKS; to: keyof typeof LANDMARKS }[] = [
  { from: "foreheadTop", to: "chin" }, // 1 face length
  { from: "cheekLeft", to: "cheekRight" }, // 2 cheekbones
  { from: "foreheadLeft", to: "foreheadRight" }, // 3 forehead
  { from: "jawLeft", to: "jawRight" }, // 4 jaw
];

export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The part of the photo (in its pixels) to show: the square from its middle, which is what
 * the live camera showed (it fills a square box, cropping the photo's longer side evenly).
 */
export function scanCrop(photoWidth: number, photoHeight: number): Crop {
  const side = Math.min(photoWidth, photoHeight);
  return { x: (photoWidth - side) / 2, y: (photoHeight - side) / 2, width: side, height: side };
}

/** Where a face point lands on the picture: cropped, scaled and mirrored. */
export function toScan(p: Point, crop: Crop, photoWidth: number, photoHeight: number): Point {
  const x = (p.x * photoWidth - crop.x) / crop.width;
  const y = (p.y * photoHeight - crop.y) / crop.height;
  return { x: (1 - x) * SCAN_SIZE.width, y: y * SCAN_SIZE.height };
}

/** Where each line's label goes: above the forehead for the length, on the middle of each
 * width (down the face's centre line, so the four read top to bottom). */
export function labelSpots(at: (i: number) => Point): Point[] {
  return SCAN_LINES.map(({ from, to }, i) => {
    const a = at(LANDMARKS[from]);
    const b = at(LANDMARKS[to]);
    return i === 0
      ? { x: a.x, y: Math.max(LABEL_HEIGHT / 2 + 8, a.y - LABEL_HEIGHT / 2 - 14 * BOLD) }
      : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  });
}

/** Draw the scan picture on a SCAN_SIZE canvas, with `labels` (one per SCAN_LINES) on the lines. */
export function drawScan(
  ctx: CanvasRenderingContext2D,
  photo: CanvasImageSource & { width: number; height: number },
  landmarks: Landmarks,
  connections: FaceConnections | null,
  labels: string[],
) {
  const { width: W, height: H } = SCAN_SIZE;
  const crop = scanCrop(photo.width, photo.height);
  const at = (i: number) => toScan(landmarks[i], crop, photo.width, photo.height);

  ctx.clearRect(0, 0, W, H);
  ctx.save();
  ctx.translate(W, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(photo, crop.x, crop.y, crop.width, crop.height, 0, 0, W, H);
  ctx.restore();
  // Darken a little so the lines read on any skin tone and light.
  ctx.fillStyle = "rgb(0 0 0 / 0.28)";
  ctx.fillRect(0, 0, W, H);

  ctx.lineCap = "round";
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
    ctx.stroke();
    ctx.lineWidth = 1.6 * BOLD;
    ctx.strokeStyle = "rgb(255 255 255 / 0.75)";
    ctx.beginPath();
    for (const { start, end } of connections.contours) {
      if (!landmarks[start] || !landmarks[end]) continue;
      const a = at(start);
      const b = at(end);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
  }

  // The measured lines: length dashed, widths solid, a dot at each end.
  ctx.strokeStyle = GREEN;
  ctx.fillStyle = GREEN;
  ctx.lineWidth = 3 * BOLD;
  SCAN_LINES.forEach(({ from, to }, i) => {
    const a = at(LANDMARKS[from]);
    const b = at(LANDMARKS[to]);
    ctx.setLineDash(i === 0 ? [10 * BOLD, 9 * BOLD] : []);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const p of [a, b]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5 * BOLD, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  // Each ratio on its line, in a green pill that keeps it inside the picture.
  ctx.font = `600 ${LABEL_FONT}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  labelSpots(at).forEach((spot, i) => {
    const text = labels[i];
    if (!text) return;
    const w = ctx.measureText(text).width + 34;
    const x = Math.min(W - w / 2 - 8, Math.max(w / 2 + 8, spot.x));
    const y = Math.min(H - LABEL_HEIGHT / 2 - 8, Math.max(LABEL_HEIGHT / 2 + 8, spot.y));
    ctx.fillStyle = GREEN;
    pill(ctx, x - w / 2, y - LABEL_HEIGHT / 2, w, LABEL_HEIGHT);
    ctx.fill();
    ctx.fillStyle = "rgb(5 46 22)";
    ctx.fillText(text, x, y + 2);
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
