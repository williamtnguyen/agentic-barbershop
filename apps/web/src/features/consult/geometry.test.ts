import { describe, expect, it } from "vitest";

import { measure, medianOf } from "./geometry";
import { findHairline, type HairMask } from "./hairline";
import { checkFrame, HOLD_STILL, poseFromLandmarks, SteadyWindow } from "./quality";
import { type Placement, syntheticFace } from "./testFace";

const measured = (placement: Placement) => {
  const frame = placement.frame ?? { width: 1280, height: 720 };
  return measure(syntheticFace(placement), frame.width, frame.height);
};

describe("measure", () => {
  const reference = measured({});

  it.each<[string, Placement]>([
    ["closer", { size: 0.58 }],
    ["farther", { size: 0.32 }],
    ["off to one side", { center: { x: 0.42, y: 0.55 } }],
    ["head tilted", { roll: 5 }],
    ["a portrait phone frame", { frame: { width: 720, height: 1280 }, size: 0.5 }],
    ["a square frame", { frame: { width: 640, height: 640 } }],
  ])("gives the same ratios when %s", (_, placement) => {
    const other = measured(placement);
    for (const key of Object.keys(reference) as (keyof typeof reference)[]) {
      expect(other[key]).toBeCloseTo(reference[key], 9);
    }
  });

  it("tells a longer face from a wider one", () => {
    expect(measured({ shape: [1, 1.2] }).lengthToCheekWidth).toBeGreaterThan(reference.lengthToCheekWidth * 1.15);
    expect(measured({ shape: [1.2, 1] }).lengthToCheekWidth).toBeLessThan(reference.lengthToCheekWidth * 0.85);
  });

  it("reports sensible values for an average face", () => {
    expect(reference.lengthToCheekWidth).toBeCloseTo(1.3, 2);
    expect(reference.jawToCheekWidth).toBeCloseTo(0.8, 2);
    expect(reference.jawAngleDeg).toBeGreaterThan(100);
    expect(reference.jawAngleDeg).toBeLessThan(160);
  });
});

describe("medianOf", () => {
  it("ignores one-off outliers like a blink", () => {
    const frames = [{ a: 1 }, { a: 1.1 }, { a: 9 }, { a: 1.05 }];
    expect(medianOf(frames).a).toBeCloseTo(1.075);
  });
});

describe("poseFromLandmarks", () => {
  const frame = { width: 1280, height: 720 };
  it.each([
    [{ yaw: 12 }, "yaw", 12],
    [{ yaw: -7 }, "yaw", -7],
    [{ pitch: 9 }, "pitch", 9],
    [{ pitch: -14 }, "pitch", -14],
  ] as const)("recovers %o", (placement, axis, expected) => {
    expect(poseFromLandmarks(syntheticFace(placement), frame)[axis]).toBeCloseTo(expected, 6);
  });

  it("recovers tilt", () => {
    expect(Math.abs(poseFromLandmarks(syntheticFace({ roll: 9 }), frame).roll)).toBeCloseTo(9, 6);
  });
});

describe("checkFrame", () => {
  const frame = { width: 1280, height: 720 };
  const check = (placement: Placement, jawOpen = 0) => checkFrame(syntheticFace(placement), jawOpen, frame);

  it.each<[Placement, string]>([
    [{ size: 0.2 }, "Move a little closer"],
    [{ size: 0.7 }, "Move back a little"],
    [{ center: { x: 0.7, y: 0.5 } }, "Move a little to your right"],
    [{ center: { x: 0.3, y: 0.5 } }, "Move a little to your left"],
    [{ center: { x: 0.5, y: 0.25 } }, "Raise the camera a little"],
    [{ yaw: 15 }, "Turn your head slightly left"],
    [{ yaw: -15 }, "Turn your head slightly right"],
    [{ pitch: 20 }, "Tilt your chin down a little"],
    [{ pitch: -20 }, "Tilt your chin up a little"],
    [{ roll: 12 }, "Straighten your head"],
  ])("nudges %o", (placement, nudge) => {
    expect(check(placement)).toEqual({ ok: false, nudge });
  });

  it("asks to relax the mouth", () => {
    expect(check({}, 0.6).nudge).toBe("Relax your mouth, lips together");
  });

  it("accepts a centered, level face within limits", () => {
    expect(check({ yaw: 5, pitch: -6, roll: 3, size: 0.4 })).toEqual({ ok: true, nudge: HOLD_STILL });
  });

  it("asks for a face when there isn't one", () => {
    expect(checkFrame(null, 0, frame)).toEqual({ ok: false, nudge: "Center your face in the frame" });
  });
});

describe("SteadyWindow", () => {
  it("needs enough good frames in a row", () => {
    const window = new SteadyWindow<number>(3);
    expect(window.push(true, 1)).toBeNull();
    expect(window.push(false, null)).toBeNull();
    expect(window.progress).toBe(0);
    window.push(true, 1);
    window.push(true, 2);
    expect(window.progress).toBeCloseTo(2 / 3);
    expect(window.push(true, 3)).toEqual([1, 2, 3]);
    expect(window.progress).toBe(0);
  });
});

describe("findHairline", () => {
  const W = 100;
  const H = 120;
  const points = {
    foreheadTop: { x: 50, y: 40 },
    templeLeft: { x: 35, y: 44 },
    templeRight: { x: 65, y: 44 },
    glabella: { x: 50, y: 55 },
    chin: { x: 50, y: 110 },
  };

  /** Hair above `edge(x)` in each column. */
  function mask(edge: (x: number) => number): HairMask {
    const data = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = y <= edge(x) ? 1 : 0;
    return { width: W, height: H, data };
  }

  it("measures a straight hairline", () => {
    const result = findHairline(mask(() => 30), points);
    expect(result.visible).toBe(true);
    if (!result.visible) return;
    expect(result.hairline.upperThirdOfFace).toBeCloseTo(25 / 80);
    expect(result.hairline.templeRecession).toBeCloseTo(0);
  });

  it("sees recession at the temples", () => {
    const result = findHairline(mask((x) => (Math.abs(x - 50) > 10 ? 18 : 30)), points);
    expect(result.visible && result.hairline.templeRecession).toBeCloseTo(12 / 80);
  });

  it("knows when a fringe covers the forehead", () => {
    expect(findHairline(mask(() => 45), points)).toEqual({ visible: false, reason: "covered" });
  });

  it("knows when there's no hair to find", () => {
    expect(findHairline(mask(() => -1), points)).toEqual({ visible: false, reason: "not-found" });
  });
});
