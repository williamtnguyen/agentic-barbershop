import { ChevronLeft, ChevronRight, Images, Play } from "lucide-react";
import { type PointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Loading } from "@/components/loading";
import { Button } from "@/components/ui/button";
import { messageOf, Notice } from "@/features/booking/shared";
import { type Media, MediaViewer } from "@/features/consult/MediaViewer";
import type { Scan } from "@/features/consult/request";
import type { StylePick } from "@/features/consult/StylePicks";
import { type GalleryStyle, getFit, getGallery, type PersonalFit } from "@/lib/api";
import { hapticTick } from "@/lib/haptics";
import { sketchFor } from "@/lib/styleArt";
import { cn } from "@/lib/utils";

import { StyleFacts } from "./StyleFacts";

/** "1 cut", "12 cuts". */
const cuts = (n: number) => `${n} ${n === 1 ? "cut" : "cuts"}`;

function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");
}

/** A style's cover: its sketch, else its first photo (a video's still), else its initials. */
function Cover({ style, className }: { style: GalleryStyle; className?: string }) {
  const sketch = sketchFor(style.cut_id, style.cut);
  const first = style.media.find((m) => m.kind === "photo" || m.poster);
  const src = sketch?.url ?? (first?.kind === "video" ? first.poster : first?.url);
  return src ? (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      className={cn("object-cover", sketch ? "sketch-paper" : "bg-muted", className)}
    />
  ) : (
    <span
      aria-hidden
      className={cn(
        "flex items-start bg-[color-mix(in_oklab,var(--chart)_16%,var(--card))] p-3 text-4xl font-light tracking-tight text-[var(--chart)]",
        className,
      )}
    >
      {initials(style.cut)}
    </span>
  );
}

/**
 * The Gallery tab: every style with something to show (a sketch or the shop's photos) as a big
 * card in a carousel. The card in front plays through its pictures by itself (the sketch, then
 * the photos and videos), with story-style bars for which is showing; a row of names below
 * jumps to a style. "See all cuts" (or a tap on the card) opens the style's page; "Book" books
 * it.
 */
