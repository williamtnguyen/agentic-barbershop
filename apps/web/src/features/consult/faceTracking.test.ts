import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadTimes, resetLoadTimes } from "./loadTimes";

const fake = vi.hoisted(() => ({
  worker: vi.fn(),
  page: vi.fn(),
  closed: [] as string[],
}));

vi.mock("./workerAnalyzer", () => ({ createWorkerAnalyzer: () => fake.worker() }));
vi.mock("./analyzer", () => ({
  FACE_CONNECTIONS: { mesh: [], contours: [], irises: [] },
  createAnalyzer: () => fake.page(),
}));

const { loadFaceTracking, preloadFaceTracking, releaseFaceTracking, resetFaceTracking } =
  await import("./faceTracking");

const analyzer = (name: string) => ({ start() {}, stop() {}, close: () => fake.closed.push(name) });

describe("loadFaceTracking", () => {
  beforeEach(() => {
    resetFaceTracking();
    resetLoadTimes();
    fake.closed = [];
    fake.worker.mockReset().mockResolvedValue({ analyzer: analyzer("worker"), connections: {}, delegate: "GPU" });
    fake.page.mockReset().mockResolvedValue(analyzer("page"));
    vi.stubGlobal("Worker", class {});
    vi.stubGlobal("createImageBitmap", () => {});
    vi.stubGlobal("OffscreenCanvas", class {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it("tracks in a worker where the browser can", async () => {
    const tracking = await loadFaceTracking();
    tracking.analyzer.close();
    expect(fake.closed).toEqual(["worker"]);
    expect(fake.page).not.toHaveBeenCalled();
    expect(loadTimes()).toBe("worker");
  });

  it("tracks on the page when the worker fails", async () => {
    fake.worker.mockRejectedValue(new Error("no WebGL in workers"));
    const tracking = await loadFaceTracking();
    tracking.analyzer.close();
    expect(fake.closed).toEqual(["page"]);
    expect(loadTimes()).toBe("page");
  });

  it("tracks on the page where there are no workers that can draw", async () => {
    vi.stubGlobal("OffscreenCanvas", undefined);
    await loadFaceTracking();
    expect(fake.worker).not.toHaveBeenCalled();
    expect(fake.page).toHaveBeenCalled();
  });

  it("sets up in full when the tab opens, but never on the page then", async () => {
    preloadFaceTracking();
    await vi.waitFor(() => expect(fake.worker).toHaveBeenCalledTimes(1));
    expect(loadFaceTracking()).toBe(loadFaceTracking()); // Start camera shares it

    resetFaceTracking();
    fake.worker.mockRejectedValue(new Error("no WebGL in workers"));
    preloadFaceTracking();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.page).not.toHaveBeenCalled(); // that would freeze the tab
    await loadFaceTracking();
    expect(fake.page).toHaveBeenCalledTimes(1);
  });

  it("is set up once, and set up again after being freed", async () => {
    const first = loadFaceTracking();
    expect(loadFaceTracking()).toBe(first);
    await first;
    releaseFaceTracking();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.closed).toEqual(["worker"]);
    await loadFaceTracking();
    expect(fake.worker).toHaveBeenCalledTimes(2);
  });
});
