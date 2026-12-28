import { describe, expect, it } from "vitest";

import type { Capture } from "./analyzer";
import { scanOf } from "./request";

const capture = {
  measurements: {
    lengthToCheekWidth: 1.3,
    foreheadToCheekWidth: 0.76,
    jawToCheekWidth: 0.8,
    chinToJawWidth: 0.38,
    templeToCheekWidth: 0.9,
    jawAngleDeg: 134,
    chinLengthToFaceLength: 0.2,
    lowerToMiddleThird: 1,
  },
  hairline: null,
  hairlineHidden: false,
} as unknown as Capture;

describe("scanOf", () => {
  it("keeps the face, what the photo showed of the hair, and the closest shape", () => {
    const scan = scanOf(capture, [{ shape: "round" }, { shape: "oval" }], {
      texture: "wavy",
      density: "thick",
      thinning: false,
      top_length_inches: 2.5,
      beard: "none",
      note: "",
    });
    expect(scan.face.length_to_cheek_width).toBe(1.3);
    expect(scan.hair).toEqual({ texture: "wavy", density: "thick", current_top_inches: 2.5 });
    expect(scan.shape).toBe("round");
  });

  it("takes the client's own answers over the photo", () => {
    const read = {
      texture: "wavy",
      density: "thick",
      thinning: false,
      top_length_inches: 2,
      beard: null,
      note: "",
    } as const;
    const scan = scanOf(capture, [{ shape: "oval" }], read, { texture: "curly", thinning: true });
    expect(scan.hair).toEqual({ texture: "curly", thinning: true, current_top_inches: 2 });
  });

  it("leaves out what the photo couldn't tell, and a shape it doesn't know", () => {
    const scan = scanOf(capture, [{ shape: "pear-ish" }], null);
    expect(scan.hair).toEqual({});
    expect(scan.shape).toBeNull();
  });
});
