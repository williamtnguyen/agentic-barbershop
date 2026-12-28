import { beforeEach, describe, expect, it, vi } from "vitest";

import { HAIR_SAMPLES } from "./hairGate";
import { syntheticFace } from "./testFace";
import type { FromTracker } from "./tracker";

// MediaPipe, faked as in analyzer.test.ts: the hair model can be held back to load later.
const mp = vi.hoisted(() => ({
  faceLoads: "now" as "now" | "fails",
  hair: null as null | { resolve: (segmenter: unknown) => void },
  landmarks: [] as unknown[],
  segments: 0,
  closed: [] as string[],
}));

vi.mock("@mediapipe/tasks-vision", () => ({
  FilesetResolver: { forVisionTasks: async () => ({ wasmLoaderPath: "", wasmBinaryPath: "" }) },
  FaceLandmarker: {
    createFromOptions: async () => {
      if (mp.faceLoads === "fails") throw new Error("no model");
      return {
        detectForVideo: () => ({ faceLandmarks: [mp.landmarks], faceBlendshapes: [] }),
        close: () => mp.closed.push("face"),
      };
    },
    FACE_LANDMARKS_TESSELATION: [{ start: 0, end: 1 }],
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
      new Promise((resolve) => {
        mp.hair = { resolve };
      }),
  },
}));

const segmenter = {
  segmentForVideo: () => {
    mp.segments++;
    return { categoryMask: { width: 8, height: 8, getAsUint8Array: () => new Uint8Array(64) }, close: () => {} };
  },
  close: () => mp.closed.push("hair"),
};

const { createTracker } = await import("./tracker");

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const files = { wasmBase: "/engine", module: false, faceModel: "/face", hairModel: "/hair" };
const bitmap = () => ({ width: 1280, height: 720, close: vi.fn() }) as unknown as ImageBitmap & { close: () => void };

describe("createTracker", () => {
  let posted: FromTracker[];
  let send: ReturnType<typeof createTracker>;
  let clock: number;

  /** Send `n` frames of scan `scan`; returns the bitmaps sent. */
  function frames(n: number, scan = 1) {
    const sent = [];
    for (let i = 0; i < n; i++) {
      clock += 33;
      const frame = bitmap();
      sent.push(frame);
      send({ type: "frame", scan, frame, now: clock });
    }
    return sent;
  }
  const ofType = <T extends FromTracker["type"]>(type: T) =>
    posted.filter((m): m is Extract<FromTracker, { type: T }> => m.type === type);

  beforeEach(() => {
    Object.assign(mp, { faceLoads: "now", hair: null, segments: 0, closed: [] });
    mp.landmarks = syntheticFace();
    posted = [];
    clock = 1000;
    send = createTracker((message) => posted.push(message));
  });

  it("is ready once the face model is, and the hair model follows", async () => {
    send({ type: "setup", files });
    await settle();
    const [ready] = ofType("ready");
    expect(ready.connections.mesh).toEqual([{ start: 0, end: 1 }]);
    expect(ready.steps.map(([label]) => label)).toEqual(["engine", "face model", "warm-up"]);
    expect(ofType("hair")).toEqual([]);

    mp.hair!.resolve(segmenter);
    await settle();
    expect(ofType("hair")).toEqual([
      {
        type: "hair",
        status: "ready",
        delegate: "GPU",
        steps: [expect.arrayContaining(["hair model"]), expect.anything()],
      },
    ]);
  });

  it("says so when the face model won't load", async () => {
    mp.faceLoads = "fails";
    send({ type: "setup", files });
    await settle();
    expect(posted).toEqual([{ type: "failed", message: "no model" }]);
  });

  it("answers every frame and frees it, and captures once the face and hairline are read", async () => {
    send({ type: "setup", files });
    await settle();
    mp.hair!.resolve(segmenter);
    await settle();
    send({ type: "start", scan: 1, minScanMs: 0 });

    const sent = frames(30 + HAIR_SAMPLES);
    expect(ofType("frame")).toHaveLength(sent.length);
    expect(sent.every((frame) => vi.mocked(frame.close).mock.calls.length === 1)).toBe(true);
    expect(ofType("frame").at(-1)!.state!.check.ok).toBe(true);
    const [capture] = ofType("capture");
    expect(capture.scan).toBe(1);
    expect(capture.capture.measurements.lengthToCheekWidth).toBeGreaterThan(0);
    expect(mp.segments).toBe(1 + HAIR_SAMPLES); // the warm-up, then only once the face is measured

    frames(3); // after the capture: answered, with nothing to say
    expect(
      ofType("frame")
        .slice(-3)
        .map((m) => m.state),
    ).toEqual([null, null, null]);
    expect(ofType("capture")).toHaveLength(1);
  });

  it("tracks while the hair model is still loading", async () => {
    send({ type: "setup", files });
    await settle();
    send({ type: "start", scan: 1, minScanMs: 0 });
    frames(31);
    expect(ofType("frame").at(-1)!.state!.progress).toBe(1);
    expect(ofType("capture")).toEqual([]); // waiting a little for the hairline
  });

  it("ignores frames from a scan that was stopped or replaced", async () => {
    send({ type: "setup", files });
    await settle();
    send({ type: "start", scan: 1, minScanMs: 0 });
    send({ type: "stop" });
    const [stale] = frames(1, 1);
    expect(ofType("frame")).toEqual([{ type: "frame", scan: 1, state: null }]);
    expect(stale.close).toHaveBeenCalled();
    send({ type: "start", scan: 2, minScanMs: 0 });
    frames(1, 1);
    expect(ofType("frame").at(-1)!.state).toBeNull();
    frames(1, 2);
    expect(ofType("frame").at(-1)!.state).not.toBeNull();
  });

  it("frees the models when closed, even one still loading", async () => {
    send({ type: "setup", files });
    await settle();
    send({ type: "close" });
    mp.hair!.resolve(segmenter);
    await settle();
    expect(mp.closed.sort()).toEqual(["face", "hair"]);
    expect(ofType("hair")).toEqual([]);
  });
});
