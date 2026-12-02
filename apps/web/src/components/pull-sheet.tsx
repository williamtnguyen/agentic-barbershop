import { type PointerEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { hapticTick } from "@/lib/haptics";

/** Faster than this (px per ms) counts as a flick, whatever the distance. */
const FLICK = 0.5;
/** iOS's sheet curve. */
const CURVE = "480ms cubic-bezier(0.32, 0.72, 0, 1)";

/**
 * Where a drag should land: open or shut, nothing in between. A flick goes the way it was
 * thrown; otherwise the sheet opens once pulled a third of the way, and from open it
 * closes once pushed back a third.
 */
export function settles(wasOpen: boolean, offset: number, max: number, velocity: number): boolean {
  if (velocity > FLICK) return true;
  if (velocity < -FLICK) return false;
  return wasOpen ? offset > (max * 2) / 3 : offset > max / 3;
}

/** Past the ends, the sheet still moves, but reluctantly. */
function resist(offset: number, max: number) {
  if (offset < 0) return offset * 0.2;
  if (offset > max) return max + (offset - max) * 0.3;
  return offset;
}

interface Drag {
  startY: number;
  from: number;
  lastY: number;
  lastT: number;
  velocity: number;
  moved: boolean;
}

/**
 * The sheet over the ombre, with a grab bar. Pull it down to reveal `drawer` behind it;
 * let go and it springs back, or past a point it stays down. Tap the bar (or press Enter
 * on it) to toggle, Escape or a tap on the lowered sheet to close. Snapping open or shut
 * plays a haptic tick.
 *
 * Only the bar and `grip` (the headline) drag, so scrolling inside the sheet still works.
 */
export function PullSheet({
  drawer,
  grip,
  label,
  onOpenChange,
  children,
}: {
  drawer: ReactNode;
  grip?: ReactNode;
  /** What the drawer holds, for screen readers: "Shop info". */
  label: string;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [live, setLive] = useState<number | null>(null);
  const [max, setMax] = useState(240);
  const drag = useRef<Drag | null>(null);
  const swallowClick = useRef(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const drawerId = useId();

  // How far the sheet travels: enough to show the drawer, never more than 70% of the frame.
  useLayoutEffect(() => {
    const content = drawerRef.current?.offsetHeight ?? 0;
    const frame = frameRef.current?.clientHeight ?? 0;
    if (content) setMax(Math.min(Math.max(content + 12, 160), frame ? frame * 0.7 : 480));
  }, [drawer, open]);

  function snap(next: boolean) {
    setLive(null);
    if (next === open) return;
    setOpen(next);
    onOpenChange?.(next);
    hapticTick();
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && snap(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const handlers = {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      // A drag doesn't always end in a click, so forget the last one before each new touch.
      swallowClick.current = false;
      const now = performance.now();
      drag.current = {
        startY: e.clientY,
        from: open ? max : 0,
        lastY: e.clientY,
        lastT: now,
        velocity: 0,
        moved: false,
      };
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const d = drag.current;
      if (!d) return;
      const now = performance.now();
      if (now > d.lastT) d.velocity = 0.7 * ((e.clientY - d.lastY) / (now - d.lastT)) + 0.3 * d.velocity;
      d.lastY = e.clientY;
      d.lastT = now;
      if (!d.moved && Math.abs(e.clientY - d.startY) > 4) {
        d.moved = true;
        // Capture only once it's a drag: a captured tap's click goes to the capturing
        // element, not the bar button, so a plain tap would never toggle the sheet.
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      if (d.moved) setLive(resist(d.from + e.clientY - d.startY, max));
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      const d = drag.current;
      drag.current = null;
      if (!d?.moved) return; // a tap: the click handler decides
      swallowClick.current = true;
      // A pause before letting go isn't a flick.
      const velocity = performance.now() - d.lastT > 80 ? 0 : d.velocity;
      snap(settles(open, d.from + e.clientY - d.startY, max, velocity));
    },
    onPointerCancel() {
      drag.current = null;
      setLive(null);
    },
  };

  function onClick(toggle: boolean) {
    if (swallowClick.current) {
      swallowClick.current = false;
      return;
    }
    snap(toggle ? !open : false);
  }

  const offset = live ?? (open ? max : 0);
  // How far down the sheet is, 0 to 1 (--pull in index.css). Set on the nearest
  // [data-pull-scope] (the whole frame), so the masthead can respond too, not just the drawer.
  const pull = Math.min(1, Math.max(0, offset / max));
  const settling = live === null;
  useLayoutEffect(() => {
    const scope = frameRef.current?.closest<HTMLElement>("[data-pull-scope]") ?? frameRef.current;
    if (!scope) return;
    scope.style.setProperty("--pull", String(pull));
    scope.style.transition = settling ? `--pull ${CURVE}` : "none";
  }, [pull, settling]);

  return (
    <div ref={frameRef} className="relative -mt-4 flex min-h-0 flex-1 flex-col">
      <div ref={drawerRef} id={drawerId} className="absolute inset-x-0 top-4" aria-label={label} inert={!open}>
        {drawer}
      </div>
      <div
        className="relative z-10 flex min-h-0 flex-1 flex-col rounded-t-[20px] bg-background text-foreground shadow-[0_-12px_32px_-18px_rgb(0_0_0/0.45)]"
        style={{ transform: `translateY(${offset}px)`, transition: settling ? `transform ${CURVE}` : "none" }}
      >
        <div className="relative touch-none pt-2 select-none" {...handlers}>
          {/* The bar sits on the sheet's edge, over the headline's top padding, so it takes no room. */}
          <button
            type="button"
            aria-expanded={open}
            aria-controls={drawerId}
            aria-label={label}
            onClick={() => onClick(true)}
            className="absolute inset-x-0 top-0 z-30 flex h-6 cursor-grab justify-center rounded-t-[20px] pt-[7px] outline-none focus-visible:[&>span]:bg-foreground/50 active:cursor-grabbing"
          >
            <span className="h-[2px] w-10 rounded-full bg-foreground/12 transition-colors" />
          </button>
          {grip}
        </div>
        {children}
        {open && (
          <button
            type="button"
            aria-label={`Close ${label.toLowerCase()}`}
            className="absolute inset-0 z-20 touch-none cursor-grab"
            onClick={() => onClick(false)}
            {...handlers}
          />
        )}
      </div>
    </div>
  );
}
