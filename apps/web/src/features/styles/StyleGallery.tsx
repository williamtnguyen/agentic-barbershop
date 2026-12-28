import { Camera, ChevronLeft, Play } from "lucide-react";
import { type PointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Loading } from "@/components/loading";
import { Button } from "@/components/ui/button";
import { messageOf, Notice } from "@/features/booking/shared";
import { type Media, MediaViewer } from "@/features/consult/MediaViewer";
import type { StylePick } from "@/features/consult/StylePicks";
import { type GalleryStyle, getGallery } from "@/lib/api";
import { sketchFor } from "@/lib/styleArt";
import { cn } from "@/lib/utils";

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
export function StyleGallery({ onBook }: { onBook: (pick: StylePick) => void }) {
  const [styles, setStyles] = useState<GalleryStyle[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    setError(null);
    getGallery()
      .then(setStyles)
      .catch((err: unknown) => setError(messageOf(err)));
  }, []);
  useEffect(load, [load]);

  // A style with nothing to show (no sketch, no photos) isn't listed.
  const shown = useMemo(() => (styles ?? []).filter((s) => framesOf(s).length > 0), [styles]);

  // A style page, and back to the carousel, start at the top.
  useEffect(() => {
    top.current?.scrollIntoView?.({ block: "start" });
  }, [open]);

  if (styles === null) {
    return error ? (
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
  }

  const style = shown.find((s) => s.cut_id === open);
  if (style) {
    return (
      <div ref={top} className="scroll-mt-4">
        <StylePage style={style} onBack={() => setOpen(null)} onBook={onBook} />
      </div>
    );
  }

  const book = (s: GalleryStyle) =>
    onBook({ style: s.cut, note: `Style: ${s.cut}\nAsk for: ${s.ask_for}`.slice(0, 500) });
  return (
    <div ref={top} className="scroll-mt-4 space-y-4">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">Gallery</h2>
        <p className="mt-1 text-sm text-muted-foreground">Every style, and the shop's cuts of each.</p>
      </div>
      {shown.length === 0 ? (
        <p className="rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          No styles to show yet.
        </p>
      ) : (
        <Carousel styles={shown} onOpen={(s) => setOpen(s.cut_id)} onBook={book} />
      )}
    </div>
  );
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
 * Where a card sits on the roundabout, `d` styles round from the front (fractional while it
 * turns): along an oval seen from a little above, so cards going round the back get smaller,
 * rise and fall into shade, and each turns a little with the curve. Sizes are in card widths
 * and heights, so it fits any screen.
 */
export function ringSpot(d: number, n: number) {
  const step = 360 / Math.min(Math.max(n, 2), 6); // up to 6 places round; any more wait out of sight at the back
  const angle = (d * step * Math.PI) / 180;
  const back = (1 - Math.cos(angle)) / 2; // 0 in front, 1 right at the back
  return {
    x: Math.sin(angle) * 74, // % of a card's width
    y: -back * 74, // % of a card's height: the ones behind rise, so they show over the ones in front
    scale: 1 - 0.6 * Math.sqrt(back),
    turn: Math.sin(angle) * 28, // degrees
    back,
    shown: Math.abs(d * step) <= 180,
  };
}

/** A card's shape: a little taller than a photo, to fill the screen. */
const CARD_ASPECT = 3 / 4;
/** Room over the front card for the ones behind it, and under it for its reflection, in card heights. */
const ROOM_ABOVE = 0.16;
const ROOM_BELOW = 0.2;
/** The spring the ring turns on: low and well damped, so it moves with weight and settles without a wobble. */
const SPRING = { stiffness: 60, damping: 14.5 };
/** The most styles one swipe turns the ring, however hard the flick. */
const MOST_PER_SWIPE = 2;

const lessMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * How big the cards can be: as tall as the screen allows below the ring's top, leaving room
 * for the ones behind, the reflection and the row of names, and no wider than most of the screen.
 */
function cardSize(top: number, screenW: number, screenH: number) {
  const names = 64; // the row of names and the gap above it
  const bottom = 28; // clear of the home bar
  const byHeight = (screenH - top - names - bottom) / (1 + ROOM_ABOVE + ROOM_BELOW);
  const h = Math.round(Math.max(260, Math.min(byHeight, (screenW * 0.72) / CARD_ASPECT, 440)));
  return { w: Math.round(h * CARD_ASPECT), h };
}

/**
 * The carousel: the styles stand round a roundabout, the one in front facing you and playing,
 * the others going round the back, smaller, higher and in shade. Drag or flick to turn it: a
 * swipe moves it one style, a hard flick two at most, and it settles on a spring. Tap a style
 * on the side to bring it round, or a name below. The cards are pictures to tap, not things to
 * save or focus: the buttons on the front card and the names are the way in for a keyboard.
 */
function Carousel({
  styles,
  onOpen,
  onBook,
}: {
  styles: GalleryStyle[];
  onOpen: (style: GalleryStyle) => void;
  onBook: (style: GalleryStyle) => void;
}) {
  const n = styles.length;
  const ring = useRef<HTMLUListElement>(null);
  const names = useRef<HTMLDivElement>(null);
  const cards = useRef<(HTMLLIElement | null)[]>([]);
  const shades = useRef<(HTMLSpanElement | null)[]>([]);
  // Where the ring is turned to, in styles (fractional while it moves), where it's heading and how fast.
  const pos = useRef(0);
  const goal = useRef(0);
  const speed = useRef(0);
  const frame = useRef(0);
  const drag = useRef<{ x: number; from: number; lastX: number; lastT: number; v: number } | null>(null);
  const moved = useRef(false);
  const [front, setFront] = useState(0);
  const [size, setSize] = useState({ w: 240, h: 320 });

  // Size the cards to the screen; again when it turns, not when a phone's address bar comes and goes.
  useEffect(() => {
    let width = 0;
    const measure = () => {
      if (Math.abs(window.innerWidth - width) < 1 && width) return;
      width = window.innerWidth;
      const top = (ring.current?.getBoundingClientRect().top ?? 0) + window.scrollY;
      setSize(cardSize(top, window.innerWidth, window.innerHeight));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const stepPx = size.w * 0.9; // how far a drag turns the ring one style

  // Put every card in its place for where the ring is now: done straight on the page each frame.
  const paint = useCallback(() => {
    for (let i = 0; i < n; i++) {
      const card = cards.current[i];
      if (!card) continue;
      const spot = ringSpot(around(i - pos.current, n), n);
      card.style.transform = `perspective(1000px) translate3d(${spot.x}%, ${spot.y}%, 0) scale(${spot.scale}) rotateY(${spot.turn}deg)`;
      card.style.zIndex = String(1000 - Math.round(spot.back * 900));
      card.style.visibility = spot.shown ? "visible" : "hidden";
      const shade = shades.current[i];
      if (shade) shade.style.opacity = String(spot.back * 0.6);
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
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.032, (now - last) / 1000);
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

  // Keep the front style's name in view in the row of names.
  useEffect(() => {
    const chip = names.current?.children[front] as HTMLElement | undefined;
    chip?.scrollIntoView?.({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [front]);

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || n < 2) return;
    drag.current = { x: e.clientX, from: pos.current, lastX: e.clientX, lastT: e.timeStamp, v: 0 };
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
    // Past a style and a half from where it was heading, it pulls back like it's got weight.
    let off = d.from - dx / stepPx - goal.current;
    const free = MOST_PER_SWIPE - 0.5;
    if (Math.abs(off) > free) off = Math.sign(off) * (free + (Math.abs(off) - free) * 0.25);
    pos.current = goal.current + off;
    paint();
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d || !moved.current) return;
    const v = (-d.v * 1000) / stepPx; // styles a second
    const off = pos.current - goal.current;
    let by = Math.round(off + v * 0.12);
    // A short drag past a fifth of a card or so, or a quick flick, still moves one.
    if (by === 0 && Math.abs(off) > 0.18) by = Math.sign(off);
    else if (by === 0 && Math.abs(v) > 1.2) by = Math.sign(v);
    by = Math.max(-MOST_PER_SWIPE, Math.min(MOST_PER_SWIPE, by));
    speed.current = Math.max(-5, Math.min(5, v)); // carry the swipe's speed into the spring
    turnTo(goal.current + by);
  };

  const height = Math.round(size.h * (1 + ROOM_ABOVE + ROOM_BELOW));
  return (
    <div className="-mx-4 space-y-3 overflow-x-clip">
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
              <Card
                style={s}
                playing={isFront}
                onOpen={() => (isFront ? onOpen(s) : goTo(i))}
                onBook={() => onBook(s)}
              />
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
        ref={names}
        role="group"
        aria-label="Go to a style"
        className="flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {styles.map((s, i) => (
          <button
            key={s.cut_id}
            type="button"
            aria-pressed={i === front}
            onClick={() => goTo(i)}
            className={cn(
              "tap h-9 shrink-0 rounded-full border px-3.5 text-[13px] whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
              i === front
                ? "border-foreground bg-foreground text-background"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {s.cut}
          </button>
        ))}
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
function Card({
  style,
  playing,
  onOpen,
  onBook,
}: {
  style: GalleryStyle;
  playing: boolean;
  onOpen: () => void;
  onBook: () => void;
}) {
  const frames = useMemo(() => framesOf(style), [style]); // the same list each render, so its timer keeps going
  const [at, setAt] = useState(0);
  const still = holdStill();
  const live = playing && !still;
  const next = useCallback(() => setAt((n) => (n + 1) % frames.length), [frames.length]);
  useEffect(() => {
    if (!playing) setAt(0); // back to the start when it leaves the front
  }, [playing]);
  useEffect(() => {
    if (!live || frames.length < 2) return;
    const frame = frames[at];
    const timer = setTimeout(next, frame?.kind === "video" ? VIDEO_MOST_MS : CARD_MS);
    return () => clearTimeout(timer);
  }, [live, at, frames, next]);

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
            {f.kind === "video" && !(live && i === at) && (
              <Play aria-hidden className="absolute top-8 left-3 size-7 rounded-full bg-black/55 p-1.5 text-white" />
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
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/80 via-black/40 to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 space-y-3 p-4 max-[359px]:p-3">
        <div>
          <h3 className="text-[22px] leading-tight font-semibold tracking-tight text-white">{style.cut}</h3>
          <p className="mt-0.5 flex items-center gap-1 text-[12px] text-white/80">
            <Camera aria-hidden className="size-3.5" />
            {style.media.length ? cuts(style.media.length) : "Photos soon"}
          </p>
        </div>
        <div
          inert={!playing}
          className={cn(
            "pointer-events-auto grid grid-cols-2 gap-2 transition-opacity duration-300",
            !playing && "invisible opacity-0",
          )}
        >
          <Button
            size="sm"
            variant="secondary"
            onClick={onOpen}
            aria-label={`See all cuts of ${style.cut}`}
            className="h-10 min-w-0 rounded-full bg-white/90 px-2 text-black hover:bg-white"
          >
            <span className="max-[359px]:hidden">See all cuts</span>
            <span className="hidden max-[359px]:inline">All cuts</span>
          </Button>
          <Button
            size="sm"
            onClick={onBook}
            aria-label={`Book ${style.cut}`}
            className="h-10 min-w-0 rounded-full border border-white/40 px-2 bg-black/40 text-white backdrop-blur hover:bg-black/60"
          >
            Book
          </Button>
        </div>
      </div>
    </div>
  );
}

/** One style: its sketch and what to ask for, a way to book it, and every cut of it. */
function StylePage({
  style,
  onBack,
  onBook,
}: {
  style: GalleryStyle;
  onBack: () => void;
  onBook: (pick: StylePick) => void;
}) {
  const [viewing, setViewing] = useState<number | null>(null);
  const media: Media[] = style.media;
  return (
    <section aria-labelledby="gallery-style" className="space-y-5">
      <button
        type="button"
        onClick={onBack}
        className="tap -ml-1 flex items-center gap-1 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <ChevronLeft aria-hidden className="size-4" /> Styles
      </button>
      <div className="flex gap-4">
        <Cover style={style} className="aspect-[4/5] w-28 shrink-0 rounded-2xl" />
        <div className="min-w-0 pt-1">
          <p className="font-mono text-[10.5px] tracking-[0.08em] text-muted-foreground uppercase">
            {media.length ? cuts(media.length) : "No photos yet"}
          </p>
          <h2 id="gallery-style" className="mt-1 text-[26px] leading-[1.05] font-light tracking-[-0.03em]">
            {style.cut}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{style.ask_for}</p>
        </div>
      </div>
      <Button
        className="w-full"
        onClick={() =>
          onBook({ style: style.cut, note: `Style: ${style.cut}\nAsk for: ${style.ask_for}`.slice(0, 500) })
        }
      >
        Book this style
      </Button>
      <div>
        <h3 className="font-mono text-[10.5px] tracking-[0.08em] text-muted-foreground uppercase">From the shop</h3>
        {media.length === 0 ? (
          <p className="mt-2 rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            No photos of this one yet. Book it and yours could be the first.
          </p>
        ) : (
          <ul aria-label={`Cuts of ${style.cut}`} className="mt-2 grid grid-cols-3 gap-1.5">
            {media.map((m, i) => (
              <li key={m.url}>
                <button
                  type="button"
                  onClick={() => setViewing(i)}
                  aria-label={`See ${m.kind} ${i + 1} of ${media.length} up close`}
                  className="relative block aspect-square w-full overflow-hidden rounded-lg bg-muted outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  {m.kind === "video" && !m.poster ? (
                    <video src={m.url} muted playsInline preload="metadata" className="size-full object-cover" />
                  ) : (
                    <img
                      src={m.kind === "video" ? m.poster! : m.url}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="size-full object-cover"
                    />
                  )}
                  {m.kind === "video" && (
                    <Play
                      aria-hidden
                      className="absolute top-1.5 left-1.5 size-5 rounded-full bg-black/55 p-1 text-white"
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
