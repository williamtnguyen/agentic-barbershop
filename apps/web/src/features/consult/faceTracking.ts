/**
 * Loads face tracking once per page and shares it. Opening the Consult tab starts the
 * download in the background (unless the browser asks to save data), so by the time the
 * client taps Start camera it's usually ready.
 */

import type { Analyzer } from "./analyzer";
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

/** Start loading in the background, unless the client asked their browser to save data. */
export function preloadFaceTracking() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return;
  loadFaceTracking().catch(() => {});
}

/** For tests: forget the loaded instance. */
export function resetFaceTracking() {
  loading = null;
}
