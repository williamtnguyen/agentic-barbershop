/**
 * The live face guide on the page's own thread: the fallback for browsers that can't run
 * tracking in a worker (workerAnalyzer.ts, faceTracking.ts). Runs MediaPipe on each camera
 * frame, and the scan rules (scan.ts) say when it's done. Nothing leaves the device here;
 * the caller sends only the final numbers.
 *
 * Setup: the engine, the face model, then the hair model, each run once on a blank frame,
 * all before the camera shows. Setting a model up holds the page's thread, so doing it
 * while the client watches themselves froze the picture; the page shows a spinner
 * meanwhile (ConsultPanel.tsx), and gets a turn between steps.
 */

import type { HairStatus } from "./hairGate";
import { note, timed } from "./loadTimes";
import { breathe, faceConnections, loadEngine, loadFace, loadHair } from "./models";
import type { FaceConnections } from "./overlay";
import { type Capture, type FrameState, MIN_SCAN_MS, type ScanOptions, ScanSession } from "./scan";

import { FACE_MODEL, HAIR_MODEL, WASM_BASE } from "./assets";

export { type Capture, type FrameState, MIN_SCAN_MS, type ScanOptions } from "./scan";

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

const FILES = { wasmBase: WASM_BASE, module: false, faceModel: FACE_MODEL, hairModel: HAIR_MODEL };

export async function createAnalyzer(): Promise<Analyzer> {
  const fileset = await loadEngine(FILES, timed);
  const face = await loadFace(fileset, FILES, timed);
  const faces = face.model;
  note("face", face.delegate);
  await breathe();
  const loaded = await loadHair(fileset, FILES, timed);
  note("hair", loaded?.delegate ?? "failed");
  const hair = loaded?.model ?? null;
  const hairStatus: HairStatus = hair ? "ready" : "failed";

  let frameRequest = 0;
  let running = false;
  const stop = () => {
    running = false;
    cancelAnimationFrame(frameRequest);
  };

  return {
    start(video, onFrame, onCapture, { minScanMs = MIN_SCAN_MS } = {}) {
      running = true;
      const scan = new ScanSession(minScanMs, () => hairStatus);
      let lastTime = -1;

      const tick = () => {
        if (!running) return;
        frameRequest = requestAnimationFrame(tick);
        if (video.readyState < 2 || video.currentTime === lastTime) return;
        lastTime = video.currentTime;

        const now = performance.now();
        const found = faces.detect(video, now);
        const { state, capture } = scan.frame(
          { now, width: video.videoWidth, height: video.videoHeight, ...found },
          hair && ((use) => hair.segment(video, now, use)),
        );
        onFrame(state);
        if (capture) {
          stop();
          onCapture(capture);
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
export const FACE_CONNECTIONS: FaceConnections = faceConnections();
