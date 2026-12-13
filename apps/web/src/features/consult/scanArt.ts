/**
 * The result screen's picture: the photo taken when the face was measured, cropped to the
 * face, with the mesh and the four measured lines drawn over it, each with its number
 * (ScanResult.tsx explains them). Mirrored like the live camera, so it looks like the
 * scan the client just watched. Drawn on the client's own device; nothing is uploaded.
 */
import { type Landmarks, LANDMARKS, type Point } from "./geometry";
import type { FaceConnections } from "./overlay";

/** The picture's size in canvas pixels (4:5, sharp on phone screens). */
export const SCAN_SIZE = { width: 720, height: 900 };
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
 * The part of the photo (in its pixels) to show: the face with room around it, at the
 * picture's 4:5 shape, kept inside the photo.
 */
export function scanCrop(landmarks: Landmarks, photoWidth: number, photoHeight: number): Crop {
  const xs = landmarks.map((p) => p.x * photoWidth);
  const ys = landmarks.map((p) => p.y * photoHeight);
  const [left, right] = [Math.min(...xs), Math.max(...xs)];
  const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
  const aspect = SCAN_SIZE.width / SCAN_SIZE.height;
  // The face fills about 70% of the height; widen or heighten to the picture's shape.
  let height = (bottom - top) / 0.7;
  let width = height * aspect;
  if (width < (right - left) / 0.8) {
    width = (right - left) / 0.8;
    height = width / aspect;
  }
  // Too big for the photo: shrink, keeping the shape.
  const fit = Math.min(1, photoWidth / width, photoHeight / height);
  width *= fit;
  height *= fit;
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
  return {
    x: clamp((left + right) / 2 - width / 2, 0, photoWidth - width),
    // A little more room above, for the hair.
    y: clamp((top + bottom) / 2 - height * 0.53, 0, photoHeight - height),
    width,
    height,
  };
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
  const crop = scanCrop(landmarks, photo.width, photo.height);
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
    ctx.lineWidth = 0.8;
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
    ctx.lineWidth = 1.6;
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
  ctx.lineWidth = 3;
  SCAN_LINES.forEach(({ from, to }, i) => {
    const a = at(LANDMARKS[from]);
    const b = at(LANDMARKS[to]);
    ctx.setLineDash(i === 0 ? [10, 9] : []);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const p of [a, b]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  // Numbers: above the forehead for the length, past the right end for each width.
  ctx.font = "600 22px ui-sans-serif, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  SCAN_LINES.forEach(({ from, to }, i) => {
    const a = at(LANDMARKS[from]);
    const b = at(LANDMARKS[to]);
    const spot =
      i === 0
        ? { x: a.x, y: Math.max(24, a.y - 34) }
        : { x: Math.min(W - 24, Math.max(a.x, b.x) + 34), y: (a.y + b.y) / 2 };
    ctx.fillStyle = GREEN;
    ctx.beginPath();
    ctx.arc(spot.x, spot.y, 17, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgb(5 46 22)";
    ctx.fillText(String(i + 1), spot.x, spot.y + 1);
  });
}
