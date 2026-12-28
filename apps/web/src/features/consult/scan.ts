/**
 * One scan, frame by frame: checks each frame, gathers steady measurements, then samples
 * the hairline, and says when the capture is complete. No MediaPipe here: the caller runs
 * the models (on the page's thread in analyzer.ts, or in a worker in tracker.ts) and hands
 * over what they found, so the same rules apply wherever tracking runs.
 */

import { type FaceMeasurements, type Landmarks, LANDMARKS, measure, medianOf } from "./geometry";
import { HAIR_SAMPLES, hairDone, type HairStatus } from "./hairGate";
import { findHairline, type Hairline } from "./hairline";
import { checkFrame, type FrameCheck, SteadyWindow } from "./quality";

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

/** What the face model found in one frame. */
export interface FaceFrame {
  now: number;
  width: number;
  height: number;
  landmarks: Landmarks | null;
  jawOpen: number;
}

export interface HairMask {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Runs the hair model on the current frame and lends its mask to `use`. */
export type SegmentHair = (use: (mask: HairMask) => void) => void;

export class ScanSession {
  private readonly window = new SteadyWindow<FaceMeasurements>(30);
  private hairlines: (Hairline | null)[] = [];
  // Set once the face is measured; the capture may still wait briefly for the hairline.
  private measurements: FaceMeasurements[] | null = null;
  private measuredAt = 0;
  // When the current steady stretch began; a scan takes at least minScanMs from here.
  private steadySince: number | null = null;
  private lastGood: Landmarks | null = null;
  private done = false;

  constructor(
    private readonly minScanMs: number,
    /** Read each frame: the hair model may still be loading when the scan starts. */
    private readonly hairStatus: () => HairStatus,
  ) {}

  /** One frame. Returns its state, and the capture once the scan is complete (once). */
  frame(face: FaceFrame, segmentHair: SegmentHair | null): { state: FrameState; capture: Capture | null } {
    const { now, landmarks } = face;
    const check = checkFrame(landmarks, face.jawOpen, face);
    const measured = landmarks && check.ok ? measure(landmarks, face.width, face.height) : null;

    if (measured) this.lastGood = landmarks;
    if (check.ok) this.steadySince ??= now;
    else if (!this.measurements) this.steadySince = null;
    // The hairline is read only once the face is measured, so the client held still: a
    // few frames in a row, while the bar finishes. Moving starts the samples over.
    const sampleHair = measured && this.measurements !== null && this.hairlines.length < HAIR_SAMPLES;
    if (sampleHair && segmentHair && landmarks) {
      segmentHair((mask) => {
        const at = (name: keyof typeof LANDMARKS) => ({
          x: landmarks[LANDMARKS[name]].x * mask.width,
          y: landmarks[LANDMARKS[name]].y * mask.height,
        });
        const found = findHairline(mask, {
          foreheadTop: at("foreheadTop"),
          templeLeft: at("foreheadLeft"),
          templeRight: at("foreheadRight"),
          glabella: at("glabella"),
          chin: at("chin"),
        });
        this.hairlines.push(found.visible ? found.hairline : null);
      });
    }
    if (!check.ok) this.hairlines = [];

    if (!this.measurements) {
      this.measurements = this.window.push(check.ok, measured);
      this.measuredAt = now;
    }
    // The bar shows whichever is further behind: frames gathered or the minimum time.
    const timeShare =
      this.steadySince === null ? 0 : this.minScanMs > 0 ? Math.min(1, (now - this.steadySince) / this.minScanMs) : 1;
    const progress = this.measurements ? timeShare : Math.min(this.window.progress, timeShare);
    const state = { check, landmarks, progress };

    const complete =
      this.measurements && timeShare >= 1 && hairDone(this.hairStatus(), this.hairlines.length, now - this.measuredAt);
    if (!complete || this.done) return { state, capture: null };
    this.done = true;
    const visible = this.hairlines.filter((h): h is Hairline => h !== null);
    const hairlineHidden = this.hairlines.length > 0 && visible.length * 2 < this.hairlines.length;
    return {
      state,
      capture: {
        measurements: medianOf(this.measurements!),
        hairline: !hairlineHidden && visible.length ? medianOf(visible) : null,
        hairlineHidden,
        landmarks: this.lastGood,
      },
    };
  }

  /** Whether the capture has been reported. */
  get finished() {
    return this.done;
  }
}
