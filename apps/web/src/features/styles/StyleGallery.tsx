import { Camera, ChevronLeft, Play } from "lucide-react";
import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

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

/**
 * The carousel: the styles stand round a ring, the one in front facing you and playing, the
 * ones either side turning away into the distance. Drag or flick to spin it (it settles on the
 * nearest style), tap a style on the side to bring it round, or tap a name below.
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
  const sizer = useRef<HTMLDivElement>(null);
  const names = useRef<HTMLDivElement>(null);
  /** Where the ring is turned to, in styles: whole numbers when it's settled. */
  const [pos, setPos] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [width, setWidth] = useState(240);
  const drag = useRef<{ x: number; pos: number; lastX: number; lastT: number; v: number } | null>(null);
  const moved = useRef(false);
  const front = ((Math.round(pos) % n) + n) % n;

  // The ring's size follows the card's.
  useEffect(() => {
    const measure = () => sizer.current?.offsetWidth && setWidth(sizer.current.offsetWidth);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const stepPx = width * 0.75; // how far a drag turns the ring one style

  const goTo = (i: number) => setPos((p) => Math.round(p) + around(i - Math.round(p), n));
  // Keep the front style's name in view in the row of names.
  useEffect(() => {
    const chip = names.current?.children[front] as HTMLElement | undefined;
    chip?.scrollIntoView?.({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [front]);

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || n < 2) return;
    drag.current = { x: e.clientX, pos, lastX: e.clientX, lastT: e.timeStamp, v: 0 };
    moved.current = false;
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!moved.current) {
      if (Math.abs(dx) < 8) return;
      moved.current = true;
      setDragging(true);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    const dt = e.timeStamp - d.lastT;
    if (dt > 0) d.v = (e.clientX - d.lastX) / dt;
    d.lastX = e.clientX;
    d.lastT = e.timeStamp;
    setPos(d.pos - dx / stepPx);
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d || !moved.current) return;
    setDragging(false);
    const flick = Math.max(-2, Math.min(2, (-d.v * 140) / stepPx)); // a quick flick carries on a little
    setPos((p) => Math.round(p + flick));
  };

  return (
    <div className="-mx-4 space-y-4 overflow-hidden">
      <ul
        aria-label="Styles"
        aria-roledescription="carousel"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        // A drag that spun the ring isn't also a tap on a card.
        onClickCapture={(e) => {
          if (moved.current) {
            e.stopPropagation();
            e.preventDefault();
            moved.current = false;
          }
        }}
        className="relative touch-pan-y pt-16 pb-6 select-none"
      >
        {/* Gives the ring its height: the size of one card. */}
        <div ref={sizer} aria-hidden className="invisible mx-auto aspect-[4/5] w-[58%] max-w-[16.5rem]" />
        {/* The floor's shadow under the front card. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-1 mx-auto h-8 w-[50%] max-w-[15rem] rounded-[50%] bg-black/30 blur-2xl dark:bg-black/60"
        />
        {styles.map((s, i) => {
          const d = around(i - pos, n);
          const spot = ringSpot(d, n);
          const isFront = i === front;
          return (
            <li
              key={s.cut_id}
              aria-current={isFront ? "true" : undefined}
              aria-hidden={spot.shown ? undefined : true}
              style={{
                transform: `perspective(900px) translate(${spot.x}%, ${spot.y}%) scale(${spot.scale}) rotateY(${spot.turn}deg)`,
                zIndex: 100 - Math.round(spot.back * 90),
                opacity: spot.shown ? 1 : 0,
              }}
              className={cn(
                "absolute inset-x-0 bottom-6 mx-auto w-[58%] max-w-[16.5rem] origin-bottom will-change-transform",
                !dragging && "transition-[transform,opacity] duration-500 ease-[cubic-bezier(.2,.8,.2,1)]",
                "motion-reduce:transition-none",
                !spot.shown && "pointer-events-none",
              )}
            >
              <Card
                style={s}
                playing={isFront}
                onOpen={() => (isFront ? onOpen(s) : goTo(i))}
                onBook={() => onBook(s)}
              />
              {/* Side cards fall into shade the further round they are. */}
              <span
                aria-hidden
                style={{ opacity: spot.back * 0.6 }}
                className="pointer-events-none absolute inset-0 rounded-3xl bg-black transition-opacity duration-500"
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
  const frames = framesOf(style);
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
    <div className="relative aspect-[4/5] w-full overflow-hidden rounded-3xl bg-muted shadow-lg shadow-black/10">
      <button type="button" tabIndex={-1} aria-hidden onClick={onOpen} className="absolute inset-0 block size-full">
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
                className="size-full object-cover"
              />
            ) : f.kind === "video" && !f.poster ? (
              <video src={f.url} muted playsInline preload="metadata" className="size-full object-cover" />
            ) : (
              <img
                src={f.kind === "video" ? f.poster! : f.url}
                alt=""
                loading={i === 0 ? "eager" : "lazy"}
                decoding="async"
                draggable={false}
                className={cn("size-full object-cover", f.kind === "sketch" && "sketch-paper")}
              />
            )}
            {f.kind === "video" && !(live && i === at) && (
              <Play aria-hidden className="absolute top-8 left-3 size-7 rounded-full bg-black/55 p-1.5 text-white" />
            )}
          </span>
        ))}
      </button>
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
