/**
 * Setting up MediaPipe's face and hair models, the same way on the page's thread
 * (analyzer.ts) and in the tracking worker (tracker.ts). Each model runs once on a blank
 * frame, so its first real frame doesn't pay for setting up the graphics chip.
 */

import { FaceLandmarker, FilesetResolver, ImageSegmenter } from "@mediapipe/tasks-vision";

import type { Landmarks } from "./geometry";
import type { FaceConnections } from "./overlay";
import type { HairMask } from "./scan";

export type Delegate = "GPU" | "CPU";
export type Timer = <T>(label: string, work: () => Promise<T>) => Promise<T>;

export interface ModelFiles {
  wasmBase: string;
  /** The engine's module build, which a module worker can import (it has no importScripts). */
  module: boolean;
  faceModel: string;
  hairModel: string;
}

type Fileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;

/** What a model takes as a frame: a video, a canvas or (in a worker) an ImageBitmap. */
export type Frame = Parameters<FaceLandmarker["detectForVideo"]>[0];

/** Let other work take a turn (paint, input, messages) between heavy setup steps. */
export const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Each model takes its own copy of the engine, made by the ModuleFactory its loader script
 * sets, and MediaPipe clears that factory once used. A plain script sets it again each time
 * it runs; a module runs only once, so in a worker (the engine's module build) the factory
 * is put back from the module before each model.
 */
async function primeEngine(fileset: Fileset, module: boolean) {
  if (!module) return;
  const scope = globalThis as { ModuleFactory?: unknown };
  if (scope.ModuleFactory) return;
  const loaded = (await import(/* @vite-ignore */ fileset.wasmLoaderPath)) as { default?: unknown };
  scope.ModuleFactory = loaded.default;
}

async function withGpuFallback<T>(make: (delegate: Delegate) => Promise<T>): Promise<[T, Delegate]> {
  try {
    return [await make("GPU"), "GPU"];
  } catch {
    return [await make("CPU"), "CPU"];
  }
}

/** A blank frame, in a worker too (no document there). */
function blankFrame(): Frame {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(128, 128);
    canvas.getContext("2d")?.fillRect(0, 0, 128, 128);
    return canvas as unknown as Frame;
  }
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  canvas.getContext("2d")?.fillRect(0, 0, 128, 128);
  return canvas;
}

export interface FaceModel {
  detect(frame: Frame, now: number): { landmarks: Landmarks | null; jawOpen: number };
  close(): void;
}

export interface HairModel {
  /** Run on `frame` and lend the mask to `use`; the mask is freed afterwards. */
  segment(frame: Frame, now: number, use: (mask: HairMask) => void): void;
  close(): void;
}

export function loadEngine(files: ModelFiles, timed: Timer): Promise<Fileset> {
  return timed("engine", () => FilesetResolver.forVisionTasks(files.wasmBase, files.module));
}

export async function loadFace(
  fileset: Fileset,
  files: ModelFiles,
  timed: Timer,
): Promise<{ model: FaceModel; delegate: Delegate }> {
  const [faces, delegate] = await timed("face model", () =>
    withGpuFallback(async (delegate) => {
      await primeEngine(fileset, files.module);
      return FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: files.faceModel, delegate },
        runningMode: "VIDEO",
        numFaces: 1,
        outputFaceBlendshapes: true,
      });
    }),
  );
  await breathe();
  const blank = blankFrame();
  await timed("warm-up", async () => void faces.detectForVideo(blank, performance.now()));
  await breathe();
  return {
    delegate,
    model: {
      detect(frame, now) {
        const result = faces.detectForVideo(frame, now);
        const jawOpen = result.faceBlendshapes?.[0]?.categories.find((c) => c.categoryName === "jawOpen")?.score ?? 0;
        return { landmarks: result.faceLandmarks[0] ?? null, jawOpen };
      },
      close: () => faces.close(),
    },
  };
}

/** The hair model, or null when it won't load (that only costs the hairline: hairGate.ts). */
export async function loadHair(
  fileset: Fileset,
  files: ModelFiles,
  timed: Timer,
): Promise<{ model: HairModel; delegate: Delegate } | null> {
  let hair: ImageSegmenter | null = null;
  try {
    const [segmenter, delegate] = await timed("hair model", () =>
      withGpuFallback(async (delegate) => {
        await primeEngine(fileset, files.module);
        return ImageSegmenter.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: files.hairModel, delegate },
          runningMode: "VIDEO",
          outputCategoryMask: true,
          outputConfidenceMasks: false,
        });
      }),
    );
    hair = segmenter;
    await breathe();
    const blank = blankFrame();
    await timed("hair warm-up", async () => segmenter.segmentForVideo(blank, performance.now()).close());
    return {
      delegate,
      model: {
        segment(frame, now, use) {
          const segmented = segmenter.segmentForVideo(frame, now);
          try {
            const mask = segmented.categoryMask;
            if (mask) use({ width: mask.width, height: mask.height, data: mask.getAsUint8Array() });
          } finally {
            segmented.close();
          }
        },
        close: () => segmenter.close(),
      },
    };
  } catch {
    hair?.close();
    return null;
  }
}

/** Index pairs MediaPipe uses for drawing the face, grouped for the overlay. */
export function faceConnections(): FaceConnections {
  return {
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
}
