/**
 * How light the client's skin looks in the scan photo, to show each style's drawing on the
 * closest of its three skin tones (src/lib/styleArt.ts). Worked out on the phone from the
 * photo already taken; nothing is sent or kept.
 *
 * Patches on both cheeks are read (away from the brows, nose and lips, and below where hair
 * falls), each pixel's lightness taken as CIE L*, and the median used so a highlight or a
 * shadow doesn't swing it. A photo's lighting moves the number, so it's only used to pick
 * light, medium or deep, not anything finer.
 */
import type { Landmarks } from "./geometry";

/** Cheek points of the MediaPipe face mesh: the middle, lower and upper cheek on each side. */
export const CHEEK_POINTS = [50, 280, 205, 425, 117, 346] as const;

/** Photo lightness to the drawings' scale: light skin reads lighter than 64 in a typical
 * phone photo, deep skin darker than 44. Each band maps to where its drawings sit. */
const BANDS: [number, number][] = [
  [64, 80], // light
  [44, 57], // medium
  [-Infinity, 34], // deep
];

/** CIE L* (0 black to 100 white) of an sRGB colour, 0 to 255 per channel. */
export function lightness(r: number, g: number, b: number) {
  const lin = (c: number) => (c / 255 > 0.04045 ? ((c / 255 + 0.055) / 1.055) ** 2.4 : c / 255 / 12.92);
  const y = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return 116 * (y > 0.008856 ? Math.cbrt(y) : 7.787 * y + 16 / 116) - 16;
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * The skin's lightness on the drawings' scale (80 light, 57 medium, 34 deep), from the photo's
 * pixels and the face points found in it; null when the points aren't there.
 */
export function skinLightness(
  image: { data: Uint8ClampedArray; width: number; height: number },
  landmarks: Landmarks,
): number | null {
  const { data, width, height } = image;
  const faceWidth = landmarks[454] && landmarks[234] ? Math.abs(landmarks[454].x - landmarks[234].x) * width : 0;
  if (!faceWidth) return null;
  const radius = Math.max(2, Math.round(faceWidth * 0.035));
  const values: number[] = [];
  for (const index of CHEEK_POINTS) {
    const p = landmarks[index];
    if (!p) continue;
    const cx = Math.round(p.x * width);
    const cy = Math.round(p.y * height);
    for (let y = cy - radius; y <= cy + radius; y++) {
      for (let x = cx - radius; x <= cx + radius; x++) {
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const at = (y * width + x) * 4;
        values.push(lightness(data[at], data[at + 1], data[at + 2]));
      }
    }
  }
  if (values.length === 0) return null;
  const seen = median(values);
  return BANDS.find(([from]) => seen >= from)![1];
}

/** The same, from the photo's address: drawn small on a canvas to read its pixels. */
export async function skinLightnessOf(photoUrl: string, landmarks: Landmarks): Promise<number | null> {
  const image = new Image();
  image.src = photoUrl;
  await image.decode();
  const scale = Math.min(1, 480 / image.naturalWidth);
  const width = Math.round(image.naturalWidth * scale);
  const height = Math.round(image.naturalHeight * scale);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, width, height);
  return skinLightness(ctx.getImageData(0, 0, width, height), landmarks);
}
