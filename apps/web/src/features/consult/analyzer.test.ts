import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Capture } from "./analyzer";
import { HAIR_SAMPLES, HAIR_WAIT_MS } from "./hairGate";
import { syntheticFace } from "./testFace";

// MediaPipe, faked: the face model answers at once; the hair model loads when a test says so.
const mp = vi.hoisted(() => ({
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
    createFromOptions: () =>
      new Promise((resolve, reject) => {
        mp.hair = { resolve, reject };
      }),
  },
}));

const { createAnalyzer } = await import("./analyzer");

/** Let the hair model's loading finish its promise steps. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const segmenter = {
  segmentForVideo: () => {
    mp.segments++;
    return {
      categoryMask: { width: 8, height: 8, getAsUint8Array: () => new Uint8Array(64) },
      close: () => {},
    };
  },
  close: () => {},
};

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

  async function started() {
    const analyzer = await createAnalyzer();
    const onCapture = vi.fn();
    analyzer.start(video, () => {}, onCapture);
    return onCapture;
  }

  beforeEach(() => {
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

  it("is ready to track before the hair model has loaded", async () => {
    const analyzer = await createAnalyzer();
    expect(analyzer).toBeDefined();
    expect(mp.hair).not.toBeNull(); // still loading
  });

  it("samples the hairline while measuring when the hair model is already there", async () => {
    const onCapture = await started();
    mp.hair!.resolve(segmenter);
    await settle();
    frames(30, onCapture);
    expect(onCapture).toHaveBeenCalledTimes(1);
    expect(mp.segments).toBeGreaterThan(HAIR_SAMPLES); // a warm-up, then every third good frame
  });

  it("waits briefly for hairline samples when the hair model arrives late", async () => {
    const onCapture = await started();
    frames(30, onCapture);
    expect(onCapture).not.toHaveBeenCalled(); // face measured, hairline still to come

    mp.hair!.resolve(segmenter);
    await settle();
    frames(HAIR_SAMPLES - 1, onCapture);
    expect(onCapture).not.toHaveBeenCalled();
    frames(1, onCapture);
    expect(onCapture).toHaveBeenCalledTimes(1);
    expect(onCapture.mock.calls[0][0].measurements.lengthToCheekWidth).toBeGreaterThan(0);
  });

  it("skips the hairline rather than keep the client waiting", async () => {
    const onCapture = await started();
    frames(30, onCapture);
    clock += HAIR_WAIT_MS;
    frames(1, onCapture);
    expect(onCapture).toHaveBeenCalledWith(expect.objectContaining({ hairline: null, hairlineHidden: false }));
  });

  it("doesn't wait on a hair model that failed to load", async () => {
    const onCapture = await started();
    mp.hair!.reject(new Error("no GPU")); // then it tries the CPU
    await settle();
    mp.hair!.reject(new Error("offline"));
    await settle();
    frames(30, onCapture);
    expect(onCapture).toHaveBeenCalledTimes(1);
  });
});
