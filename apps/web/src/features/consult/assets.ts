/**
 * Where face tracking's files come from. Kept apart from analyzer.ts so the Consult tab can
 * download them ahead of time without loading MediaPipe itself.
 */

// MediaPipe's engine is served from our own site (see vite.config.ts); the models load
// from Google's storage the first time, then from the browser cache.
export const WASM_BASE = `${import.meta.env.BASE_URL}mediapipe/${__MEDIAPIPE_VERSION__}`;
export const FACE_MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
export const HAIR_MODEL =
  "https://storage.googleapis.com/mediapipe-models/image_segmenter/hair_segmenter/float32/latest/hair_segmenter.tflite";

/** Every file setting up face tracking fetches, biggest wait first. */
export const FACE_TRACKING_FILES = [
  `${WASM_BASE}/vision_wasm_internal.wasm`,
  `${WASM_BASE}/vision_wasm_internal.js`,
  FACE_MODEL,
  HAIR_MODEL,
];
