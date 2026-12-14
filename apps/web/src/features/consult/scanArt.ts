/**
 * The result screen's picture: the photo taken when the face was measured, framed exactly
 * like the live camera (the same square from the middle, mirrored), with the mesh and the
 * four measured lines drawn over it, each with its number (ScanResult.tsx explains them).
 * It looks like the scan the client just watched. Drawn on their device; nothing is uploaded.
 */
import { type Landmarks, LANDMARKS, type Point } from "./geometry";
import type { FaceConnections } from "./overlay";

/** The picture's size in canvas pixels: square like the live camera, sharp on phones. */
export const SCAN_SIZE = { width: 720, height: 720 };
/** Lines and numbers drawn this much bolder than at 1 canvas pixel per 2 screen pixels: the
 * picture shows at about 3/4 of the screen's width, smaller than the camera did. */
const BOLD = 1.4;
const GREEN = "rgb(74 222 128)";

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

/** Draw the scan picture on a SCAN_SIZE canvas. */
export function drawScan(
  ctx: CanvasRenderingContext2D,
  photo: CanvasImageSource & { width: number; height: number },
  landmarks: Landmarks,
  connections: FaceConnections | null,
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

  // Numbers: above the forehead for the length, past the right end for each width.
  ctx.font = `600 ${22 * BOLD}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  SCAN_LINES.forEach(({ from, to }, i) => {
    const a = at(LANDMARKS[from]);
    const b = at(LANDMARKS[to]);
    const spot =
      i === 0
        ? { x: a.x, y: Math.max(24 * BOLD, a.y - 34 * BOLD) }
        : { x: Math.min(W - 24 * BOLD, Math.max(a.x, b.x) + 34 * BOLD), y: (a.y + b.y) / 2 };
    ctx.fillStyle = GREEN;
    ctx.beginPath();
    ctx.arc(spot.x, spot.y, 17 * BOLD, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgb(5 46 22)";
    ctx.fillText(String(i + 1), spot.x, spot.y + 1);
  });
}
