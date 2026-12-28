import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LANDMARKS } from "./geometry";
import { PHOTO_WIDTH, placeLabels, SCAN_SIZE, scanCrop, stack, toScan } from "./scanArt";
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
      {
        label: "Face length",
        value: "1.52×",
        ratio: MEASUREMENTS.lengthToCheekWidth,
        of: "your cheekbone width",
        meaning: "Long for its width.",
      },
      {
        label: "Forehead",
        value: "0.93×",
        ratio: MEASUREMENTS.foreheadToCheekWidth,
        of: "cheekbones",
        meaning: "Nearly as wide as your cheekbones.",
      },
      {
        label: "Cheekbones",
        value: "1.00×",
        ratio: 1,
        of: "",
        meaning: "The widest line. The others are compared to it.",
      },
      {
        label: "Jaw",
        value: "0.90×",
        ratio: MEASUREMENTS.jawToCheekWidth,
        of: "cheekbones",
        meaning: "Nearly as wide as your cheekbones, with soft corners (128°).",
      },
    ]);
  });
});

describe("stack", () => {
  it("leaves labels that fit where they want to be", () => {
    expect(stack([100, 300, 500], 80, 40, 680)).toEqual([100, 300, 500]);
  });

  it("moves close ones apart, keeping their order, and inside the picture", () => {
    expect(stack([200, 210, 400], 80, 40, 680)).toEqual([200, 280, 400]);
    expect(stack([210, 200], 80, 40, 680)).toEqual([280, 200]); // given out of order
    expect(stack([660, 670, 675], 80, 40, 680)).toEqual([520, 600, 680]); // pushed back up from the bottom
    expect(stack([10], 80, 40, 680)).toEqual([40]);
  });
});

describe("placeLabels", () => {
  it("puts each ratio in a right-hand column, pointing to the top of the length and the right end of each width", () => {
    const points: Record<number, { x: number; y: number }> = {};
    const spot = (key: keyof typeof LANDMARKS, x: number, y: number) => {
      points[LANDMARKS[key]] = { x, y };
    };
    spot("foreheadTop", 360, 200);
    spot("chin", 360, 600);
    spot("cheekLeft", 220, 380);
    spot("cheekRight", 500, 380);
    spot("foreheadLeft", 470, 230); // mirrored: the left point can be the right end
    spot("foreheadRight", 250, 234);
    spot("jawLeft", 260, 520);
    spot("jawRight", 460, 520);
    const [length, forehead, cheeks, jaw] = placeLabels((i) => points[i], [150, 150, 150, 120]);
    expect(length.anchor).toEqual({ x: 360, y: 200 });
    expect(cheeks.anchor).toEqual({ x: 500, y: 380 });
    expect(forehead.anchor).toEqual({ x: 470, y: 230 });
    expect(jaw.anchor).toEqual({ x: 460, y: 520 });
    // Right-aligned 12px in from the edge.
    expect(length.x + 75).toBe(SCAN_SIZE.width - 12);
    expect(jaw.x + 60).toBe(SCAN_SIZE.width - 12);
    // The length and forehead want nearly the same height: they move apart, in order.
    expect(length.y).toBe(200);
    expect(forehead.y).toBe(284);
    expect(cheeks.y).toBe(380);
    expect(jaw.y).toBe(520);
  });
});

describe("scanCrop", () => {
  it("shows the live camera's height, 7/8 as wide, centred on the face", () => {
    expect(scanCrop(960, 1280)).toEqual({ x: 60, y: 160, width: 840, height: 960 });
    expect(scanCrop(1280, 960)).toEqual({ x: 220, y: 0, width: 840, height: 960 });
    expect(scanCrop(1280, 960, 0.4).x).toBe(92);
    // Not past the photo's edges.
    expect(scanCrop(960, 1280, 0.1).x).toBe(0);
    expect(scanCrop(960, 1280, 0.95).x).toBe(120);
    expect(PHOTO_WIDTH).toBe(630);
  });

  it("mirrors points like the live camera, into the photo's part of the picture", () => {
    const crop = { x: 0, y: 0, width: 100, height: 100 };
    expect(toScan({ x: 0.1, y: 0.2 }, crop, 100, 100)).toEqual({
      x: 0.9 * PHOTO_WIDTH,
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
    // The first time, the numbers count up as the lines draw on; a tap shows them all.
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items[0].textContent).toContain("0.00×");
    fireEvent.pointerDown(screen.getByRole("region", { name: "What we measured" }));
    expect(items.map((li) => li.textContent)).toEqual([
      "Face length1.52× your cheekbone widthLong for its width.",
      "Forehead0.93× cheekbonesNearly as wide as your cheekbones.",
      "Cheekbones1.00×The widest line. The others are compared to it.",
      "Jaw0.90× cheekbonesNearly as wide as your cheekbones, with soft corners (128°).",
    ]);
  });

  it("shows a scan it has shown before as it ended", () => {
    const props = { photoUrl: null, landmarks: null, measurements: MEASUREMENTS, regions: REGIONS, connections: null };
    const { unmount } = render(<ScanResult {...props} />);
    unmount();
    render(<ScanResult {...props} />);
    expect(within(screen.getByRole("list")).getAllByRole("listitem")[0].textContent).toContain("1.52×");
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
