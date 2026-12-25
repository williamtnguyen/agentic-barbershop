import { describe, expect, it } from "vitest";

import type { Point } from "./geometry";
import { CHEEK_POINTS, lightness, skinLightness } from "./skinTone";

/** A photo of one colour, with a second colour on the cheek patches if given. */
function photo(rgb: [number, number, number], cheeks?: [number, number, number]) {
  const width = 200;
  const height = 200;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([...rgb, 255], i * 4);
  const landmarks: Point[] = [];
  landmarks[234] = { x: 0.25, y: 0.5 };
  landmarks[454] = { x: 0.75, y: 0.5 };
  CHEEK_POINTS.forEach((index, k) => {
    landmarks[index] = { x: k % 2 ? 0.65 : 0.35, y: 0.5 + 0.05 * Math.floor(k / 2) };
  });
  if (cheeks) {
    for (const index of CHEEK_POINTS) {
      const cx = Math.round(landmarks[index].x * width);
      const cy = Math.round(landmarks[index].y * height);
      for (let y = cy - 4; y <= cy + 4; y++)
        for (let x = cx - 4; x <= cx + 4; x++) data.set(cheeks, (y * width + x) * 4);
    }
  }
  return { image: { data, width, height }, landmarks };
}

describe("lightness", () => {
  it("runs from black to white", () => {
    expect(lightness(0, 0, 0)).toBeCloseTo(0);
    expect(lightness(255, 255, 255)).toBeCloseTo(100);
    expect(lightness(119, 119, 119)).toBeCloseTo(50, 0);
  });
});

describe("skinLightness", () => {
  it("reads the cheeks as light, medium or deep on the drawings' scale", () => {
    const at = (rgb: [number, number, number]) => {
      const { image, landmarks } = photo(rgb);
      return skinLightness(image, landmarks);
    };
    expect(at([236, 196, 170])).toBe(80); // light
    expect(at([176, 122, 88])).toBe(57); // medium
    expect(at([96, 62, 44])).toBe(34); // deep
  });

  it("reads only the cheeks, not the background or hair around them", () => {
    const { image, landmarks } = photo([20, 20, 20], [236, 196, 170]);
    expect(skinLightness(image, landmarks)).toBe(80);
  });

  it("gives nothing without the face's points", () => {
    const { image } = photo([236, 196, 170]);
    expect(skinLightness(image, [])).toBeNull();
  });
});
