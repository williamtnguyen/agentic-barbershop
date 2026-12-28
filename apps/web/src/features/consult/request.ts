import type { FaceProfileRequest, FaceShape, Hair, HairRead } from "@/lib/api";

import type { Capture } from "./analyzer";

/** The measurements as the server takes them. Kept apart from the consult panel so other
 * tabs can use a scan without loading the camera code. */
export function toRequest(capture: Capture): FaceProfileRequest {
  const m = capture.measurements;
  return {
    length_to_cheek_width: m.lengthToCheekWidth,
    forehead_to_cheek_width: m.foreheadToCheekWidth,
    jaw_to_cheek_width: m.jawToCheekWidth,
    chin_to_jaw_width: m.chinToJawWidth,
    temple_to_cheek_width: m.templeToCheekWidth,
    jaw_angle_deg: m.jawAngleDeg,
    chin_length_to_face_length: m.chinLengthToFaceLength,
    lower_to_middle_third: m.lowerToMiddleThird,
    hairline: capture.hairline
      ? {
          upper_third_of_face: capture.hairline.upperThirdOfFace,
          temple_recession: capture.hairline.templeRecession,
        }
      : null,
    hairline_hidden: capture.hairlineHidden,
  };
}

/** A finished scan, as other tabs use it: the face, what the photo showed of the hair, and
 * the closest face shape. Kept in memory while the tab is open, never stored. */
export interface Scan {
  face: FaceProfileRequest;
  hair: Hair;
  shape: FaceShape | null;
}

const SHAPES = new Set(["oval", "round", "square", "oblong", "heart", "diamond", "triangle"]);

export function scanOf(
  capture: Capture,
  shapes: { shape: string }[],
  hairRead: HairRead | null,
  answers: Hair | null = null,
): Scan {
  const hair: Hair = {};
  if (hairRead?.texture) hair.texture = hairRead.texture;
  if (hairRead?.density) hair.density = hairRead.density;
  if (hairRead?.thinning) hair.thinning = true;
  if (hairRead?.top_length_inches != null) hair.current_top_inches = hairRead.top_length_inches;
  // What the client said on the styles step wins: they know their hair better than a photo.
  if (answers) {
    delete hair.texture;
    delete hair.density;
    delete hair.thinning;
    Object.assign(hair, answers);
  }
  const closest = shapes[0]?.shape;
  return {
    face: toRequest(capture),
    hair,
    shape: closest && SHAPES.has(closest) ? (closest as FaceShape) : null,
  };
}
