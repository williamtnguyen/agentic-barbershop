/**
 * Loads face tracking once per page and shares it.
 *
 * In two parts, because only one of them is free. Downloading the engine and models happens
 * off the page's thread, so opening the Consult tab starts it (`preloadFaceTracking`, unless
 * the browser asks to save data). Setting them up (compiling the engine, loading the models
 * onto the graphics chip) runs on the page's thread and can hold it for a second or more on
 * a phone, freezing anything animating. So that waits for Start camera (`loadFaceTracking`),
 * and runs while the camera asks for permission and starts.
 */

import type { Analyzer } from "./analyzer";
import { FACE_TRACKING_FILES } from "./assets";
import type { FaceConnections } from "./overlay";

export interface FaceTracking {
  analyzer: Analyzer;
  connections: FaceConnections;
}

let loading: Promise<FaceTracking> | null = null;

export function loadFaceTracking(): Promise<FaceTracking> {
  loading ??= import("./analyzer").then(async ({ createAnalyzer, FACE_CONNECTIONS }) => ({
    analyzer: await createAnalyzer(),
    connections: FACE_CONNECTIONS,
  }));
  // A failed load (say, offline) shouldn't stick: the next try starts over.
  loading.catch(() => {
    loading = null;
  });
  return loading;
}

let downloading = false;

/**
 * Download face tracking's files into the browser cache, without setting anything up,
 * unless the client asked their browser to save data. Once per page.
 */
export function preloadFaceTracking() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData || downloading || loading) return;
  downloading = true;
  for (const url of FACE_TRACKING_FILES) {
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
