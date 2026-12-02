/**
 * The hair model loads after the face model, so tracking can start sooner. A capture is
 * complete once the face is measured and the hairline has been sampled, or once the
 * hair model failed or kept the client waiting too long (then the hairline is skipped).
 */

export type HairStatus = "loading" | "ready" | "failed";

export const HAIR_SAMPLES = 4;
export const HAIR_WAIT_MS = 4000;

export function hairDone(status: HairStatus, samples: number, waitedMs: number): boolean {
  if (status === "failed" || waitedMs >= HAIR_WAIT_MS) return true;
  return status === "ready" && samples >= HAIR_SAMPLES;
}
