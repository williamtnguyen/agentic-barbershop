/**
 * The live face guide: runs MediaPipe on each camera frame in the browser, checks the
 * frame, and after about a second of steady good frames reports the median measurements.
 * Nothing leaves the device here; the caller sends only the final numbers.
 *
 * Loading order, fastest start first: the engine, then the face model (tracking can start),
 * then the hair model in the background (only the hairline needs it; see hairGate.ts).
 */

import { FaceLandmarker, FilesetResolver, ImageSegmenter } from "@mediapipe/tasks-vision";

import { type FaceMeasurements, type Landmarks, LANDMARKS, measure, medianOf } from "./geometry";
import { HAIR_SAMPLES, hairDone, type HairStatus } from "./hairGate";
import { findHairline, type Hairline } from "./hairline";
import { timed } from "./loadTimes";
import type { FaceConnections } from "./overlay";
import { checkFrame, type FrameCheck, SteadyWindow } from "./quality";

// MediaPipe's engine is served from our own site (see vite.config.ts); the models load
// from Google's storage the first time, then from the browser cache.
const WASM_BASE = `${import.meta.env.BASE_URL}mediapipe/${__MEDIAPIPE_VERSION__}`;
const FACE_MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const HAIR_MODEL =
  "https://storage.googleapis.com/mediapipe-models/image_segmenter/hair_segmenter/float32/latest/hair_segmenter.tflite";

const HAIR_EVERY = 3; // hair segmentation is slower; run it on every third good frame

export interface Capture {
  measurements: FaceMeasurements;
  /** Null when hair covered the forehead or wasn't found in most frames. */
  hairline: Hairline | null;
  hairlineHidden: boolean;
  /** The last good frame's points, for drawing the scan on the result (ScanResult.tsx). */
  landmarks?: Landmarks | null;
}

export interface FrameState {
  check: FrameCheck;
  landmarks: Landmarks | null;
  progress: number;
}

/**
 * The shortest a scan takes, counted from the start of the client's current steady
 * stretch. The face is usually measured within a second; the rest is a short beat so the
 * progress bar reads as a scan (the result shows the photo, so it needn't be long).
 */
export const MIN_SCAN_MS = 1500;

export interface ScanOptions {
  minScanMs?: number;
}

export interface Analyzer {
  start(
    video: HTMLVideoElement,
    onFrame: (state: FrameState) => void,
    onCapture: (capture: Capture) => void,
    options?: ScanOptions,
  ): void;
  stop(): void;
  close(): void;
}

async function withGpuFallback<T>(make: (delegate: "GPU" | "CPU") => Promise<T>): Promise<T> {
  try {
    return await make("GPU");
  } catch {
    return await make("CPU");
  }
}

/** A blank frame: running each model on it once sets up the GPU before real frames arrive. */
function blankFrame() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  canvas.getContext("2d")?.fillRect(0, 0, 128, 128);
  return canvas;
}

