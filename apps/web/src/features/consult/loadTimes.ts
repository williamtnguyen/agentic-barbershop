/**
 * How long each part of loading face tracking took. Shown under the camera in
 * development, so slow starts can be measured on a real phone instead of guessed at.
 */

const times: [string, number][] = [];

/** Time `work` under `label` once it finishes. */
export async function timed<T>(label: string, work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const value = await work();
  const ms = performance.now() - start;
  times.push([label, ms]);
  if (import.meta.env.DEV) console.info(`[face tracking] ${label}: ${Math.round(ms)} ms`);
  return value;
}

export function loadTimes(): string {
  return times.map(([label, ms]) => `${label} ${(ms / 1000).toFixed(1)}s`).join(" · ");
}

/** For tests. */
export function resetLoadTimes() {
  times.length = 0;
}
