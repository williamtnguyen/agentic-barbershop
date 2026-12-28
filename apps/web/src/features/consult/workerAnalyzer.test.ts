import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadTimes, resetLoadTimes } from "./loadTimes";
import type { FrameState } from "./scan";
import type { FromTracker, ToTracker } from "./tracker";
import { createWorkerAnalyzer } from "./workerAnalyzer";

/** Stands in for the tracking worker: records what the page sends, and answers when told. */
class FakeWorker {
  sent: { message: ToTracker; transfer: Transferable[] }[] = [];
  terminated = false;
  onmessage: ((event: MessageEvent<FromTracker>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: ToTracker, transfer: Transferable[] = []) {
    this.sent.push({ message, transfer });
  }
  terminate() {
    this.terminated = true;
  }
  answer(message: FromTracker) {
    this.onmessage?.({ data: message } as MessageEvent<FromTracker>);
  }
  of<T extends ToTracker["type"]>(type: T) {
    return this.sent.map((s) => s.message).filter((m): m is Extract<ToTracker, { type: T }> => m.type === type);
  }
}

const CONNECTIONS = { mesh: [{ start: 0, end: 1 }], contours: [], irises: [] };
const STATE: FrameState = { check: { ok: true, nudge: "Hold still" }, landmarks: null, progress: 0.4 };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createWorkerAnalyzer", () => {
  let worker: FakeWorker;
  let nextFrame: () => void;
  const video = { readyState: 4, currentTime: 0 } as HTMLVideoElement;

  async function ready() {
    const setup = createWorkerAnalyzer(worker as unknown as Worker);
    worker.answer({ type: "ready", connections: CONNECTIONS, delegate: "GPU", steps: [["face model", 900]] });
    return setup;
  }
  /** A new camera frame, copied and sent. */
  async function cameraFrame() {
    video.currentTime += 1 / 30;
    nextFrame();
    await settle();
  }

  beforeEach(() => {
    worker = new FakeWorker();
    resetLoadTimes();
    video.currentTime = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
      nextFrame = cb;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal("createImageBitmap", async () => ({ close: vi.fn() }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sets up the worker with full addresses for the engine's module build and the models", async () => {
    const { connections, delegate } = await ready();
    const [setup] = worker.of("setup");
    expect(setup.files.module).toBe(true);
    expect(setup.files.wasmBase).toMatch(/^http:\/\/localhost(:\d+)?\/mediapipe\//);
    expect(setup.files.faceModel).toMatch(/^https?:\/\//);
    expect(connections).toEqual(CONNECTIONS);
    expect(delegate).toBe("GPU");
    expect(loadTimes()).toBe("face model 0.9s · face GPU");
  });

  it("fails when the worker can't set up, and stops it", async () => {
    const setup = createWorkerAnalyzer(worker as unknown as Worker);
    worker.answer({ type: "failed", message: "no WebGL" });
    await expect(setup).rejects.toThrow("no WebGL");
    expect(worker.terminated).toBe(true);
  });

  it("fails when the worker script won't run", async () => {
    const setup = createWorkerAnalyzer(worker as unknown as Worker);
    worker.onerror!({ message: "SyntaxError", preventDefault() {} } as ErrorEvent);
    await expect(setup).rejects.toThrow("SyntaxError");
  });

  it("keeps one frame in the worker at a time and shows each answer", async () => {
    const { analyzer } = await ready();
    const onFrame = vi.fn();
    analyzer.start(video, onFrame, vi.fn(), { minScanMs: 0 });
    expect(worker.of("start")).toEqual([{ type: "start", scan: 1, minScanMs: 0 }]);
    await settle(); // the first frame
    await cameraFrame();
    await cameraFrame();
    expect(worker.of("frame")).toHaveLength(1); // still waiting on the first
    expect(worker.sent.at(-1)!.transfer).toHaveLength(1); // the bitmap moves, not copies

    worker.answer({ type: "frame", scan: 1, state: STATE });
    expect(onFrame).toHaveBeenCalledWith(STATE);
    await cameraFrame();
    expect(worker.of("frame")).toHaveLength(2);
  });

  it("hands over the capture once, and ignores a stopped scan's answers", async () => {
    const { analyzer } = await ready();
    const onFrame = vi.fn();
    const onCapture = vi.fn();
    analyzer.start(video, onFrame, onCapture);
    await settle();
    const capture = { measurements: {}, hairline: null, hairlineHidden: false } as never;
    worker.answer({ type: "frame", scan: 1, state: STATE });
    worker.answer({ type: "capture", scan: 1, capture });
    worker.answer({ type: "capture", scan: 1, capture });
    expect(onCapture).toHaveBeenCalledTimes(1);
    expect(worker.of("stop")).toHaveLength(1);

    analyzer.start(video, onFrame, onCapture);
    worker.answer({ type: "frame", scan: 1, state: STATE }); // from the first scan
    expect(onFrame).toHaveBeenCalledTimes(1);
  });

  it("notes the hair model's setup whenever it finishes", async () => {
    await ready();
    worker.answer({ type: "hair", status: "failed", delegate: null, steps: [] });
    expect(loadTimes()).toContain("hair failed");
  });

  it("closes the worker", async () => {
    const { analyzer } = await ready();
    analyzer.close();
    expect(worker.of("close")).toHaveLength(1);
    expect(worker.terminated).toBe(true);
  });
});
