/**
 * Whether a frame is good enough to measure, and what to tell the client if not.
 *
 * Checks run in order and the first failure is the one shown, so the client fixes one
 * thing at a time. The video is shown mirrored, so left and right in the nudges are from
 * the client's point of view.
 */

import type { Landmarks } from "./geometry";
import { LANDMARKS } from "./geometry";

export interface Pose {
  /** Degrees; positive is turned to the client's right. */
  yaw: number;
  /** Degrees; positive is chin up. */
  pitch: number;
  /** Degrees; positive is tilted toward the client's right shoulder. */
  roll: number;
}

export interface FrameCheck {
  ok: boolean;
  /** Short instruction for the client; when ok, the hold-still message. */
  nudge: string;
}

export const LIMITS = {
  minFaceWidth: 0.3, // cheek width as a share of frame width
  maxFaceWidth: 0.6,
  maxOffCenter: 0.12, // face center from frame center, share of frame size
  maxYaw: 8,
  maxPitch: 15, // looser: a level face's forehead and chin aren't at quite the same depth
  maxRoll: 6,
  maxJawOpen: 0.25, // MediaPipe "jawOpen" blendshape, 0 to 1
};

export const HOLD_STILL = "Hold still";


const deg = (rad: number) => (rad * 180) / Math.PI;

/**
 * Head angles from the face points. MediaPipe's z is depth on roughly the same scale as x
 * (smaller is closer), so comparing the depth of the two cheeks gives the turn, forehead
 * against chin the nod, and the line through the outer eye corners the tilt.
 *
 * In the raw camera frame the client's right cheek (point 234) is on the image's left.
 */
export function poseFromLandmarks(landmarks: Landmarks, frame: { width: number; height: number }): Pose {
  const { width, height } = frame;
  const at = (i: number) => ({ x: landmarks[i].x * width, y: landmarks[i].y * height, z: (landmarks[i].z ?? 0) * width });
  const rightCheek = at(LANDMARKS.cheekLeft);
  const leftCheek = at(LANDMARKS.cheekRight);
  const forehead = at(LANDMARKS.foreheadTop);
  const chin = at(LANDMARKS.chin);
  const rightEye = at(LANDMARKS.eyeOuterLeft);
  const leftEye = at(LANDMARKS.eyeOuterRight);
  return {
    // Turning right brings the left cheek closer (smaller z).
    yaw: -deg(Math.atan2(leftCheek.z - rightCheek.z, leftCheek.x - rightCheek.x)),
    // Chin up brings the chin closer and pushes the forehead back.
    pitch: deg(Math.atan2(forehead.z - chin.z, chin.y - forehead.y)),
    // Tilting toward the right shoulder drops the right eye.
    roll: deg(Math.atan2(rightEye.y - leftEye.y, leftEye.x - rightEye.x)),
  };
}

export function checkFrame(
  landmarks: Landmarks | null,
  jawOpen: number,
  frame: { width: number; height: number },
): FrameCheck {
  if (!landmarks) return { ok: false, nudge: "Center your face in the frame" };

  const px = (i: number) => ({ x: landmarks[i].x * frame.width, y: landmarks[i].y * frame.height });
  const left = px(LANDMARKS.cheekLeft);
  const right = px(LANDMARKS.cheekRight);
  const faceWidth = Math.abs(right.x - left.x) / frame.width;
  if (faceWidth < LIMITS.minFaceWidth) return { ok: false, nudge: "Move a little closer" };
  if (faceWidth > LIMITS.maxFaceWidth) return { ok: false, nudge: "Move back a little" };

  const nose = landmarks[LANDMARKS.noseTip];
  // Shown mirrored: a face left of center in the raw frame appears on the client's right.
  if (nose.x - 0.5 > LIMITS.maxOffCenter) return { ok: false, nudge: "Move a little to your right" };
  if (0.5 - nose.x > LIMITS.maxOffCenter) return { ok: false, nudge: "Move a little to your left" };
  if (Math.abs(nose.y - 0.5) > LIMITS.maxOffCenter * 1.5) {
    // Raising the camera moves the face down in the frame.
    return { ok: false, nudge: nose.y < 0.5 ? "Raise the camera a little" : "Lower the camera a little" };
  }

  const pose = poseFromLandmarks(landmarks, frame);
  if (pose.yaw > LIMITS.maxYaw) return { ok: false, nudge: "Turn your head slightly left" };
  if (pose.yaw < -LIMITS.maxYaw) return { ok: false, nudge: "Turn your head slightly right" };
  if (pose.pitch > LIMITS.maxPitch) return { ok: false, nudge: "Tilt your chin down a little" };
  if (pose.pitch < -LIMITS.maxPitch) return { ok: false, nudge: "Tilt your chin up a little" };
  if (Math.abs(pose.roll) > LIMITS.maxRoll) return { ok: false, nudge: "Straighten your head" };
  if (jawOpen > LIMITS.maxJawOpen) return { ok: false, nudge: "Relax your mouth, lips together" };

  return { ok: true, nudge: HOLD_STILL };
}

/** Collects measurements from consecutive good frames; any bad frame starts over. */
export class SteadyWindow<T> {
  private frames: T[] = [];

  constructor(readonly size = 30) {}

  /** Returns the frames once `size` good ones in a row have been seen. */
  push(good: boolean, value: T | null): T[] | null {
    if (!good || value === null) {
      this.frames = [];
      return null;
    }
    this.frames.push(value);
    if (this.frames.length < this.size) return null;
    const done = this.frames;
    this.frames = [];
    return done;
  }

  get progress() {
    return this.frames.length / this.size;
  }

  reset() {
    this.frames = [];
  }
}
