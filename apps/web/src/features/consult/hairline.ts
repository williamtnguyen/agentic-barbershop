/**
 * Hairline from MediaPipe's hair segmentation mask.
 *
 * The face mesh stops partway up the forehead, so it can't see where hair starts. The hair
 * segmenter labels each pixel as hair or not; scanning up from the top of the mesh finds
 * the hairline in the middle of the forehead and above each temple.
 */

import type { Point } from "./geometry";

export interface HairMask {
  width: number;
  height: number;
  /** One value per pixel, row by row; nonzero means hair. */
  data: ArrayLike<number>;
}

export interface Hairline {
  /** Brows to hairline, over hairline to chin. Larger means a higher hairline. */
  upperThirdOfFace: number;
  /** How much higher the hairline sits at the temples than in the middle, over face
   * length. Around 0 is a straight hairline; larger means more recession at the temples. */
  templeRecession: number;
}

export type HairlineResult = { visible: true; hairline: Hairline } | { visible: false; reason: "covered" | "not-found" };

const isHair = (mask: HairMask, x: number, y: number) => {
  const xi = Math.round(x);
  const yi = Math.round(y);
  if (xi < 0 || yi < 0 || xi >= mask.width || yi >= mask.height) return false;
  return mask.data[yi * mask.width + xi] > 0;
};

/** Lowest hair pixel straight above `from`, or null if there's none. */
function hairEdgeAbove(mask: HairMask, from: Point): number | null {
  for (let y = Math.round(from.y); y >= 0; y--) {
    if (isHair(mask, from.x, y)) return y;
  }
  return null;
}

/**
 * Points are in the mask's pixel coordinates. `foreheadTop` is the top of the mesh;
 * `templeLeft`/`templeRight` are the upper corners of the forehead.
 */
export function findHairline(
  mask: HairMask,
  points: { foreheadTop: Point; templeLeft: Point; templeRight: Point; glabella: Point; chin: Point },
): HairlineResult {
  // Hair at or just below the top of the mesh means a fringe or hat is covering it.
  const below = { x: points.foreheadTop.x, y: points.foreheadTop.y + (points.glabella.y - points.foreheadTop.y) * 0.25 };
  if (isHair(mask, points.foreheadTop.x, points.foreheadTop.y) || isHair(mask, below.x, below.y)) {
    return { visible: false, reason: "covered" };
  }
  const center = hairEdgeAbove(mask, points.foreheadTop);
  const left = hairEdgeAbove(mask, points.templeLeft);
  const right = hairEdgeAbove(mask, points.templeRight);
  if (center === null || left === null || right === null) return { visible: false, reason: "not-found" };

  const faceLength = points.chin.y - center;
  const temples = (left + right) / 2;
  return {
    visible: true,
    hairline: {
      upperThirdOfFace: (points.glabella.y - center) / faceLength,
      templeRecession: (center - temples) / faceLength,
    },
  };
}
