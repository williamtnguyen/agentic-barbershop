import { LANDMARKS, type Point } from "./geometry";

/**
 * A synthetic face for tests: key points of a frontal face in face units (cheekbone width
 * 1, y down, z toward the camera negative), placed in a frame with a given size, position
 * and head angles, then projected the way MediaPipe reports points (x and y as fractions
 * of the frame, z on the x scale).
 */
const FACE: Partial<Record<keyof typeof LANDMARKS, [number, number, number]>> = {
  foreheadTop: [0, -0.75, -0.05],
  glabella: [0, -0.45, -0.12],
  noseTip: [0, -0.02, -0.3],
  subnasale: [0, 0.05, -0.18],
  lowerLip: [0, 0.3, -0.12],
  chin: [0, 0.55, -0.05],
  cheekLeft: [-0.5, -0.15, 0.15],
  cheekRight: [0.5, -0.15, 0.15],
  foreheadLeft: [-0.38, -0.6, 0.05],
  foreheadRight: [0.38, -0.6, 0.05],
  templeLeft: [-0.47, -0.3, 0.12],
  templeRight: [0.47, -0.3, 0.12],
  jawLeft: [-0.4, 0.3, 0.1],
  jawRight: [0.4, 0.3, 0.1],
  chinLeft: [-0.15, 0.5, -0.02],
  chinRight: [0.15, 0.5, -0.02],
  ramusLeft: [-0.48, 0.05, 0.12],
  ramusRight: [0.48, 0.05, 0.12],
  eyeOuterLeft: [-0.33, -0.33, 0],
  eyeOuterRight: [0.33, -0.33, 0],
};

export interface Placement {
  frame?: { width: number; height: number };
  /** Cheekbone width as a share of frame width. */
  size?: number;
  /** Nose position as a share of the frame. */
  center?: { x: number; y: number };
  /** Degrees. Positive yaw: turned to the client's right. Positive pitch: chin up. */
  yaw?: number;
  pitch?: number;
  roll?: number;
  /** Stretch the face: [width, length] multipliers. */
  shape?: [number, number];
}

export function syntheticFace({
  frame = { width: 1280, height: 720 },
  size = 0.45,
  center = { x: 0.5, y: 0.5 },
  yaw = 0,
  pitch = 0,
  roll = 0,
  shape = [1, 1],
}: Placement = {}): Point[] {
  const rad = (d: number) => (d * Math.PI) / 180;
  const scale = size * frame.width;
  const points: Point[] = Array.from({ length: 478 }, () => ({ x: center.x, y: center.y, z: 0 }));
  const nose = FACE.noseTip!;
  for (const [name, [X0, Y0, Z0]] of Object.entries(FACE) as [keyof typeof LANDMARKS, [number, number, number]][]) {
    let X = (X0 - nose[0]) * shape[0];
    let Y = (Y0 - nose[1]) * shape[1];
    let Z = Z0 - nose[2];
    // Nod (pitch), then turn (yaw), then tilt (roll).
    [Y, Z] = [Y * Math.cos(rad(pitch)) + Z * Math.sin(rad(pitch)), Z * Math.cos(rad(pitch)) - Y * Math.sin(rad(pitch))];
    [X, Z] = [X * Math.cos(rad(yaw)) + Z * Math.sin(rad(yaw)), Z * Math.cos(rad(yaw)) - X * Math.sin(rad(yaw))];
    [X, Y] = [X * Math.cos(rad(roll)) - Y * Math.sin(rad(roll)), X * Math.sin(rad(roll)) + Y * Math.cos(rad(roll))];
    points[LANDMARKS[name]] = {
      x: center.x + (X * scale) / frame.width,
      y: center.y + (Y * scale) / frame.height,
      z: (Z * scale) / frame.width,
    };
  }
  return points;
}
