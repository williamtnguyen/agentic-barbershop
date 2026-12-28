/**
 * How long each part of loading face tracking took, and where it ran. Shown under the
 * camera in development, and sent once per page to the API (`reportLoadTimes`), which
 * logs it: so slow starts on clients' phones can be measured instead of guessed at. Only
 * these timings go: no measurements, no device details beyond what's noted here.
 */

import { config } from "@/config";

const times: [string, number][] = [];
/** Where tracking ran ("worker" or "page") and on which chip each model runs ("GPU", "CPU", "failed"). */
const notes: Partial<Record<"tracking" | "face" | "hair", string>> = {};
let reported = false;

export function record(label: string, ms: number) {
  times.push([label, ms]);
  if (import.meta.env.DEV) console.info(`[face tracking] ${label}: ${Math.round(ms)} ms`);
}

export function note(key: keyof typeof notes, value: string) {
  notes[key] = value;
}

/** Time `work` under `label` once it finishes. */
export async function timed<T>(label: string, work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const value = await work();
  record(label, performance.now() - start);
  return value;
}

export function loadTimes(): string {
  const where = [notes.tracking, notes.face && `face ${notes.face}`, notes.hair && `hair ${notes.hair}`];
  return [...times.map(([label, ms]) => `${label} ${(ms / 1000).toFixed(1)}s`), ...where.filter(Boolean)].join(" · ");
}

/**
 * Send the timings once per page, with how long the client waited after the camera
 * started (`waitedMs`). A beacon: it doesn't hold anything up, and goes even as the page closes.
 */
export function reportLoadTimes(waitedMs?: number) {
  if (reported || !times.length || typeof navigator.sendBeacon !== "function") return;
  reported = true;
  const body = {
    steps: times.map(([label, ms]) => ({ label, ms: Math.round(ms) })),
    ...notes,
    ...(waitedMs !== undefined ? { waited_ms: Math.round(waitedMs) } : {}),
  };
  try {
    navigator.sendBeacon(
      `${config.apiBaseUrl}/consult/setup-times`,
      // Plain text needs no CORS preflight (the API reads it as JSON all the same).
      new Blob([JSON.stringify(body)], { type: "text/plain" }),
    );
  } catch {
    // Only for measuring: never in the client's way.
  }
}

/** For tests. */
export function resetLoadTimes() {
  times.length = 0;
  for (const key of Object.keys(notes) as (keyof typeof notes)[]) delete notes[key];
  reported = false;
}