export function StyleGallery({
  onBook,
  onScan,
  scan = null,
  focus = null,
  onFocus,
}: {
  onBook: (pick: StylePick) => void;
  /** Opens the consult to scan, from the style in front. */
  onScan?: (style: GalleryStyle) => void;
  /** The client's scan, once they've done one: the styles are rated for them. */
  scan?: Scan | null;
  /** The style to show in front: the last one seen, or one opened from the consult. */
  focus?: string | null;
  /** Called with the style in front whenever it changes. */
  onFocus?: (cutId: string) => void;
}) {
  const [styles, setStyles] = useState<GalleryStyle[] | null>(null);
  // How well each style suits this client, once they've scanned: by style id.
  const [mine, setMine] = useState<Map<string, PersonalFit> | null>(null);
  useEffect(() => {
    setMine(null);
    if (!scan) return;
    let current = true;
    getFit(scan.face, scan.hair)
      .then((fits) => current && setMine(new Map(fits.map((f) => [f.cut_id, f]))))
      .catch(() => {}); // the general ratings still help
    return () => {
      current = false;
    };
  }, [scan]);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // The style in front once the client turns the ring (kept while its photos are open, so
  // going back finds it again); until then, the focused one.
  const [front, setFront] = useState<number | null>(null);

  const load = useCallback(() => {
    setError(null);
    getGallery()
      .then(setStyles)
      .catch((err: unknown) => setError(messageOf(err)));
  }, []);
  useEffect(load, [load]);

  // A style with nothing to show (no sketch, no photos) isn't listed.
  const shown = useMemo(() => (styles ?? []).filter((s) => framesOf(s).length > 0), [styles]);
  const strip = useStrip(!open && shown.length > 0);
  // Opening a style's photos, or going back, starts at the top of the page.
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    page.current?.closest("[role=tabpanel]")?.scrollTo?.({ top: 0 });
  }, [open]);
  const reportFocus = useRef(onFocus);
  reportFocus.current = onFocus;
  const book = (s: GalleryStyle) =>
    onBook({ style: s.cut, note: `Style: ${s.cut}\nAsk for: ${s.ask_for}`.slice(0, 500) });

  let body: React.ReactNode;
  if (styles === null) {
    body = error ? (
      <Notice
        action={
          <Button variant="outline" size="sm" onClick={load}>
            Try again
          </Button>
        }
      >
        {error}
      </Notice>
    ) : (
      <Loading>Getting the styles…</Loading>
    );
  } else if (shown.length === 0) {
    body = (
      <p className="rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
        No styles to show yet.
      </p>
    );
  } else {
    const at = Math.min(
      front ??
        Math.max(
          0,
          shown.findIndex((s) => s.cut_id === focus),
        ),
      shown.length - 1,
    );
    const style = shown[at];
    const opened = shown.find((s) => s.cut_id === open);
    body = opened ? (
      <StylePage style={opened} onBack={() => setOpen(null)} onBook={() => book(opened)} />
    ) : (
      <>
        <h2 className="sr-only">Gallery</h2>
        {/* A place for the page's scroll to snap to: the top, with the ring full size (useStrip). */}
        <div aria-hidden className="h-0 snap-start" />
        {/* The ring shrinks as the page scrolls, to a strip pinned at the top (useStrip). */}
        <div
          ref={strip.ref}
          style={{ height: strip.box }}
          className="group sticky top-0 z-10 -mx-4 origin-top px-4 will-change-transform before:pointer-events-none before:absolute before:inset-y-0 before:-right-[100vw] before:-left-[100vw] before:-z-10 before:bg-background"
        >
          <Carousel
            styles={shown}
            start={at}
            budget={strip.full}
            onOpen={(s) => setOpen(s.cut_id)}
            onFront={(i) => {
              setFront(i);
              reportFocus.current?.(shown[i].cut_id);
            }}
          />
          {/* A grip under the ring, like a sheet's: a hint that it shrinks to show more, and
              a way to do it (or grow it back) without scrolling. Kept full size in the strip. */}
          {strip.shrinks && (
            <button
              type="button"
              onClick={strip.toggle}
              aria-label={strip.shrunk ? "Show the styles bigger" : "Shrink the styles to see more"}
              style={{ transform: "scale(var(--spread, 1))" }}
              className="absolute inset-x-0 bottom-0 mx-auto flex h-5 w-16 origin-bottom items-center justify-center pointer-coarse:h-6 [-webkit-tap-highlight-color:transparent] before:absolute before:-inset-x-2 before:-inset-y-3"
            >
              <span aria-hidden className="h-1 w-9 rounded-full bg-foreground/20" />
            </button>
          )}
        </div>
        {/* The facts follow the ring up the page, the other place it snaps to; the buttons
            come first, in view. Tall enough for the ring to shrink all the way. */}
        <div className="snap-start" style={{ minHeight: strip.below }}>
          <div ref={strip.factsRef} className="pt-2 pb-6">
            <StyleFacts
              key={style.cut_id}
              style={style}
              onScan={onScan ? () => onScan(style) : undefined}
              mine={scan ? { fit: mine?.get(style.cut_id) ?? null, scan } : null}
              actions={
                <Actions>
                  {style.media.length > 0 && (
                    <Button
                      variant="outline"
                      onClick={() => setOpen(style.cut_id)}
                      className="tap h-9 flex-1 rounded-full"
                    >
                      <Images aria-hidden />
                      Photos ({style.media.length})
                    </Button>
                  )}
                  <Button onClick={() => book(style)} className="tap h-9 flex-[1.3] rounded-full">
                    Book this style
                  </Button>
                </Actions>
              }
            />
          </div>
        </div>
      </>
    );
  }
  return <div ref={page}>{body}</div>;
}

/** A style's buttons, near the top of what scrolls so they're in view without scrolling:
 * slim to look at, with the full 44px to tap on a phone (`tap`). */
function Actions({ children }: { children: React.ReactNode }) {
  return <div className="flex gap-2">{children}</div>;
}

/** Whether to keep things still: the person asked for less motion, or to save data. */
function holdStill() {
  const reduce =
    typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
  return reduce || saveData;
}

/** How long a picture shows in the card in front before the next; a video plays to its end. */
export const CARD_MS = 3500;
/** The longest a video holds the card, if it never says it has ended. */
const VIDEO_MOST_MS = 15000;

/** The shortest way round a ring of `n` from offset 0 to `x`: between -n/2 and n/2. */
function around(x: number, n: number) {
  const d = ((x % n) + n) % n;
  return d > n / 2 ? d - n : d;
}

/**
 * The most styles on the ring at once: every style up to a dozen. Past that, the rest wait
 * out of sight at the back and come round in turn, so it never crowds.
 */
