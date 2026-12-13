import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LANDMARKS } from "./geometry";
import { SCAN_SIZE, scanCrop, toScan } from "./scanArt";
import { measuredLines, ScanResult } from "./ScanResult";

const MEASUREMENTS = {
  lengthToCheekWidth: 1.52,
  foreheadToCheekWidth: 0.93,
  jawToCheekWidth: 0.9,
  chinToJawWidth: 0.4,
  templeToCheekWidth: 0.95,
  jawAngleDeg: 128.4,
  chinLengthToFaceLength: 0.2,
  lowerToMiddleThird: 1,
};
const REGIONS = { length: "long", forehead: "broad", jaw_width: "wide", jaw_line: "soft" };

/** A face of 478 points spread over the middle of the frame. */
function face(left = 0.35, right = 0.65, top = 0.25, bottom = 0.75) {
  return Array.from({ length: 478 }, (_, i) => ({
    x: left + ((right - left) * (i % 22)) / 21,
    y: top + ((bottom - top) * Math.floor(i / 22)) / 21,
  }));
}

describe("measuredLines", () => {
  it("explains each numbered line in the face's own terms", () => {
    expect(measuredLines(MEASUREMENTS, REGIONS)).toEqual([
      { n: 1, label: "Face length", value: "1.52× your cheekbone width", meaning: "Long for its width." },
      { n: 2, label: "Cheekbones", value: "the widest line", meaning: "Everything else is compared to this." },
      { n: 3, label: "Forehead", value: "0.93× cheekbones", meaning: "Nearly as wide as your cheekbones." },
      {
        n: 4,
        label: "Jaw",
        value: "0.90× cheekbones, 128° corners",
        meaning: "Nearly as wide as your cheekbones, with soft corners.",
      },
    ]);
  });
});

describe("scanCrop", () => {
  it("frames the face at 4:5 with room around it, inside the photo", () => {
    const crop = scanCrop(face(), 1280, 960);
    expect(crop.width / crop.height).toBeCloseTo(SCAN_SIZE.width / SCAN_SIZE.height, 5);
    expect(crop.x).toBeGreaterThanOrEqual(0);
    expect(crop.y).toBeGreaterThanOrEqual(0);
    expect(crop.x + crop.width).toBeLessThanOrEqual(1280);
    expect(crop.y + crop.height).toBeLessThanOrEqual(960);
    // The face (0.25..0.75 of 960 px tall) fills about 70% of the crop.
    expect(480 / crop.height).toBeCloseTo(0.7, 1);
  });

  it("shrinks to fit when the face nearly fills the photo", () => {
    const crop = scanCrop(face(0.05, 0.95, 0.05, 0.95), 640, 480);
    expect(crop.width).toBeLessThanOrEqual(640);
    expect(crop.height).toBeLessThanOrEqual(480);
    expect(crop.width / crop.height).toBeCloseTo(0.8, 5);
  });

  it("mirrors points like the live camera", () => {
    const crop = { x: 0, y: 0, width: 100, height: 125 };
    expect(toScan({ x: 0.1, y: 0.2 }, crop, 100, 125)).toEqual({
      x: 0.9 * SCAN_SIZE.width,
      y: 0.2 * SCAN_SIZE.height,
    });
  });
});

describe("ScanResult", () => {
  it("shows the picture and the numbered explanations", () => {
    render(
      <ScanResult
        photoUrl="blob:scan"
        landmarks={face()}
        measurements={MEASUREMENTS}
        regions={REGIONS}
        connections={null}
      />,
    );
    expect(screen.getByRole("img", { name: /four measured lines/ })).toBeInTheDocument();
    expect(screen.getByText(/isn't saved/)).toBeInTheDocument();
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      "1Face length 1.52× your cheekbone widthLong for its width.",
      "2Cheekbones the widest lineEverything else is compared to this.",
      "3Forehead 0.93× cheekbonesNearly as wide as your cheekbones.",
      "4Jaw 0.90× cheekbones, 128° cornersNearly as wide as your cheekbones, with soft corners.",
    ]);
  });

  it("still explains the measurements without a picture", () => {
    render(
      <ScanResult photoUrl={null} landmarks={null} measurements={MEASUREMENTS} regions={REGIONS} connections={null} />,
    );
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("Face length")).toBeInTheDocument();
  });

  it("names the measured points it draws", () => {
    expect(LANDMARKS.foreheadTop).toBe(10);
  });
});
