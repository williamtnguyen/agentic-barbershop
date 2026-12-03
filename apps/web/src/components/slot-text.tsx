import { useLayoutEffect, useRef, useState } from "react";

const SPIN_MS = 900;
/** Fast start, long soft landing, no overshoot. */
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const canAnimate = () => typeof Element !== "undefined" && typeof Element.prototype.animate === "function";

/**
 * Text that changes like a slot reel: the old line rolls up and away past a couple of
 * dimmed stand-ins (`fillers`) and the new one eases into place. The box is one line slot
 * tall (--slot-line, which the caller sets: say 2.2em for two lines), so nothing around it
 * moves. Screen readers get only the current text; reduced motion swaps it without the roll.
 *
 * Smoothness: the reel is one element, always on its own compositor layer, moved by the
 * Web Animations API in whole pixels. No blur (it shimmers on iPhones), and the reel is
 * reset in the same frame the roll ends, so the swap never flashes.
 */
export function SlotText({
  text,
  fillers = () => [],
  className,
}: {
  text: string;
  /** Lines to roll past mid-spin; called on each change. */
  fillers?: () => string[];
  className?: string;
}) {
  const [reel, setReel] = useState<string[]>([text]);
  const [shown, setShown] = useState(text);
  const box = useRef<HTMLSpanElement>(null);
  const strip = useRef<HTMLSpanElement>(null);
  const roll = useRef<Animation | null>(null);

  // A new text: line up old, fillers and new on the reel (React's "adjust state while
  // rendering" pattern, so the reel and the text never disagree for a frame).
  if (text !== shown) {
    const from = shown;
    setShown(text);
    const canRoll = canAnimate() && !reducedMotion();
    setReel(canRoll ? [from, ...fillers().slice(0, 2), text] : [text]);
  }

  useLayoutEffect(() => {
    const el = strip.current;
    const line = box.current?.getBoundingClientRect().height ?? 0;
    roll.current?.cancel();
    roll.current = null;
    if (!el || reel.length < 2 || !line || !canAnimate()) return;
    const distance = -Math.round((reel.length - 1) * line);
    const animation = el.animate(
      [{ transform: "translate3d(0, 0, 0)" }, { transform: `translate3d(0, ${distance}px, 0)` }],
      {
        duration: SPIN_MS,
        easing: EASE,
        fill: "forwards",
      },
    );
    roll.current = animation;
    // Land: one line again. The layout effect for that render cancels the held animation
    // before the next paint, so the reel resets with no visible frame in between.
    animation.onfinish = () => setReel((current) => (current.length > 1 ? [current[current.length - 1]] : current));
    return () => animation.cancel();
  }, [reel]);

  return (
    <span ref={box} className={`relative block h-(--slot-line) overflow-hidden ${className ?? ""}`}>
      <span className="sr-only">{text}</span>
      <span ref={strip} aria-hidden className="block will-change-transform">
        {reel.map((line, i) => (
          <span
            key={`${i}-${line}`}
            // The lines rolling past are dimmed, standing in for motion blur.
            className={`block h-(--slot-line) ${i > 0 && i < reel.length - 1 ? "opacity-35" : ""}`}
          >
            {line}
          </span>
        ))}
      </span>
    </span>
  );
}
