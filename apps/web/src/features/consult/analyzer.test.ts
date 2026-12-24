import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Capture, type FrameState, MIN_SCAN_MS } from "./analyzer";
import { HAIR_SAMPLES, HAIR_WAIT_MS } from "./hairGate";
import { syntheticFace } from "./testFace";

// MediaPipe, faked: the face model answers at once; the hair model too, unless a test holds it
// back ("held": it loads when the test says so) or makes it fail.
const mp = vi.hoisted(() => ({
  hairLoads: "now" as "now" | "held" | "fails",
  hair: null as null | { resolve: (segmenter: unknown) => void; reject: (error: Error) => void },
  landmarks: [] as unknown[],
  segments: 0,
}));

vi.mock("@mediapipe/tasks-vision", () => ({
  FilesetResolver: { forVisionTasks: async () => ({}) },
  FaceLandmarker: {
    createFromOptions: async () => ({
      detectForVideo: () => ({ faceLandmarks: [mp.landmarks], faceBlendshapes: [] }),
      close: () => {},
    }),
    FACE_LANDMARKS_TESSELATION: [],
    FACE_LANDMARKS_FACE_OVAL: [],
    FACE_LANDMARKS_LEFT_EYE: [],
    FACE_LANDMARKS_RIGHT_EYE: [],
    FACE_LANDMARKS_LEFT_EYEBROW: [],
    FACE_LANDMARKS_RIGHT_EYEBROW: [],
    FACE_LANDMARKS_LIPS: [],
    FACE_LANDMARKS_LEFT_IRIS: [],
    FACE_LANDMARKS_RIGHT_IRIS: [],
  },
  ImageSegmenter: {
    createFromOptions: () => {
      if (mp.hairLoads === "now") return Promise.resolve(segmenter);
      if (mp.hairLoads === "fails") return Promise.reject(new Error("no GPU"));
      return new Promise((resolve, reject) => {
        mp.hair = { resolve, reject };
      });
    },
  },
}));

const { createAnalyzer } = await import("./analyzer");

/** Let setup finish its steps. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const segmenter = vi.hoisted(() => ({
  segmentForVideo: () => {
    mp.segments++;
    return {
      categoryMask: { width: 8, height: 8, getAsUint8Array: () => new Uint8Array(64) },
      close: () => {},
    };
  },
  close: () => {},
}));

describe("createAnalyzer", () => {
  let nextFrame: () => void;
  let clock: number;
  const video = { readyState: 4, currentTime: 0, videoWidth: 1280, videoHeight: 720 } as HTMLVideoElement;

  /** Show `n` camera frames; returns the capture if one came. */
  function frames(n: number, onCapture: (c: Capture) => void) {
    for (let i = 0; i < n; i++) {
      video.currentTime += 1 / 30;
      clock += 33;
      nextFrame();
    }
    return onCapture;
  }

  /** Started with no minimum scan time unless given, so these tests time only the hairline. */
  async function started(minScanMs = 0, onFrame: (state: FrameState) => void = () => {}) {
    const analyzer = await createAnalyzer();
    const onCapture = vi.fn();
    analyzer.start(video, onFrame, onCapture, { minScanMs });
    return onCapture;
  }

  beforeEach(() => {
    mp.hairLoads = "now";
    mp.hair = null;
    mp.segments = 0;
    mp.landmarks = syntheticFace();
    clock = 1000;
    video.currentTime = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
      nextFrame = cb;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sets up the hair model too before tracking starts, and runs each model once", async () => {
    mp.hairLoads = "held";
    let ready = false;
    const setup = createAnalyzer().then((a) => {
      ready = true;
      return a;
    });
    for (let i = 0; i < 5; i++) await settle();
    expect(mp.hair).not.toBeNull();
    expect(ready).toBe(false);
    mp.hair!.resolve(segmenter);
    expect(await setup).toBeDefined();
    expect(mp.segments).toBe(1); // the warm-up on a blank frame
  });

  it("reads the hairline only once the face is measured, from a few steady frames", async () => {
    const onCapture = await started();
    frames(29, onCapture);
    expect(mp.segments).toBe(1); // only the warm-up while the face is measured
    frames(1, onCapture); // measured
    frames(HAIR_SAMPLES, onCapture);
    expect(onCapture).toHaveBeenCalledTimes(1);
    expect(mp.segments).toBe(1 + HAIR_SAMPLES);
    expect(onCapture.mock.calls[0][0].measurements.lengthToCheekWidth).toBeGreaterThan(0);
  });

  it("starts the hairline samples over when the client moves", async () => {
    const onCapture = await started();
    frames(32, onCapture); // measured, two samples
    mp.landmarks = syntheticFace({ center: { x: 0.8, y: 0.5 } });
    frames(1, onCapture);
    mp.landmarks = syntheticFace();
    frames(HAIR_SAMPLES - 1, onCapture);
    expect(onCapture).not.toHaveBeenCalled();
    frames(1, onCapture);
    expect(onCapture).toHaveBeenCalledTimes(1);
  });

  it("skips the hairline rather than keep the client waiting", async () => {
    const onCapture = await started();
    frames(30, onCapture); // measured
    mp.landmarks = syntheticFace({ center: { x: 0.8, y: 0.5 } }); // then they move away
    frames(1, onCapture);
    clock += HAIR_WAIT_MS;
    frames(1, onCapture);
    expect(onCapture).toHaveBeenCalledWith(expect.objectContaining({ hairline: null, hairlineHidden: false }));
  });

  it("doesn't wait on a hair model that failed to load", async () => {
    mp.hairLoads = "fails"; // on the GPU, then the CPU
    const onCapture = await started();
    frames(30, onCapture);
    expect(onCapture).toHaveBeenCalledTimes(1);
    expect(mp.segments).toBe(0);
  });

  it("takes at least the minimum scan time, filling the bar evenly", async () => {
    const progress: number[] = [];
    const onCapture = await started(MIN_SCAN_MS, (state) => progress.push(state.progress));

    frames(30, onCapture); // face measured after ~1 s...
    expect(onCapture).not.toHaveBeenCalled(); // ...but the scan keeps going
    expect(progress.at(-1)).toBeCloseTo((29 * 33) / MIN_SCAN_MS, 1);

    frames(Math.ceil(MIN_SCAN_MS / 33) - 30, onCapture);
    expect(onCapture).toHaveBeenCalledTimes(1);
    expect(progress.every((p, i) => i === 0 || p >= progress[i - 1])).toBe(true);
  });

  it("starts the minimum over when the client moves before the face is measured", async () => {
    const onCapture = await started(MIN_SCAN_MS);
    frames(20, onCapture);
    mp.landmarks = syntheticFace({ center: { x: 0.8, y: 0.5 } }); // off-center: not a good frame
    frames(1, onCapture);
    mp.landmarks = syntheticFace();
    frames(Math.ceil(MIN_SCAN_MS / 33) - 5, onCapture);
    expect(onCapture).not.toHaveBeenCalled();
    frames(10, onCapture);
    expect(onCapture).toHaveBeenCalledTimes(1);
  });
});