export const RING_PLACES = 12;

/**
 * Where a card sits on the loop, `d` styles round from the front (fractional while it
 * turns): a wide, flat ring, wider than the screen, so the styles slide in from one side
 * and off the other. The one in front stands out: the next ones out are at once smaller,
 * in shade and turned away, more so further round; the far side is out of sight. Sizes are
 * in card widths and heights, so it fits any screen.
 */
export function ringSpot(d: number, n: number) {
  // Places round the loop: one per style up to a dozen, and never fewer than ten, so a
  // few styles still stand close, side by side.
  const places = Math.min(Math.max(n, 10), RING_PLACES);
  const step = 360 / places;
  const angle = (d * step * Math.PI) / 180;
  const back = (1 - Math.cos(angle)) / 2; // 0 in front, 1 right at the back
  const near = Math.min(1, Math.abs(d)); // 0 in front, 1 from the next one out
  return {
    x: Math.sin(angle) * 150, // % of a card's width: past the screen's edges by the third one out
    y: back * 8, // % of a card's height: settling a little lower going round
    scale: 1 - 0.3 * near - 0.2 * back,
    turn: Math.sin(angle) * 35, // degrees
    back,
    shade: near * (0.35 + 0.35 * back),
    shown: Math.abs(d * step) <= 110, // three each side; the far side stays out of sight
  };
}

/** The smallest the ring shrinks to, as a share of its full height, however tall the facts. */
export const SMALLEST = 0.45;
/** Room under the ring for its grip, in px. */
const GRIP = 18;

/**
 * How far the ring shrinks to fit the facts under it: just enough for them to show in full
 * in a screen `view` px tall, and no further than SMALLEST. `box` is the ring's full height
 * (with its grip), `facts` how tall the facts are. Returns the shrunk ring's height and its
 * scale; a scale of 1 when they fit already.
 */
export function stripFor(view: number, box: number, facts: number) {
  const height = Math.min(box, Math.max(box * SMALLEST, view - facts));
  return { height, scale: height / box };
}

/** How far a page scrolled `scrolled` px has shrunk the ring, 0 to 1, when shrinking takes `travel` px. */
export function shrunkBy(scrolled: number, travel: number) {
  return travel > 0 ? Math.min(1, Math.max(0, scrolled / travel)) : 0;
}

/**
 * The ring shrinks as the page scrolls, as fast as the facts rise, so they stay right under
 * it, down to a strip pinned at the top: just small enough for the facts to show in full.
 * It snaps: let go and it goes all the way, shrunk or full, never in between (the page's
 * scroll snaps to the two). Facts too long for the screen scroll on under the strip. The
 * shrink is a scale written straight on the page each frame, with no re-render.
 */