export async function createAnalyzer(): Promise<Analyzer> {
  const fileset = await timed("engine", () => FilesetResolver.forVisionTasks(WASM_BASE));
  const faces = await timed("face model", () =>
    withGpuFallback((delegate) =>
      FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate },
        runningMode: "VIDEO",
        numFaces: 1,
        outputFaceBlendshapes: true,
      }),
    ),
  );
  const blank = blankFrame();
  await timed("warm-up", async () => void faces.detectForVideo(blank, performance.now()));

  // The hair model loads while the client gets into position.
  let hair: ImageSegmenter | null = null;
  let hairStatus: HairStatus = "loading";
  let closed = false;
  timed("hair model", () =>
    withGpuFallback((delegate) =>
      ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: HAIR_MODEL, delegate },
        runningMode: "VIDEO",
        outputCategoryMask: true,
        outputConfidenceMasks: false,
      }),
    ),
  ).then(
    (segmenter) => {
      if (closed) return segmenter.close();
      segmenter.segmentForVideo(blank, performance.now()).close();
      hair = segmenter;
      hairStatus = "ready";
    },
    () => {
      hairStatus = "failed";
    },
  );

  let frameRequest = 0;
  let running = false;
  const stop = () => {
    running = false;
    cancelAnimationFrame(frameRequest);
  };

  return {
    start(video, onFrame, onCapture, { minScanMs = MIN_SCAN_MS } = {}) {
      running = true;
      const window = new SteadyWindow<FaceMeasurements>(30);
      let hairlines: (Hairline | null)[] = [];
      let lastTime = -1;
      let goodFrames = 0;
      // Set once the face is measured; the capture may still wait briefly for the hairline.
      let measurements: FaceMeasurements[] | null = null;
      let measuredAt = 0;
      // When the current steady stretch began; a scan takes at least minScanMs from here.
      let steadySince: number | null = null;
      let lastGood: Landmarks | null = null;

      const tick = () => {
        if (!running) return;
        frameRequest = requestAnimationFrame(tick);
        if (video.readyState < 2 || video.currentTime === lastTime) return;
        lastTime = video.currentTime;

        const now = performance.now();
        const frame = { width: video.videoWidth, height: video.videoHeight };
        const result = faces.detectForVideo(video, now);
        const landmarks = result.faceLandmarks[0] ?? null;
        const jawOpen = result.faceBlendshapes?.[0]?.categories.find((c) => c.categoryName === "jawOpen")?.score ?? 0;
        const check = checkFrame(landmarks, jawOpen, frame);
        const measured = landmarks && check.ok ? measure(landmarks, frame.width, frame.height) : null;

        if (measured) {
          goodFrames++;
          lastGood = landmarks;
        }
        if (check.ok) steadySince ??= now;
        else if (!measurements) steadySince = null;
        // Once the face is measured, sample every good frame until there are enough hairline
        // samples, then go back to every third.
        const needHair = measurements !== null && hairlines.length < HAIR_SAMPLES;
        const sampleHair = measured && hair && (needHair || (goodFrames - 1) % HAIR_EVERY === 0);
        if (sampleHair && hair) {
          const segmented = hair.segmentForVideo(video, now);
          const mask = segmented.categoryMask;
          if (mask && landmarks) {
            const at = (name: keyof typeof LANDMARKS) => ({
              x: landmarks[LANDMARKS[name]].x * mask.width,
              y: landmarks[LANDMARKS[name]].y * mask.height,
            });
            const found = findHairline(
              { width: mask.width, height: mask.height, data: mask.getAsUint8Array() },
              {
                foreheadTop: at("foreheadTop"),
                templeLeft: at("foreheadLeft"),
                templeRight: at("foreheadRight"),
                glabella: at("glabella"),
                chin: at("chin"),
              },
            );
            hairlines.push(found.visible ? found.hairline : null);
          }
          segmented.close();
        }
        if (!check.ok) {
          goodFrames = 0;
          hairlines = [];
        }

        if (!measurements) {
          measurements = window.push(check.ok, measured);
          measuredAt = now;
        }
        // The bar shows whichever is further behind: frames gathered or the minimum time.
        const timeShare = steadySince === null ? 0 : minScanMs > 0 ? Math.min(1, (now - steadySince) / minScanMs) : 1;
        const progress = measurements ? timeShare : Math.min(window.progress, timeShare);
        onFrame({ check, landmarks, progress });
        if (measurements && timeShare >= 1 && hairDone(hairStatus, hairlines.length, now - measuredAt)) {
          stop();
          const visible = hairlines.filter((h): h is Hairline => h !== null);
          const hairlineHidden = hairlines.length > 0 && visible.length * 2 < hairlines.length;
          onCapture({
            measurements: medianOf(measurements),
            hairline: !hairlineHidden && visible.length ? medianOf(visible) : null,
            hairlineHidden,
            landmarks: lastGood,
          });
        }
      };
      tick();
    },
    stop,
    close() {
      stop();
      closed = true;
      faces.close();
      hair?.close();
    },
  };
}

/** Index pairs MediaPipe uses for drawing the face, grouped for the overlay. */
export const FACE_CONNECTIONS: FaceConnections = {
  mesh: FaceLandmarker.FACE_LANDMARKS_TESSELATION,
  contours: [
    ...FaceLandmarker.FACE_LANDMARKS_FACE_OVAL,
    ...FaceLandmarker.FACE_LANDMARKS_LEFT_EYE,
    ...FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE,
    ...FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW,
    ...FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW,
    ...FaceLandmarker.FACE_LANDMARKS_LIPS,
  ],
  irises: [...FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS, ...FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS],
};
