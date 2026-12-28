/**
 * Face tracking in a worker: the models, and the scan rules, run off the page's thread, so
 * setting the models up (a second or more on a phone) and running them on each frame never
 * holds the page. The camera picture keeps moving and taps answer at once.
 *
 * The page sends one frame at a time as an ImageBitmap and waits for its answer before
 * sending the next, so frames never pile up here. The face model is set up first and
 * tracking starts as soon as it's ready; the hair model follows, and the scan waits a
 * little for it once the face is measured (hairGate.ts).
 *
 * tracker.worker.ts is the worker itself; this module is its logic, to test without one.
 */

import type { HairStatus } from "./hairGate";
import {
  type Delegate,
  type FaceModel,
  faceConnections,
  type HairModel,
  loadEngine,
  loadFace,
  loadHair,
} from "./models";
import type { ModelFiles } from "./models";
import type { FaceConnections } from "./overlay";
import { type Capture, type FrameState, ScanSession } from "./scan";

export type Step = [label: string, ms: number];

export type ToTracker =
  | { type: "setup"; files: ModelFiles }
  | { type: "start"; scan: number; minScanMs: number }
  | { type: "frame"; scan: number; frame: ImageBitmap; now: number }
  | { type: "stop" }
  | { type: "close" };

export type FromTracker =
  | { type: "ready"; connections: FaceConnections; delegate: Delegate; steps: Step[] }
  | { type: "failed"; message: string }
  | { type: "hair"; status: Exclude<HairStatus, "loading">; delegate: Delegate | null; steps: Step[] }
  | { type: "frame"; scan: number; state: FrameState | null }
  | { type: "capture"; scan: number; capture: Capture };

export function createTracker(post: (message: FromTracker) => void, now: () => number = () => performance.now()) {
  let faces: FaceModel | null = null;
  let hair: HairModel | null = null;
  let hairStatus: HairStatus = "loading";
  let scan: { id: number; session: ScanSession } | null = null;
  let closed = false;

  async function setup(files: ModelFiles) {
    const steps: Step[] = [];
    const timed = async <T>(label: string, work: () => Promise<T>) => {
      const start = now();
      const value = await work();
      steps.push([label, now() - start]);
      return value;
    };
    let fileset;
    try {
      fileset = await loadEngine(files, timed);
      const face = await loadFace(fileset, files, timed);
      faces = face.model;
      post({ type: "ready", connections: faceConnections(), delegate: face.delegate, steps: steps.splice(0) });
    } catch (error) {
      post({ type: "failed", message: error instanceof Error ? error.message : String(error) });
      return;
    }
    const loaded = await loadHair(fileset, files, timed);
    if (closed) return loaded?.model.close();
    hair = loaded?.model ?? null;
    hairStatus = hair ? "ready" : "failed";
    post({ type: "hair", status: hairStatus, delegate: loaded?.delegate ?? null, steps });
  }

  /** One frame: its state, or null when there's no scan for it (it ended, or not set up yet). */
  function frame(id: number, bitmap: ImageBitmap, at: number): [FrameState | null, Capture | null] {
    try {
      if (!faces || !scan || scan.id !== id || scan.session.finished) return [null, null];
      const found = faces.detect(bitmap, at);
      const model = hair;
      const { state, capture } = scan.session.frame(
        { now: at, width: bitmap.width, height: bitmap.height, ...found },
        model && ((use) => model.segment(bitmap, at, use)),
      );
      return [state, capture];
    } catch {
      return [null, null]; // a frame the model couldn't read: the next one may do
    } finally {
      bitmap.close();
    }
  }

  return function onMessage(message: ToTracker) {
    switch (message.type) {
      case "setup":
        void setup(message.files);
        break;
      case "start":
        scan = { id: message.scan, session: new ScanSession(message.minScanMs, () => hairStatus) };
        break;
      case "frame": {
        // Every frame gets an answer, even one with nothing to say, so the page sends the next.
        const [state, capture] = frame(message.scan, message.frame, message.now);
        post({ type: "frame", scan: message.scan, state });
        if (capture) post({ type: "capture", scan: message.scan, capture });
        break;
      }
      case "stop":
        scan = null;
        break;
      case "close":
        closed = true;
        scan = null;
        faces?.close();
        hair?.close();
        faces = hair = null;
        break;
    }
  };
}