function useStrip(on: boolean) {
  const [screen, setScreen] = useState(() => window.innerHeight);
  useEffect(() => {
    const resized = () => setScreen(window.innerHeight);
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, []);
  // A little under half the screen, so the style's name and buttons show under it at first.
  const full = Math.round(screen * 0.42);
  const box = full + GRIP;
  const [view, setView] = useState(screen);
  const [facts, setFacts] = useState(0);
  const [shrunk, setShrunk] = useState(false);
  const el = useRef<HTMLDivElement | null>(null);
  const scroller = () => el.current?.closest<HTMLElement>("[role=tabpanel]") ?? null;
  const ref = useCallback((node: HTMLDivElement | null) => {
    el.current = node;
  }, []);
  // How tall the facts are, as the style in front changes.
  const watch = useRef<ResizeObserver | null>(null);
  const factsRef = useCallback((node: HTMLDivElement | null) => {
    watch.current?.disconnect();
    if (!node || typeof ResizeObserver === "undefined") return;
    watch.current = new ResizeObserver(() => setFacts(node.offsetHeight));
    watch.current.observe(node);
  }, []);

  const { height, scale: smallest } = stripFor(view, box, facts);
  const travel = box - height; // px of scrolling that shrinks it all the way

  useEffect(() => {
    const node = el.current;
    if (!on || !node) return;
    // The tab's panel scrolls; the page itself, where there's no panel (tests, a page of its own).
    const panel = scroller();
    // The ring pins (and starts shrinking) once the page has scrolled up to it: whatever
    // sits above it in the panel, measured where it would be unpinned (the mark before it).
    const mark = node.previousElementSibling;
    const offset =
      panel && mark ? mark.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop : 0;
    const top = () => (panel ? panel.scrollTop : window.scrollY) - offset;
    if (panel) {
      // Two places to stop: the top, and shrunk (the facts' start, under the strip).
      panel.style.scrollSnapType = travel > 0 ? "y mandatory" : "";
      panel.style.scrollPaddingTop = `${height}px`;
    }
    let frame = 0;
    const apply = () => {
      frame = 0;
      const k = shrunkBy(top(), travel);
      const scale = 1 - (1 - smallest) * k;
      node.style.transform = `scale(${scale})`;
      // Undo the shrink across, so the loop still runs off both sides of the screen, with
      // its styles about as far apart as before.
      node.style.setProperty("--spread", String(1 / scale));
      node.style.setProperty("--spread-x", String(1 / Math.sqrt(scale)));
      const arrows = Math.min(1, Math.max(0, (scale - 0.62) / 0.13));
      node.style.setProperty("--arrows", String(arrows));
      node.toggleAttribute("data-strip", arrows < 0.5);
      setShrunk(k > 0.5);
    };
    const onScroll = () => {
      frame ||= requestAnimationFrame(apply);
    };
    setView(panel?.clientHeight ?? window.innerHeight);
    apply();
    (panel ?? window).addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      (panel ?? window).removeEventListener("scroll", onScroll);
      if (panel) panel.style.scrollSnapType = panel.style.scrollPaddingTop = "";
    };
  }, [on, travel, height, smallest]);

  // Shrink it all the way, or grow it back.
  const toggle = useCallback(() => {
    const panel = scroller();
    const mark = el.current?.previousElementSibling;
    const offset =
      panel && mark ? mark.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop : 0;
    const to = shrunk ? 0 : offset + travel;
    const motion = lessMotion() ? "auto" : "smooth";
    if (panel) panel.scrollTo?.({ top: to, behavior: motion });
    else window.scrollTo?.({ top: to, behavior: motion });
  }, [shrunk, travel]);
  return {
    ref,
    factsRef,
    box,
    full,
    // Tall enough under the ring for it to shrink all the way, however short the facts.
    below: Math.max(0, view - height),
    shrinks: travel > 4,
    shrunk,
    toggle,
  };
}

/** A card's shape: a little taller than a photo. */
const CARD_ASPECT = 3 / 4;
/** Room over the front card, in card heights; under it, for the arrows, in px. */
const ROOM_ABOVE = 0.04;
const ROOM_BELOW = 46; // px: the arrows, over the reflection
/** The spring the ring turns on: quick, and damped just enough to land without a wobble. */
const SPRING = { stiffness: 120, damping: 20 };
/** The most styles one swipe turns the ring: a hard flick runs through a few, not all of them. */
const MOST_PER_SWIPE = 4;
/**
 * How strongly each style holds the front while dragging (0 none, under 1): the ring moves
 * slower than the finger near a style and faster between two, so leaving one feels like
 * slipping out of a notch.
 */
const NOTCH = 0.45;
/** Styles a second: a flick at least this fast moves on even from a short drag. */
const FLICK = 1.8;
/** A finger still this long (ms) before letting go isn't flicking. */
const STILL_MS = 90;

/** Where a drag to `raw` (in styles) turns the ring: each style holds it a little (NOTCH). */
export function notched(raw: number) {
  return raw - (NOTCH * Math.sin(2 * Math.PI * raw)) / (2 * Math.PI);
}

/**
 * How many styles a swipe moves the ring, from how far it was dragged (`off`, in styles
 * from the one in front) and how fast it was going when let go (`v`, styles a second).
 * Moving on takes a drag past halfway or a real flick; anything less springs back. A hard
 * flick carries on through a few, up to MOST_PER_SWIPE.
 */
export function swipeBy(off: number, v: number) {
  const flick = Math.abs(v) >= FLICK && Math.sign(v) !== -Math.sign(off);
  if (Math.abs(off) < 0.5 && !flick) return 0;
  let by = Math.round(off + v * 0.22);
  if (by === 0) by = Math.sign(flick ? v : off);
  return Math.max(-MOST_PER_SWIPE, Math.min(MOST_PER_SWIPE, by));
}

const lessMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * How big the cards can be for a ring `budget` px tall (the cards, the ones behind them and
 * the arrows): no smaller than a card stays readable at, no wider than most of the screen.
 */
