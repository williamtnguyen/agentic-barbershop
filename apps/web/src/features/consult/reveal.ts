/**
 * The consult's results arrive in sequence, the way the explainer video shows them: lines
 * draw on, numbers count up, bars fill. Once per result (`key`): going back to a step, or
 * switching tabs and back, shows it as it ended. A tap finishes it at once, and clients who
 * turn motion down see the end straight away.
 */

import { useCallback, useEffect, useState } from "react";

// The reveals already played, by result and part ("scan", "shapes", "styles").
const played = new WeakMap<object, Set<string>>();

export function prefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Whether to play `part`'s reveal for `key` (a result object), and a way to skip to its end. */
export function useReveal(key: object | null | undefined, part: string) {
  const [animate, setAnimate] = useState(() => Boolean(key) && !played.get(key!)?.has(part) && !prefersReducedMotion());
  useEffect(() => {
    if (!key) return;
    const parts = played.get(key) ?? new Set<string>();
    parts.add(part);
    played.set(key, parts);
  }, [key, part]);
  const skip = useCallback(() => setAnimate(false), []);
  return { animate, skip };
}

/** For tests: play these results' reveals again. */
export function forgetReveals(...keys: object[]) {
  for (const key of keys) played.delete(key);
}

/** Ease out: fast, then settling. */
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/**
 * `target`, counted up from 0 over `duration` after `delay` when `animate`; otherwise
 * `target` straight away (and at once when animate turns off mid-count).
 */
export function useCountUp(target: number, animate: boolean, { delay = 0, duration = 700 } = {}) {
  const [value, setValue] = useState(animate ? 0 : target);
  useEffect(() => {
    if (!animate) {
      setValue(target);
      return;
    }
    let frame = 0;
    const start = performance.now() + delay;
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / duration));
      setValue(target * easeOut(t));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, animate, delay, duration]);
  return value;
}

/** The CSS delay for an element `ms` into a reveal (see the reveal utilities in index.css). */
export const at = (ms: number) => ({ "--delay": `${ms}ms` }) as React.CSSProperties;
