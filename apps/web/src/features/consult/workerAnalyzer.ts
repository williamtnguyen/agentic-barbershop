/**
 * The page's side of face tracking in a worker (tracker.ts): the same Analyzer as
 * analyzer.ts, but the page only copies camera frames and draws what comes back.
 *
 * One frame is in the worker at a time: the next is copied only once the last is answered,
 * so a slow phone tracks fewer frames rather than falling behind the picture.
 */

import type { Analyzer } from "./analyzer";
import { FACE_MODEL, HAIR_MODEL, WASM_BASE } from "./assets";
import { note, record } from "./loadTimes";
import type { Delegate } from "./models";
import type { FaceConnections } from "./overlay";
import { MIN_SCAN_MS } from "./scan";
import type { FromTracker, ToTracker } from "./tracker";

export interface WorkerTracking {
  analyzer: Analyzer;
  connections: FaceConnections;
  delegate: Delegate;
}

export function makeTrackerWorker(): Worker {
  // A module, so it runs the same in development; it loads the engine's module build.
  return new Worker(new URL("./tracker.worker.ts", import.meta.url), { type: "module", name: "face-tracking" });
}

export function createWorkerAnalyzer(worker: Worker = makeTrackerWorker()): Promise<WorkerTracking> {
  const send = (message: ToTracker, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
  // Setup's answer first, then the running scan's frames.
  let listener: (message: FromTracker) => void = () => {};
  worker.onmessage = (event: MessageEvent<FromTracker>) => {
    const message = event.data;
    if (message.type === "hair") {
      // The hair model loads after tracking is ready, whenever it's done.
      for (const [label, ms] of message.steps) record(label, ms);
      note("hair", message.delegate ?? "failed");
    } else listener(message);
  };

  return new Promise((resolve, reject) => {
    const fail = (why: string) => {
      worker.terminate();
      reject(new Error(why));
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      fail(event.message || "The face tracking worker didn't start.");
    };
    listener = (message) => {
      if (message.type === "failed") return fail(message.message);
      if (message.type !== "ready") return;
      worker.onerror = null;
      for (const [label, ms] of message.steps) record(label, ms);
      note("face", message.delegate);
      resolve({ analyzer: analyzer(), connections: message.connections, delegate: message.delegate });
    };
    send({
      type: "setup",
      files: {
        wasmBase: absolute(WASM_BASE),
        module: true,
        faceModel: absolute(FACE_MODEL),
        hairModel: absolute(HAIR_MODEL),
      },
    });
  });

  function analyzer(): Analyzer {
    let scanId = 0;
    let running = false;
    let frameRequest = 0;
    const stop = () => {
      if (!running) return;
      running = false;
      cancelAnimationFrame(frameRequest);
      send({ type: "stop" });
    };

    return {
      start(video, onFrame, onCapture, { minScanMs = MIN_SCAN_MS } = {}) {
        const id = ++scanId;
        running = true;
        let busy = false;
        let lastTime = -1;
        send({ type: "start", scan: id, minScanMs });

        listener = (message) => {
          if (message.type === "frame" && message.scan === id) {
            busy = false;
            if (running && message.state) onFrame(message.state);
          } else if (message.type === "capture" && running && message.scan === id) {
            stop();
            onCapture(message.capture);
          }
        };

        const tick = () => {
          if (!running || id !== scanId) return;
          frameRequest = requestAnimationFrame(tick);
          if (busy || video.readyState < 2 || video.currentTime === lastTime) return;
          lastTime = video.currentTime;
          busy = true;
          const now = performance.now();
          createImageBitmap(video).then(
            (frame) => {
              if (!running || id !== scanId) {
                frame.close();
                busy = false;
                return;
              }
              send({ type: "frame", scan: id, frame, now }, [frame]);
            },
            () => {
              busy = false; // this frame couldn't be copied; try the next
            },
          );
        };
        tick();
      },
      stop,
      close() {
        stop();
        send({ type: "close" });
        worker.terminate();
      },
    };
  }
}

/** The worker resolves paths against its own address, so it gets full ones. */
function absolute(url: string) {
  return new URL(url, location.href).href;
}
