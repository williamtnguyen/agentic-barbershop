/**
 * The live face guide: runs MediaPipe on each camera frame in the browser, checks the
 * frame, and after about a second of steady good frames reports the median measurements.
 * Nothing leaves the device here; the caller sends only the final numbers.
 *
 * Setup: the engine, the face model, then the hair model, each run once on a blank frame,
 * all before the camera shows. Setting a model up holds the page's thread, so doing it
 * while the client watches themselves froze the picture; the page shows a spinner that
 * keeps turning meanwhile (ConsultPanel.tsx), and gets a turn between steps. A hair model
 * that won't load only costs the hairline (hairGate.ts).
 */

import { FaceLandmarker, FilesetResolver, ImageSegmenter } from "@mediapipe/tasks-vision";

import { type FaceMeasurements, type Landmarks, LANDMARKS, measure, medianOf } from "./geometry";
import { HAIR_SAMPLES, hairDone, type HairStatus } from "./hairGate";
import { findHairline, type Hairline } from "./hairline";
import { timed } from "./loadTimes";
import type { FaceConnections } from "./overlay";
import { checkFrame, type FrameCheck, SteadyWindow } from "./quality";

import { FACE_MODEL, HAIR_MODEL, WASM_BASE } from "./assets";

/** Let the page take a turn (paint, input) between heavy setup steps. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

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
  await breathe();
  const blank = blankFrame();
  await timed("warm-up", async () => void faces.detectForVideo(blank, performance.now()));
  await breathe();

  let hair: ImageSegmenter | null = null;
  let hairStatus: HairStatus;
  try {
    hair = await timed("hair model", () =>
      withGpuFallback((delegate) =>
        ImageSegmenter.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: HAIR_MODEL, delegate },
          runningMode: "VIDEO",
          outputCategoryMask: true,
          outputConfidenceMasks: false,
        }),
      ),
    );
    await breathe();
    const segmenter = hair;
    await timed("hair warm-up", async () => segmenter.segmentForVideo(blank, performance.now()).close());
    hairStatus = "ready";
  } catch {
    hair?.close();
    hair = null;
    hairStatus = "failed";
  }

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

        if (measured) lastGood = landmarks;
        if (check.ok) steadySince ??= now;
        else if (!measurements) steadySince = null;
        // The hairline is read only once the face is measured, so the client held still: a
        // few frames in a row, while the bar finishes. Moving starts the samples over.
        const sampleHair = measured && measurements !== null && hairlines.length < HAIR_SAMPLES;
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
        if (!check.ok) hairlines = [];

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
