import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Analyzer, Capture, FrameState } from "./analyzer";
import { ConsultPanel, settled } from "./ConsultPanel";
import { FACE_MODEL, faceTrackingFiles } from "./assets";
import { resetFaceTracking } from "./faceTracking";
import { HOLD_STILL } from "./quality";
import { HAIR_READ, STYLES } from "./styleFixtures";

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
  close: vi.fn(),
};

const tracking = vi.hoisted(() => ({ create: vi.fn(), worker: vi.fn() }));
vi.mock("./workerAnalyzer", () => ({ createWorkerAnalyzer: () => tracking.worker() }));

// jsdom can't draw video frames; a scan "takes" this photo.
const PHOTO = vi.hoisted(() => ({ blob: null as Blob | null }));
vi.mock("./photo", () => ({ grabPhoto: async () => PHOTO.blob }));

vi.mock("./analyzer", () => ({
  FACE_CONNECTIONS: { mesh: [], contours: [], irises: [] },
  createAnalyzer: () => tracking.create(),
}));

describe("ConsultPanel", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const stopTrack = vi.fn();
  /** Requests to the API, leaving out face tracking's files downloading in the background. */
  const apiCalls = () => fetchMock.mock.calls.filter(([input]) => !faceTrackingFiles(false).includes(String(input)));

  beforeEach(() => {
    resetFaceTracking();
    tracking.create.mockReset().mockResolvedValue(fakeAnalyzer);
    Object.defineProperty(navigator, "connection", { configurable: true, value: undefined });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })) },
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    window.history.replaceState(null, "");
    PHOTO.blob = null;
    fetchMock = vi.fn(async (input: string) => {
      const path = String(input);
      if (path.endsWith("/consult/read")) return new Response(JSON.stringify(HAIR_READ), { status: 200 });
      const body = path.endsWith("/consult/styles") ? STYLES : PROFILE;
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
    const body = JSON.parse(String(apiCalls()[0][1]?.body));
    await userEvent.setup().click(screen.getByRole("button", { name: "See styles for you" }));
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

  it("says so when tracking never reports a frame, instead of sitting there", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<ConsultPanel />);
      await userEvent
        .setup({ advanceTimers: vi.advanceTimersByTime })
        .click(screen.getByRole("button", { name: "Start camera" }));
      await screen.findByRole("status");
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(await screen.findByRole("alert")).toHaveTextContent("Face tracking stopped responding");
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
      expect(stopTrack).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("explains a blocked camera", async () => {
    navigator.mediaDevices.getUserMedia = vi.fn(async () => {
      throw new DOMException("denied", "NotAllowedError");
    });
    render(<ConsultPanel />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Camera access is off");
  });

  it("turns the camera off when the client switches away mid-scan, ready to start again", async () => {
    render(<ConsultPanel />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));
    act(() => frame({ check: { ok: false, nudge: "Move a little closer" }, landmarks: null, progress: 0 }));

    stopTrack.mockClear();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });

    expect(stopTrack).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start camera" })).toBeInTheDocument();
    expect(fakeAnalyzer.close).not.toHaveBeenCalled(); // kept set up for the next try
  });

  it("frees face tracking when the page goes away", async () => {
    vi.mocked(fakeAnalyzer.close).mockClear();
    render(<ConsultPanel />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));
    await screen.findByText("Looking for your face");
    stopTrack.mockClear();
    act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(stopTrack).toHaveBeenCalled();
    await vi.waitFor(() => expect(fakeAnalyzer.close).toHaveBeenCalled());
  });

  it("downloads face tracking when the tab opens, and sets it up only on Start camera", async () => {
    render(<ConsultPanel />);
    // Downloading doesn't hold the page; setting up does, so opening the tab only downloads.
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith(FACE_MODEL, { priority: "low" }));
    expect(fetchMock.mock.calls.map(([input]) => input)).toEqual(faceTrackingFiles(false));
    expect(tracking.create).not.toHaveBeenCalled();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Start camera" }));
    await vi.waitFor(() => expect(tracking.create).toHaveBeenCalledTimes(1));
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalled(); // alongside the camera
  });

  it("doesn't download ahead when the browser asks to save data", async () => {
    Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
    render(<ConsultPanel />);
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(tracking.create).not.toHaveBeenCalled();
  });

  it("keeps the camera hidden behind a spinner until face tracking is set up", async () => {
    let ready!: (a: Analyzer) => void;
    tracking.create.mockReturnValue(new Promise<Analyzer>((r) => (ready = r)));
    const { container } = render(<ConsultPanel />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Getting the camera ready…");
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(container.querySelector("video")).toHaveClass("opacity-0");

    await act(async () => ready(fakeAnalyzer));
    expect(container.querySelector("video")).not.toHaveClass("opacity-0");
    act(() => frame({ check: { ok: false, nudge: "Move back a little" }, landmarks: null, progress: 0 }));
    expect(screen.getByRole("status")).toHaveTextContent("Move back a little");
  });

  describe("where face tracking runs in a worker", () => {
    function workerReady() {
      let resolve!: () => void;
      const ready = new Promise<void>((r) => (resolve = r));
      tracking.worker.mockReset().mockImplementation(async () => {
        await ready;
        return { analyzer: fakeAnalyzer, connections: { mesh: [], contours: [], irises: [] }, delegate: "GPU" };
      });
      return resolve;
    }
    beforeEach(() => {
      vi.stubGlobal("Worker", class {});
      vi.stubGlobal("createImageBitmap", () => {});
      vi.stubGlobal("OffscreenCanvas", class {});
    });

    it("sets up as the tab opens, and shows the picture before the face guide is ready", async () => {
      const ready = workerReady();
      const { container } = render(<ConsultPanel />);
      await vi.waitFor(() => expect(tracking.worker).toHaveBeenCalledTimes(1)); // no Start camera yet
      expect(apiCalls()).toEqual([]);

      await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));
      expect(await screen.findByRole("status")).toHaveTextContent("Getting the face guide ready…");
      expect(container.querySelector("video")).not.toHaveClass("opacity-0");

      await act(async () => ready());
      expect(await screen.findByRole("status")).toHaveTextContent("Looking for your face");
      expect(tracking.worker).toHaveBeenCalledTimes(1);
      expect(tracking.create).not.toHaveBeenCalled();
    });

    it("sets up on the page on Start camera when the worker failed", async () => {
      tracking.worker.mockReset().mockRejectedValue(new Error("no WebGL in workers"));
      render(<ConsultPanel />);
      await act(async () => {}); // the tab's setup fails, without trying the page
      expect(tracking.create).not.toHaveBeenCalled();

      await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));
      expect(await screen.findByRole("status")).toHaveTextContent("Looking for your face");
      expect(tracking.create).toHaveBeenCalledTimes(1);
    });
  });

  it("says so when face tracking can't load, and lets the client retry", async () => {
    tracking.create.mockRejectedValueOnce(new Error("offline")); // set up on Start camera, so one try fails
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
    await userEvent.setup().click(screen.getByRole("button", { name: "See styles for you" }));
    await screen.findByRole("heading", { name: "French crop" });
    expect(onResult).toHaveBeenLastCalledWith({
      capture: CAPTURE,
      profile: PROFILE,
      hairRead: null,
      photoUrl: null,
      view: "styles",
      reached: "styles",
      hair: {}, // the answers so far: none
    });

    unmount();
    render(<ConsultPanel remembered={onResult.mock.lastCall![0]} />);
    expect(await screen.findByRole("heading", { name: "French crop" })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Your face" }));
    expect(screen.getByRole("heading", { name: "oval" })).toBeInTheDocument();
  });

  it("says a photo is taken, and what happens to it", () => {
    render(<ConsultPanel />);
    expect(screen.getByText(/One photo goes to our AI to read your hair/)).toHaveTextContent(
      "just for this consult; it isn't stored",
    );
  });

  it("lists what to check before starting", () => {
    render(<ConsultPanel />);
    const tips = screen.getByText("Face the light").closest("dl")!;
    expect(tips).toHaveAttribute("aria-label", "Before you start");
    expect(tips).toHaveTextContent("LightFace the light");
    expect(tips).toHaveTextContent("AnglePhone at eye level");
  });

  it("sends one photo for a hair read and starts the picks from it", async () => {
    PHOTO.blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: "image/jpeg" });
    const onResult = vi.fn();
    render(<ConsultPanel onResult={onResult} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));
    await act(async () => captured(CAPTURE));

    await screen.findByRole("heading", { name: "oval" });
    await userEvent.setup().click(screen.getByRole("button", { name: "See styles for you" }));
    expect(await screen.findByText("Thick, wavy hair.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Wavy" })).toBeNull(); // tucked under "Change"
    const read = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/consult/read"))!;
    expect(JSON.parse(String(read[1]?.body))).toEqual({ photo: "/9j/4A==" });
    // The scan photo shows on the result as a local URL (null where the browser has none).
    expect(onResult).toHaveBeenLastCalledWith({
      capture: CAPTURE,
      profile: PROFILE,
      hairRead: HAIR_READ,
      photoUrl: expect.toSatisfy((url: unknown) => url === null || typeof url === "string"),
      view: "styles",
      reached: "styles",
      hair: expect.objectContaining({ texture: "wavy" }), // the answers, from the photo until changed
    });
  });

  it("shows the picks without a read when the photo can't be read", async () => {
    PHOTO.blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" });
    fetchMock.mockImplementation(async (input: string) => {
      const path = String(input);
      if (path.endsWith("/consult/read")) return new Response("{}", { status: 502 });
      return new Response(JSON.stringify(path.endsWith("/consult/styles") ? STYLES : PROFILE), { status: 200 });
    });
    render(<ConsultPanel />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));
    await act(async () => captured(CAPTURE));
    await screen.findByRole("heading", { name: "oval" });
    await userEvent.setup().click(screen.getByRole("button", { name: "See styles for you" }));

    expect(await screen.findByRole("heading", { name: "French crop" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Wavy" })).toHaveAttribute("aria-pressed", "false");
  });

  describe("step bar", () => {
    const steps = () => screen.getByRole("navigation", { name: "Consult steps" });
    const stepButton = (name: string) => within(steps()).queryByRole("button", { name });
    const current = () => within(steps()).getByText((_, el) => el?.getAttribute("aria-current") === "step");

    async function scanned() {
      const user = userEvent.setup();
      render(<ConsultPanel />);
      await user.click(screen.getByRole("button", { name: "Start camera" }));
      await act(async () => captured(CAPTURE));
      await screen.findByRole("heading", { name: "oval" });
      return user;
    }

    it("starts on Scan with nothing else to tap, and is locked while the camera is on", async () => {
      render(<ConsultPanel />);
      expect(current()).toHaveTextContent("Scan");
      expect(within(steps()).queryAllByRole("button")).toEqual([]);
      await userEvent.setup().click(screen.getByRole("button", { name: "Start camera" }));
      await screen.findByRole("status");
      expect(within(steps()).queryAllByRole("button")).toEqual([]);
    });

    it("steps forward to Styles, back to Your face and forward again, without losing answers", async () => {
      const user = await scanned();
      expect(current()).toHaveTextContent("Your face");
      expect(stepButton("Scan")).toBeInTheDocument();
      expect(stepButton("Styles")).toBeNull(); // not reached yet

      await user.click(screen.getByRole("button", { name: "See styles for you" }));
      expect(current()).toHaveTextContent("Styles");
      await user.click(await screen.findByRole("button", { name: "Straight" }));

      await user.click(stepButton("Your face")!);
      expect(screen.getByRole("heading", { name: "oval" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "French crop" })).toBeNull();

      await user.click(stepButton("Styles")!); // still reached: no rescan needed
      expect(screen.getByRole("button", { name: "Straight" })).toHaveAttribute("aria-pressed", "true");
    });

    it("starts each step at its top, going forward or back", async () => {
      const user = userEvent.setup();
      const { container } = render(
        <div style={{ overflowY: "auto" }}>
          <ConsultPanel />
        </div>,
      );
      const scroller = container.firstChild as HTMLDivElement;
      Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 2000 });
      Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 600 });
      const scrollTo = vi.fn();
      scroller.scrollTo = scrollTo as unknown as typeof scroller.scrollTo;
      await user.click(screen.getByRole("button", { name: "Start camera" }));
      await act(async () => captured(CAPTURE));
      await screen.findByRole("heading", { name: "oval" });
      // The scroll runs after the step renders: wait for it rather than racing it on a busy machine.
      await waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith({ top: 0 })); // onto Your face

      scrollTo.mockClear();
      await user.click(screen.getByRole("button", { name: "See styles for you" }));
      await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 0 }));
      scrollTo.mockClear();
      await user.click(stepButton("Your face")!);
      await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 0 }));
    });

    it("goes back a step with the browser's back button", async () => {
      const user = await scanned();
      await user.click(screen.getByRole("button", { name: "See styles for you" }));
      expect(current()).toHaveTextContent("Styles");

      await act(async () => {
        window.history.back();
        await new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
      });
      expect(current()).toHaveTextContent("Your face");
    });

    it("keeps the result on the Scan step until a new scan starts, which clears the later steps", async () => {
      const user = await scanned();
      await user.click(stepButton("Scan")!);
      expect(screen.getByText("A new scan replaces your current result.")).toBeInTheDocument();
      expect(stepButton("Your face")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Scan again" }));
      await screen.findByRole("status");
      expect(stepButton("Your face")).toBeNull();
    });
  });
});

describe("settled", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A video whose size follows `sizes`, one entry per 50 ms. */
  function camera(sizes: [number, number][]) {
    const started = Date.now();
    const at = () => sizes[Math.min(Math.floor((Date.now() - started) / 50), sizes.length - 1)];
    return {
      get videoWidth() {
        return at()[0];
      },
      get videoHeight() {
        return at()[1];
      },
    } as unknown as HTMLVideoElement;
  }

  it("waits until the picture keeps one size for 250 ms", async () => {
    let done = false;
    void settled(
      camera([
        [640, 480],
        [640, 480],
        [1280, 960],
      ]),
    ).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(300);
    expect(done).toBe(false); // the size changed at 100 ms
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toBe(true);
  });

  it("always finishes, even if the size keeps changing or no frames come", async () => {
    let done = false;
    const flicker = Array.from({ length: 40 }, (_, i): [number, number] => (i % 2 ? [640, 480] : [1280, 960]));
    void settled(camera(flicker)).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(800);
    expect(done).toBe(true);
  });

  it("doesn't wait without a picture", async () => {
    await settled({ videoWidth: 0, videoHeight: 0 } as HTMLVideoElement);
  });
});
