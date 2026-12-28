/**
 * Loads face tracking once per page and shares it.
 *
 * Setting it up (downloading the engine and models, compiling the engine, loading the
 * models onto the graphics chip) takes seconds on a phone. Where the browser can, it runs
 * in a worker (workerAnalyzer.ts), so the page never freezes and it can start as soon as
 * the Consult tab opens (`preloadFaceTracking`). Where it can't, or the worker fails, it
 * runs on the page's thread (analyzer.ts): the tab only downloads the files, and setup
 * waits for Start camera (`loadFaceTracking`), behind a spinner.
 */

import type { Analyzer } from "./analyzer";
import { faceTrackingFiles } from "./assets";
import { note } from "./loadTimes";
import type { FaceConnections } from "./overlay";

export interface FaceTracking {
  analyzer: Analyzer;
  connections: FaceConnections;
}

let loading: Promise<FaceTracking> | null = null;

/** A worker needs to copy camera frames (createImageBitmap) and draw off the page (OffscreenCanvas). */
export function canTrackInWorker() {
  return (
    typeof Worker !== "undefined" && typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined"
  );
}

/** Set up in a worker, or (`onPage`) on the page's thread where a worker can't. */
async function setUp(onPage: boolean): Promise<FaceTracking> {
  if (canTrackInWorker()) {
    try {
      const { createWorkerAnalyzer } = await import("./workerAnalyzer");
      const tracking = await createWorkerAnalyzer();
      note("tracking", "worker");
      return tracking;
    } catch (error) {
      // Set up on the page instead: slower to start, but it works.
      if (!onPage) throw error;
    }
  }
  if (!onPage) throw new Error("Face tracking can't run in a worker here.");
  const { createAnalyzer, FACE_CONNECTIONS } = await import("./analyzer");
  const analyzer = await createAnalyzer();
  note("tracking", "page");
  return { analyzer, connections: FACE_CONNECTIONS };
}

export function loadFaceTracking(): Promise<FaceTracking> {
  return track(true);
}

function track(onPage: boolean): Promise<FaceTracking> {
  loading ??= setUp(onPage);
  // A failed load (say, offline) shouldn't stick: the next try starts over.
  loading.catch(() => {
    loading = null;
  });
  return loading;
}

/**
 * Free face tracking (the worker and the graphics chip's memory) when the page goes away,
 * so a reload or the next page doesn't start while this one still holds them.
 */
export function releaseFaceTracking() {
  const loaded = loading;
  loading = null;
  loaded?.then(({ analyzer }) => analyzer.close()).catch(() => {});
}

let downloading = false;

/**
 * Get face tracking ready when the Consult tab opens, unless the client asked their browser
 * to save data. In a worker it's set up in full, which costs the page nothing, so Start
 * camera usually finds it ready. On the page's thread setting it up would freeze the tab,
 * so its files are only downloaded into the browser cache.
 */
export function preloadFaceTracking() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData || downloading || loading) return;
  if (canTrackInWorker()) {
    // A failure here only means Start camera tries again, on the page if need be.
    void track(false).catch(() => {});
    return;
  }
  downloading = true;
  for (const url of faceTrackingFiles(canTrackInWorker())) {
    // Low priority, so the page's own requests go first. A failed one is fetched again
    // when face tracking is set up.
    fetch(url, { priority: "low" } as RequestInit).catch(() => {});
  }
}

/** For tests: forget the loaded instance. */
export function resetFaceTracking() {
  loading = null;
  downloading = false;
}
