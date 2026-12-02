import { useEffect, useRef, useState } from "react";

const SPIN_MS = 950;

/**
 * Text that changes like a slot reel: the old line spins up and away through a couple of
 * blurred stand-ins (`fillers`) and the new one lands with a slight overshoot. The box is
 * one line slot tall (--slot-line, which the caller sets: say 2.2em for two lines), so
 * nothing around it moves. Screen readers get
 * only the current text; reduced motion swaps it without the spin.
 */
export function SlotText({
  text,
  fillers = () => [],
  className,
}: {
  text: string;
  /** Lines to blur past mid-spin; called on each change. */
  fillers?: () => string[];
  className?: string;
}) {
  const [reel, setReel] = useState<string[]>([text]);
  const [spin, setSpin] = useState(0);
  const shown = useRef(text);

  useEffect(() => {
    if (text === shown.current) return;
    setReel([shown.current, ...fillers().slice(0, 2), text]);
    setSpin((n) => n + 1);
    shown.current = text;
    const done = setTimeout(() => setReel([text]), SPIN_MS);
    return () => clearTimeout(done);
    // fillers is a source of random lines; a new function each render shouldn't respin.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const spinning = reel.length > 1;
  return (
    <span className={`relative block h-(--slot-line) overflow-hidden ${className ?? ""}`}>
      <span className="sr-only">{text}</span>
      <span
        key={spin}
        aria-hidden
        className={spinning ? "slot-spin block" : "block"}
        // Moves in whole lines (a % here would be of the whole reel, not one line).
        style={spinning ? { ["--slot-to" as string]: `calc(${-(reel.length - 1)} * var(--slot-line))` } : undefined}
      >
        {reel.map((line, i) => (
          <span key={i} className="block h-(--slot-line)">
            {line}
          </span>
        ))}
      </span>
    </span>
  );
}
