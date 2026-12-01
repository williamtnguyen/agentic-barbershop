import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Capture, FrameState } from "./analyzer";
import { ConsultPanel } from "./ConsultPanel";
import { HOLD_STILL } from "./quality";

const CAPTURE: Capture = {
  measurements: {
    lengthToCheekWidth: 1.3,
    foreheadToCheekWidth: 0.76,
    jawToCheekWidth: 0.8,
    chinToJawWidth: 0.375,
    templeToCheekWidth: 0.94,
    jawAngleDeg: 134,
    chinLengthToFaceLength: 0.19,
    lowerToMiddleThird: 1,
  },
  hairline: { upperThirdOfFace: 0.31, templeRecession: 0.05 },
  hairlineHidden: false,
};

const PROFILE = {
  shapes: [
    { shape: "oval", confidence: 0.41 },
    { shape: "heart", confidence: 0.2 },
    { shape: "round", confidence: 0.12 },
  ],
  regions: {
    forehead: "medium",
    cheekbones: "even",
    jaw_width: "medium",
    jaw_line: "soft",
    chin: "medium",
    length: "balanced",
    lower_face: "balanced",
    hairline: "medium",
    temples: "slight recession",
  },
  prototype_shape: "Oval",
  summary: "Mostly oval: medium forehead, soft medium jaw, medium chin, balanced length.",
};

let frame: (state: FrameState) => void;
let captured: (capture: Capture) => void;

vi.mock("./analyzer", () => ({
  FACE_CONNECTIONS: { mesh: [], contours: [], irises: [] },
  createAnalyzer: async () => ({
    start: (_video: HTMLVideoElement, onFrame: typeof frame, onCapture: typeof captured) => {
      frame = onFrame;
      captured = onCapture;
    },
    stop: () => {},
    close: () => {},
  }),
}));

describe("ConsultPanel", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const stopTrack = vi.fn();

  beforeEach(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })) },
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    fetchMock = vi.fn(async () => new Response(JSON.stringify(PROFILE), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("guides the client, then shows the profile from measurements alone", async () => {
    render(<ConsultPanel />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));

    act(() => frame({ check: { ok: false, nudge: "Move a little closer" }, landmarks: null, progress: 0 }));
    expect(screen.getByRole("status")).toHaveTextContent("Move a little closer");
    act(() => frame({ check: { ok: true, nudge: HOLD_STILL }, landmarks: null, progress: 0.5 }));
    expect(screen.getByRole("status")).toHaveTextContent("Hold still");

    await act(async () => captured(CAPTURE));

    expect(await screen.findByRole("heading", { name: "oval" })).toBeInTheDocument();
    expect(screen.getByText("slight recession")).toBeInTheDocument();
    expect(stopTrack).toHaveBeenCalled();
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual({
      length_to_cheek_width: 1.3,
      forehead_to_cheek_width: 0.76,
      jaw_to_cheek_width: 0.8,
      chin_to_jaw_width: 0.375,
      temple_to_cheek_width: 0.94,
      jaw_angle_deg: 134,
      chin_length_to_face_length: 0.19,
      lower_to_middle_third: 1,
      hairline: { upper_third_of_face: 0.31, temple_recession: 0.05 },
      hairline_hidden: false,
    });
  });

  it("explains a blocked camera", async () => {
    navigator.mediaDevices.getUserMedia = vi.fn(async () => {
      throw new DOMException("denied", "NotAllowedError");
    });
    render(<ConsultPanel />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Camera access is off");
  });
});