export function cardSize(budget: number, screenW: number) {
  const byHeight = (budget - ROOM_BELOW) / (1 + ROOM_ABOVE);
  const h = Math.round(Math.max(170, Math.min(byHeight, (screenW * 0.62) / CARD_ASPECT, 400)));
  return { w: Math.round(h * CARD_ASPECT), h };
}

/**
 * The carousel: the styles stand round a wide loop, the one in front facing you and playing,
 * the others smaller and in shade, sliding off the screen's sides. Drag or flick to turn it:
 * each style holds the front like a notch, with a tick where the phone can, so it takes a
 * drag past halfway or a real flick to move on, and a hard flick runs through a few. It
 * settles on a spring. Tap a style on the side to bring it round, or the arrows below. The cards are pictures to tap, not things
 * to save or focus: the arrows, and the facts' buttons under the ring, are the way in for a keyboard.
 */
function Carousel({
  styles,
  onOpen,
  onFront,
  start = 0,
  budget = 380,
}: {
  styles: GalleryStyle[];
  onOpen: (style: GalleryStyle) => void;
  /** Called with the index of the style in front whenever it changes. */
  onFront?: (index: number) => void;
  /** The style in front to begin with. */
  start?: number;
  /** How tall the ring can be, in px. */
  budget?: number;
}) {
  const n = styles.length;
  const ring = useRef<HTMLUListElement>(null);
  const cards = useRef<(HTMLLIElement | null)[]>([]);
  const shades = useRef<(HTMLSpanElement | null)[]>([]);
  // Where the ring is turned to, in styles (fractional while it moves), where it's heading and how fast.
  const pos = useRef(start);
  const goal = useRef(start);
  const speed = useRef(0);
  const frame = useRef(0);
  const drag = useRef<{ x: number; from: number; lastX: number; lastT: number; v: number; px: number } | null>(null);
  const moved = useRef(false);
  const [front, setFront] = useState(start);

  // Size the cards to the ring's share of the space, and again when the phone turns.
  const [screenW, setScreenW] = useState(() => window.innerWidth);
  useEffect(() => {
    const turned = () => setScreenW(window.innerWidth);
    window.addEventListener("resize", turned);
    return () => window.removeEventListener("resize", turned);
  }, []);
  const size = useMemo(() => cardSize(budget, screenW), [budget, screenW]);
  const stepPx = size.w * 0.9; // how far a drag turns the ring one style

  // Put every card in its place for where the ring is now: done straight on the page each
  // frame, with a tick each time another style comes to the front.
  const ticked = useRef(start);
  const paint = useCallback(() => {
    const whole = Math.round(pos.current);
    if (whole !== ticked.current) {
      ticked.current = whole;
      hapticTick();
    }
    for (let i = 0; i < n; i++) {
      const card = cards.current[i];
      if (!card) continue;
      const spot = ringSpot(around(i - pos.current, n), n);
      // --spread widens the loop again when it's shrunk to a strip, so it still runs off the sides.
      card.style.transform = `perspective(1000px) translate3d(calc(${spot.x}% * var(--spread-x, 1)), ${spot.y}%, 0) scale(${spot.scale}) rotateY(${spot.turn}deg)`;
      card.style.zIndex = String(1000 - Math.round(spot.back * 900));
      card.style.visibility = spot.shown ? "visible" : "hidden";
      const shade = shades.current[i];
      if (shade) shade.style.opacity = String(spot.shade);
    }
  }, [n]);
  useLayoutEffect(paint, [paint, size]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const settle = useCallback(() => {
    cancelAnimationFrame(frame.current);
    if (lessMotion() || typeof requestAnimationFrame === "undefined") {
      pos.current = goal.current;
      speed.current = 0;
      paint();
      return;
    }
    // Timed by the frames' own clock, from the first one: never a step back or a jump.
    let last: number | null = null;
    const tick = (now: number) => {
      const dt = last === null ? 1 / 60 : Math.max(0, Math.min(0.032, (now - last) / 1000));
      last = now;
      const off = pos.current - goal.current;
      speed.current += (-SPRING.stiffness * off - SPRING.damping * speed.current) * dt;
      pos.current += speed.current * dt;
      if (Math.abs(pos.current - goal.current) < 0.0005 && Math.abs(speed.current) < 0.005) {
        pos.current = goal.current;
        speed.current = 0;
        paint();
        return;
      }
      paint();
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }, [paint]);

  const turnTo = useCallback(
    (to: number) => {
      goal.current = to;
      setFront(((to % n) + n) % n);
      settle();
    },
    [n, settle],
  );
  const goTo = (i: number) => turnTo(goal.current + around(i - goal.current, n));

  // The facts under the ring follow the style in front.
  useEffect(() => {
    onFront?.(front);
  }, [front, onFront]);

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || n < 2) return;
    // A drag turns the ring a style per card it crosses, as the cards look: smaller when the
    // ring is shrunk to a strip (StyleGallery).
    const el = ring.current;
    const shown = el && el.offsetWidth ? el.getBoundingClientRect().width / el.offsetWidth : 1;
    drag.current = { x: e.clientX, from: pos.current, lastX: e.clientX, lastT: e.timeStamp, v: 0, px: stepPx * shown };
    moved.current = false;
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!moved.current) {
      if (Math.abs(dx) < 8) return;
      moved.current = true;
      cancelAnimationFrame(frame.current); // catch it where it is
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    const dt = e.timeStamp - d.lastT;
    if (dt > 0) d.v = 0.7 * ((e.clientX - d.lastX) / dt) + 0.3 * d.v; // smoothed, in px/ms
    d.lastX = e.clientX;
    d.lastT = e.timeStamp;
    // Each style holds the front a little as the finger moves (notched); past a few styles
    // from where it was heading, it pulls back like it's got weight.
    let off = notched(d.from - dx / d.px) - goal.current;
    const free = MOST_PER_SWIPE - 0.5;
    if (Math.abs(off) > free) off = Math.sign(off) * (free + (Math.abs(off) - free) * 0.25);
    pos.current = goal.current + off;
    paint();
  };
  const onPointerUp = (e: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || !moved.current) return;
    // Styles a second; none if the finger stopped before letting go, so a held drag
    // settles where it is rather than flicking on.
    const v = e.timeStamp - d.lastT > STILL_MS ? 0 : (-d.v * 1000) / d.px;
    const by = swipeBy(pos.current - goal.current, v);
    speed.current = Math.max(-8, Math.min(8, v)); // carry the swipe's speed into the spring
    turnTo(goal.current + by);
  };

  const height = Math.round(size.h * (1 + ROOM_ABOVE) + ROOM_BELOW);
  return (
    // As wide as the screen, also when shrunk to a strip (--spread undoes the shrink), so
    // the loop still runs off the sides.
    <div
      className="relative overflow-x-clip"
      style={{
        width: "calc((100% + 2rem) * var(--spread, 1))",
        marginLeft: "calc((100% - (100% + 2rem) * var(--spread, 1)) / 2)",
      }}
    >
      <ul
        ref={ring}
        aria-label="Styles"
        aria-roledescription="carousel"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onContextMenu={(e) => e.preventDefault()}
        // A drag that turned the ring isn't also a tap on a card.
        onClickCapture={(e) => {
          if (moved.current) {
            e.stopPropagation();
            e.preventDefault();
            moved.current = false;
          }
        }}
        style={{ height }}
        className="relative touch-pan-y select-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none]"
      >
        {/* The floor's shadow under the front card. */}
        <div
          aria-hidden
          style={{ top: size.h * (1 + ROOM_ABOVE) - 18, width: size.w * 0.9 }}
          className="pointer-events-none absolute left-1/2 h-9 -translate-x-1/2 rounded-[50%] bg-black/35 blur-xl dark:bg-black/70"
        />
        {styles.map((s, i) => {
          const isFront = i === front;
          return (
            <li
              key={s.cut_id}
              ref={(el) => {
                cards.current[i] = el;
              }}
              aria-current={isFront ? "true" : undefined}
              style={{ width: size.w, height: size.h, top: size.h * ROOM_ABOVE, marginLeft: -size.w / 2 }}
              className="absolute left-1/2 origin-bottom will-change-transform [-webkit-box-reflect:below_6px_linear-gradient(transparent,transparent_80%,rgb(255_255_255/0.2))] [backface-visibility:hidden]"
            >
              <Card style={s} playing={isFront} onOpen={() => (isFront ? onOpen(s) : goTo(i))} />
              {/* Cards fall into shade the further round the back they are. */}
              <span
                aria-hidden
                ref={(el) => {
                  shades.current[i] = el;
                }}
                className="pointer-events-none absolute inset-0 rounded-3xl bg-black opacity-0"
              />
            </li>
          );
        })}
      </ul>
      <div
        // Kept full size, and so easy to tap, as the ring shrinks a little (--spread undoes
        // it); gone when it shrinks a lot (small phones), where they'd sit over the cards.
        style={{ transform: "scale(var(--spread, 1))", opacity: "var(--arrows, 1)" }}
        className="pointer-events-none absolute inset-x-0 bottom-0 z-[1100] flex origin-bottom items-center justify-center gap-2 *:pointer-events-auto group-data-[strip]:*:pointer-events-none"
      >
        <Button
          variant="ghost"
          size="icon"
          aria-label="Previous style"
          onClick={() => turnTo(goal.current - 1)}
          className="size-11 rounded-full"
        >
          <ChevronLeft aria-hidden className="size-5" />
        </Button>
        <p
          aria-live="polite"
          className="min-w-16 text-center font-mono text-[11px] tracking-wide text-muted-foreground"
        >
          {front + 1} of {n}
        </p>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Next style"
          onClick={() => turnTo(goal.current + 1)}
          className="size-11 rounded-full"
        >
          <ChevronRight aria-hidden className="size-5" />
        </Button>
      </div>
    </div>
  );
}

