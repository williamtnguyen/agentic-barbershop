/**
 * Where face tracking's files come from. Kept apart from analyzer.ts so the Consult tab can
 * download them ahead of time without loading MediaPipe itself.
 */

// MediaPipe's engine and models are served from our own site, cached for good (see
// vite.config.ts and face-models.ts).
export const WASM_BASE = `${import.meta.env.BASE_URL}mediapipe/${__MEDIAPIPE_VERSION__}`;
export const FACE_MODEL = __FACE_MODEL_URL__;
export const HAIR_MODEL = __HAIR_MODEL_URL__;

/**
 * Every file setting up face tracking fetches, biggest wait first: with the engine's module
 * build for the worker (workerAnalyzer.ts), or the plain one for the page's thread.
 */
export function faceTrackingFiles(inWorker: boolean) {
  const engine = `${WASM_BASE}/vision_wasm${inWorker ? "_module" : ""}_internal`;
  return [`${engine}.wasm`, `${engine}.js`, FACE_MODEL, HAIR_MODEL];
}
