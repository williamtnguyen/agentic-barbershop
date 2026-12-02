import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Analyzer, Capture, FrameState } from "./analyzer";
import { ConsultPanel } from "./ConsultPanel";
import { resetFaceTracking } from "./faceTracking";
import { HOLD_STILL } from "./quality";
import { STYLES } from "./styleFixtures";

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

const fakeAnalyzer: Analyzer = {
  start: (_video, onFrame, onCapture) => {
    frame = onFrame;
    captured = onCapture;
  },
  stop: () => {},
  close: () => {},
};

const tracking = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock("./analyzer", () => ({
  FACE_CONNECTIONS: { mesh: [], contours: [], irises: [] },
  createAnalyzer: () => tracking.create(),
}));

describe("ConsultPanel", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const stopTrack = vi.fn();

  beforeEach(() => {
    resetFaceTracking();
    tracking.create.mockReset().mockResolvedValue(fakeAnalyzer);
    Object.defineProperty(navigator, "connection", { configurable: true, value: undefined });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })) },
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    fetchMock = vi.fn(async (input: string) => {
      const body = String(input).endsWith("/consult/styles") ? STYLES : PROFILE;
      return new Response(JSON.stringify(body), { status: 200 });
    });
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
    expect(await screen.findByRole("heading", { name: "French crop" })).toBeInTheDocument();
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

  it("starts loading face tracking as soon as the tab opens", async () => {
    render(<ConsultPanel />);
    await vi.waitFor(() => expect(tracking.create).toHaveBeenCalledTimes(1));
    await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));
    expect(tracking.create).toHaveBeenCalledTimes(1); // reused, not loaded again
  });

  it("doesn't preload when the browser asks to save data", async () => {
    Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
    render(<ConsultPanel />);
    await new Promise((r) => setTimeout(r, 0));
    expect(tracking.create).not.toHaveBeenCalled();
  });

  it("shows the camera while face tracking is still loading", async () => {
    let ready!: (a: Analyzer) => void;
    tracking.create.mockReturnValue(new Promise<Analyzer>((r) => (ready = r)));
    render(<ConsultPanel />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Starting face tracking…");

    await act(async () => ready(fakeAnalyzer));
    act(() => frame({ check: { ok: false, nudge: "Move back a little" }, landmarks: null, progress: 0 }));
    expect(screen.getByRole("status")).toHaveTextContent("Move back a little");
  });

  it("says so when face tracking can't load, and lets the client retry", async () => {
    tracking.create.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
    render(<ConsultPanel />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Start camera" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Face tracking couldn't load");

    await user.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => frame({ check: { ok: true, nudge: HOLD_STILL }, landmarks: null, progress: 0.2 }));
    expect(screen.getByRole("status")).toHaveTextContent("Hold still");
  });

  it("keeps the result when the client comes back to the tab", async () => {
    const onResult = vi.fn();
    const { unmount } = render(<ConsultPanel onResult={onResult} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));
    await act(async () => captured(CAPTURE));
    await screen.findByRole("heading", { name: "oval" });
    expect(onResult).toHaveBeenCalledWith({ capture: CAPTURE, profile: PROFILE });

    unmount();
    render(<ConsultPanel remembered={onResult.mock.calls[0][0]} />);
    expect(screen.getByRole("heading", { name: "oval" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "French crop" })).toBeInTheDocument();
  });
});