/** What a card plays through: the sketch, then the shop's photos and videos. */
function framesOf(style: GalleryStyle): Frame[] {
  const sketch = sketchFor(style.cut_id, style.cut);
  return [...(sketch ? [{ kind: "sketch" as const, url: sketch.url, poster: null }] : []), ...style.media];
}

type Frame = { kind: "sketch" | "photo" | "video"; url: string; poster: string | null };

/**
 * A style's card. While `playing` (in front), it moves through its pictures: each picture for
 * a few seconds, a video (muted) to its end. Elsewhere, or when the person asked for less
 * motion or to save data, it stays on its first picture and a video shows its still.
 */
function Card({ style, playing, onOpen }: { style: GalleryStyle; playing: boolean; onOpen: () => void }) {
  const frames = useMemo(() => framesOf(style), [style]); // the same list each render, so its timer keeps going
  const [at, setAt] = useState(0);
  // A video the browser wouldn't play (an iPhone in Low Power Mode, say): its still shows
  // for as long as a picture would, instead of holding the card.
  const [blocked, setBlocked] = useState<string | null>(null);
  const still = holdStill();
  const live = playing && !still;
  const next = useCallback(() => setAt((n) => (n + 1) % frames.length), [frames.length]);
  useEffect(() => {
    if (!playing) setAt(0); // back to the start when it leaves the front
  }, [playing]);
  useEffect(() => {
    if (!live || frames.length < 2) return;
    const frame = frames[at];
    const playsOn = frame?.kind === "video" && blocked !== frame.url;
    const timer = setTimeout(next, playsOn ? VIDEO_MOST_MS : CARD_MS);
    return () => clearTimeout(timer);
  }, [live, at, frames, next, blocked]);
  const play = useCallback((video: HTMLVideoElement | null) => {
    video?.play()?.catch(() => setBlocked(video.dataset.url ?? null));
  }, []);

  return (
    <div className="relative size-full overflow-hidden rounded-3xl bg-muted shadow-[0_30px_50px_-20px_rgb(0_0_0/0.6),0_10px_20px_-10px_rgb(0_0_0/0.35)]">
      {/* The picture: a place to tap, not a link, a button or an image to save. */}
      <div aria-hidden data-picture onClick={onOpen} className="absolute inset-0 cursor-pointer">
        {frames.map((f, i) => (
          <span
            key={f.url}
            className={cn(
              "absolute inset-0 transition-opacity duration-700 ease-in-out",
              i === at ? "opacity-100" : "opacity-0",
            )}
          >
            {f.kind === "video" && live && i === at ? (
              <video
                ref={play}
                data-url={f.url}
                src={f.url}
                poster={f.poster ?? undefined}
                muted
                autoPlay
                playsInline
                onEnded={next}
                disablePictureInPicture
                className="pointer-events-none size-full object-cover"
              />
            ) : f.kind === "video" && !f.poster ? (
              <video
                src={f.url}
                muted
                playsInline
                preload="metadata"
                className="pointer-events-none size-full object-cover"
              />
            ) : (
              <img
                src={f.kind === "video" ? f.poster! : f.url}
                alt=""
                loading={i === 0 ? "eager" : "lazy"}
                decoding="async"
                draggable={false}
                className={cn("pointer-events-none size-full object-cover", f.kind === "sketch" && "sketch-paper")}
              />
            )}
          </span>
        ))}
      </div>
      {/* Light catching the top of the card, and its edge. */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-3xl bg-[linear-gradient(160deg,rgb(255_255_255/0.28),transparent_34%)] ring-1 ring-white/20 ring-inset"
      />
      {frames.length > 1 && (
        // Story-style bars: one per picture, the current one filling up while it plays.
        <div aria-hidden className="pointer-events-none absolute inset-x-3 top-3 flex gap-1">
          {frames.map((f, i) => (
            <span key={f.url} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/35">
              <span
                key={i === at && live ? `on-${at}` : "off"}
                className={cn(
                  "block h-full origin-left rounded-full bg-white",
                  i < at
                    ? "scale-x-100"
                    : i > at
                      ? "scale-x-0"
                      : live && f.kind !== "video"
                        ? "animate-[story-fill_var(--story-ms)_linear_forwards]"
                        : "scale-x-100",
                )}
                style={{ ["--story-ms" as string]: `${CARD_MS}ms` }}
              />
            </span>
          ))}
        </div>
      )}
      {/* The style in front is named in its facts below; the ones to the side, on the card. */}
      <div
        aria-hidden={playing}
        className={cn("pointer-events-none transition-opacity duration-300", playing && "opacity-0")}
      >
        <div className="absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-black/75 to-transparent" />
        <p className="absolute inset-x-3 bottom-3 text-[17px] leading-tight font-semibold tracking-tight text-white">
          {style.cut}
        </p>
      </div>
    </div>
  );
}

/**
 * One style's photos and videos from the shop, up close on a tap, with a way back to the
 * gallery (the same style in front) and Book pinned at the bottom. With no photos yet, its
 * sketch.
 */
function StylePage({ style, onBack, onBook }: { style: GalleryStyle; onBack: () => void; onBook: () => void }) {
  const [viewing, setViewing] = useState<number | null>(null);
  const media: Media[] = style.media;
  return (
    <section aria-labelledby="gallery-style">
      <div className="flex items-center gap-2 pb-3">
        <Button variant="ghost" size="sm" onClick={onBack} className="-ml-2 h-11 gap-1 rounded-full px-3">
          <ChevronLeft aria-hidden className="size-4" /> Back
        </Button>
        <div className="min-w-0">
          <h2 id="gallery-style" className="truncate text-lg font-semibold tracking-tight">
            {style.cut}
          </h2>
          <p className="text-xs text-muted-foreground">{media.length ? cuts(media.length) : "No photos yet"}</p>
        </div>
      </div>
      <div className="space-y-3 pb-6">
        <Actions>
          <Button onClick={onBook} className="tap h-9 flex-1 rounded-full">
            Book this style
          </Button>
        </Actions>
        {media.length === 0 ? (
          <div className="space-y-3">
            <Cover style={style} className="mx-auto aspect-[3/4] w-3/5 rounded-3xl" />
            <p className="rounded-2xl border border-dashed px-4 py-5 text-center text-sm text-muted-foreground">
              No photos of this one yet. Book it and yours could be the first.
            </p>
          </div>
        ) : (
          <ul aria-label={`Cuts of ${style.cut}`} className="grid grid-cols-2 gap-2">
            {media.map((m, i) => (
              <li key={m.url}>
                <button
                  type="button"
                  onClick={() => setViewing(i)}
                  aria-label={`See ${m.kind} ${i + 1} of ${media.length} up close`}
                  className="relative block aspect-[3/4] w-full overflow-hidden rounded-2xl bg-muted outline-none [-webkit-touch-callout:none] focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  {m.kind === "video" && !m.poster ? (
                    <video src={m.url} muted playsInline preload="metadata" className="size-full object-cover" />
                  ) : (
                    <img
                      src={m.kind === "video" ? m.poster! : m.url}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                      className="size-full object-cover"
                    />
                  )}
                  {m.kind === "video" && (
                    <Play
                      aria-hidden
                      className="absolute top-2 left-2 size-6 rounded-full bg-black/55 p-1.5 text-white"
                    />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {viewing !== null && (
        <MediaViewer cut={style.cut} media={media} start={viewing} onClose={() => setViewing(null)} />
      )}
    </section>
  );
}
