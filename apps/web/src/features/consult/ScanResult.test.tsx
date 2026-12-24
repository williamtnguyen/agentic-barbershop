import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LANDMARKS } from "./geometry";
import { labelSpots, SCAN_SIZE, scanCrop, toScan } from "./scanArt";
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
  it("explains each line in the face's own terms", () => {
    expect(measuredLines(MEASUREMENTS, REGIONS)).toEqual([
      { label: "Face length", value: "1.52×", of: "your cheekbone width", meaning: "Long for its width." },
      { label: "Cheekbones", value: "1.00×", of: "", meaning: "The widest line. The others are compared to it." },
      { label: "Forehead", value: "0.93×", of: "cheekbones", meaning: "Nearly as wide as your cheekbones." },
      {
        label: "Jaw",
        value: "0.90×",
        of: "cheekbones",
        meaning: "Nearly as wide as your cheekbones, with soft corners (128°).",
      },
    ]);
  });
});

describe("labelSpots", () => {
  it("puts the length above the forehead and each width on its middle", () => {
    const points: Record<number, { x: number; y: number }> = {};
    const spot = (key: keyof typeof LANDMARKS, x: number, y: number) => {
      points[LANDMARKS[key]] = { x, y };
    };
    spot("foreheadTop", 360, 200);
    spot("chin", 360, 600);
    spot("cheekLeft", 220, 380);
    spot("cheekRight", 500, 380);
    spot("foreheadLeft", 250, 260);
    spot("foreheadRight", 470, 264);
    spot("jawLeft", 260, 520);
    spot("jawRight", 460, 520);
    const [length, cheeks, forehead, jaw] = labelSpots((i) => points[i]);
    expect(length.x).toBe(360);
    expect(length.y).toBeLessThan(200);
    expect(cheeks).toEqual({ x: 360, y: 380 });
    expect(forehead).toEqual({ x: 360, y: 262 });
    expect(jaw).toEqual({ x: 360, y: 520 });
  });
});

describe("scanCrop", () => {
  it("shows the square from the middle of the photo, like the live camera", () => {
    expect(scanCrop(960, 1280)).toEqual({ x: 0, y: 160, width: 960, height: 960 });
    expect(scanCrop(1280, 960)).toEqual({ x: 160, y: 0, width: 960, height: 960 });
    expect(SCAN_SIZE.width).toBe(SCAN_SIZE.height);
  });

  it("mirrors points like the live camera", () => {
    const crop = { x: 0, y: 0, width: 100, height: 100 };
    expect(toScan({ x: 0.1, y: 0.2 }, crop, 100, 100)).toEqual({
      x: 0.9 * SCAN_SIZE.width,
      y: 0.2 * SCAN_SIZE.height,
    });
  });
});

describe("ScanResult", () => {
  it("shows the picture beside what each line measured", () => {
    render(
      <ScanResult
        photoUrl="blob:scan"
        landmarks={face()}
        measurements={MEASUREMENTS}
        regions={REGIONS}
        connections={null}
      />,
    );
    expect(screen.getByRole("img", { name: /each measured line and its ratio/ })).toBeInTheDocument();
    expect(screen.getByText(/isn't saved/)).toBeInTheDocument();
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      "Face length1.52× your cheekbone widthLong for its width.",
      "Cheekbones1.00×The widest line. The others are compared to it.",
      "Forehead0.93× cheekbonesNearly as wide as your cheekbones.",
      "Jaw0.90× cheekbonesNearly as wide as your cheekbones, with soft corners (128°).",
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
