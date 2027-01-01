import { Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { config } from "@/config";
import type { StyleRecommendation } from "@/lib/api";
import { cn } from "@/lib/utils";

/** A photo or video of the shop's, or the style's sketch (src/lib/styleArt.ts). */
export type Media = NonNullable<StyleRecommendation["media"]>[number] | { kind: "sketch"; url: string; poster: null };

/** What a picture of a cut is called: "Quiff cut at the shop, photo 2", "Sketch of a quiff". */
export function mediaLabel(cut: string, m: Media, n?: number) {
  if (m.kind === "sketch") return `Sketch of ${cut}`;
  if (n) return `${atTheShop(cut)}, ${m.kind} ${n}`;
  return m.kind === "video" ? `${atTheShop(cut)}, video` : atTheShop(cut);
}

/** "French crop cut at the shop", but "Crew cut at the shop", not "Crew cut cut". */
export function atTheShop(cut: string) {
  return /\bcut$/i.test(cut) ? `${cut} at the shop` : `${cut} cut at the shop`;
}

/** How far down a swipe has to go to close the viewer, in pixels. */
const CLOSE_DRAG = 90;
/** Space between photos, so the next and previous don't show at the edges. */
const GAP = 32;
/** How long closing takes, in ms (it zooms back out). */
export const CLOSE_MS = 160;

/** Whether to skip animations: asked for, or no way to tell (tests). */
function still() {
  return !window.matchMedia || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * A cut's photos and videos up close: zoomed to about 80% of the screen over the blurred
 * page, which still shows through, under the shop's name, the cut and which photo this is.
 * Swipe sideways between them; swipe down, tap outside, the close button or Escape to go
 * back. Opening and closing zoom quickly in and out. Only the one in view plays; videos
 * start muted, with a button for sound. Pinch zooms the page.
 */
/**
 * The tallest a picture shows, height over width: 3:4, the shape of most of the shop's
 * posts and of a phone photo. A taller one (a 9:16 video from the camera roll, a reel) is
 * cropped to this, keeping the middle, so it doesn't show long and thin with the cut small.
 */
export const TALLEST = 4 / 3;
const CROPPED = { height: "100%", width: "auto", aspectRatio: "3 / 4" };

export function MediaViewer({
  cut,
  media,
  start,
  onClose,
}: {
  cut: string;
  media: Media[];
  start: number;
  onClose: () => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState(start);
  const [muted, setMuted] = useState(true);
  // Pictures taller than TALLEST, by index: shown cropped to it (see `tall`).
  const [tall, setTall] = useState<Set<number>>(() => new Set());
  const measure = (i: number, width: number, height: number) => {
    if (!width || height / width <= TALLEST || tall.has(i)) return;
    setTall((prev) => new Set(prev).add(i));
  };
  const [drag, setDrag] = useState(0);
  const [closing, setClosing] = useState(false);
  const closed = useRef(false);

  // Zoom back out, then close.
  const close = useRef(() => {});
  close.current = () => {
    if (closed.current) return;
    closed.current = true;
    if (still()) return onClose();
    setClosing(true);
    setTimeout(onClose, CLOSE_MS);
  };
  const shut = () => close.current();
  const touch = useRef<{ x: number; y: number; down: boolean | null } | null>(null);

  // Open on the item that was tapped, without a scroll animation.
  useLayoutEffect(() => {
    const el = strip.current;
    if (el) el.scrollLeft = start * (el.clientWidth + GAP);
  }, [start]);

  // Blur the page behind (index.css): the page itself, so every part of it blurs, and
  // sharpen it again as the viewer starts closing.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("viewer-open", !closing);
    return () => root.classList.remove("viewer-open");
  }, [closing]);

  // Focus the close button while open, and give focus back to what opened the viewer.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    return () => opener?.focus?.();
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") close.current();
      const el = strip.current;
      if (!el) return;
      const stride = el.clientWidth + GAP;
      if (event.key === "ArrowRight") el.scrollBy({ left: stride, behavior: "smooth" });
      if (event.key === "ArrowLeft") el.scrollBy({ left: -stride, behavior: "smooth" });
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Play the video in view; pause the rest.
  useEffect(() => {
    strip.current?.querySelectorAll("video").forEach((video) => {
      if (Number(video.dataset.index) === at) video.play?.()?.catch?.(() => {});
      else video.pause?.();
    });
  }, [at]);

  function onScroll() {
    const el = strip.current;
    if (el && el.clientWidth) setAt(Math.round(el.scrollLeft / (el.clientWidth + GAP)));
  }

  function onTouchStart(event: React.TouchEvent) {
    if (event.touches.length !== 1) {
      touch.current = null; // a pinch: let the page zoom
      return;
    }
    const t = event.touches[0];
    touch.current = { x: t.clientX, y: t.clientY, down: null };
  }
  function onTouchMove(event: React.TouchEvent) {
    const start = touch.current;
    if (!start || event.touches.length !== 1) return;
    const t = event.touches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    // Decide once per swipe: down closes, sideways pages.
    if (start.down === null && Math.abs(dx) + Math.abs(dy) > 8) start.down = dy > Math.abs(dx);
    if (start.down) setDrag(Math.max(0, dy));
  }
  function onTouchEnd() {
    if (touch.current?.down && drag > CLOSE_DRAG) shut();
    else setDrag(0);
    touch.current = null;
  }

  const current = media[at];
  const fade = Math.max(0.3, 1 - drag / 400);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${cut}, photos and videos`}
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center text-foreground",
        closing
          ? "animate-out fade-out-0 duration-150 fill-mode-forwards"
          : "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150",
      )}
      style={drag ? { opacity: fade } : undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget) shut(); // a tap outside the picture
      }}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
    >
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-background/30" />
      <div
        className={cn(
          "relative w-[80vw] max-w-md",
          closing
            ? "animate-out fade-out-0 zoom-out-90 duration-150 ease-in fill-mode-forwards"
            : "motion-safe:animate-in motion-safe:zoom-in-90 motion-safe:duration-200 motion-safe:ease-out",
        )}
        style={drag ? { transform: `translateY(${drag}px) scale(${1 - drag / 1500})` } : undefined}
      >
        <div className="flex items-start justify-between gap-3 pb-3">
          <div className="min-w-0">
            <p className="truncate text-xs text-muted-foreground">
              {current?.kind === "sketch" ? "Sketch" : config.businessName}
            </p>
            <h2 className="truncate text-xl leading-tight font-semibold tracking-tight">{cut}</h2>
            {media.length > 1 && (
              <p className="mt-0.5 text-xs text-muted-foreground tabular-nums" aria-live="polite">
                {at + 1} of {media.length}
              </p>
            )}
          </div>
          <button
            ref={closeButton}
            type="button"
            onClick={shut}
            aria-label="Close"
            className="-mt-1.5 -mr-2.5 flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-foreground/10"
          >
            <X className="size-6" aria-hidden />
          </button>
        </div>

        <div
          ref={strip}
          onScroll={onScroll}
          style={{ columnGap: GAP }}
          className="flex h-[min(66vh,120vw)] snap-x snap-mandatory overflow-x-auto overscroll-contain [scrollbar-width:none] [touch-action:pan-x_pinch-zoom] [&::-webkit-scrollbar]:hidden"
        >
          {media.map((m, i) => (
            <div key={m.url} className="flex w-full shrink-0 snap-center items-center justify-center">
              {m.kind === "video" ? (
                <video
                  data-index={i}
                  // iOS draws nothing for a video with no poster until it plays: ask for its first frame.
                  src={m.poster ? m.url : `${m.url}#t=0.001`}
                  poster={m.poster ?? undefined}
                  // The attribute too: iOS decides from it whether a video may start by itself.
                  ref={(v) => {
                    if (v) v.toggleAttribute("muted", muted);
                  }}
                  muted={muted}
                  loop
                  playsInline
                  autoPlay={i === start}
                  preload={Math.abs(i - start) <= 1 ? "auto" : "metadata"}
                  aria-label={mediaLabel(cut, m, i + 1)}
                  onLoadedMetadata={(e) => measure(i, e.currentTarget.videoWidth, e.currentTarget.videoHeight)}
                  style={tall.has(i) ? CROPPED : undefined}
                  className="max-h-full max-w-full rounded-2xl object-cover shadow-2xl"
                />
              ) : (
                <img
                  src={m.url}
                  alt={mediaLabel(cut, m, i + 1)}
                  draggable={false}
                  decoding="async"
                  loading={Math.abs(i - start) <= 1 ? "eager" : "lazy"}
                  onLoad={(e) => measure(i, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
                  style={tall.has(i) ? CROPPED : undefined}
                  className={cn(
                    "max-h-full max-w-full rounded-2xl object-cover shadow-2xl select-none",
                    m.kind === "sketch" && "sketch-paper",
                  )}
                />
              )}
            </div>
          ))}
        </div>

        <div className="relative flex h-11 items-center justify-center gap-1.5">
          {media.length > 1 &&
            media.map((m, i) => (
              <span
                key={m.url}
                aria-hidden
                className={cn(
                  "size-1.5 rounded-full transition-colors",
                  i === at ? "bg-foreground" : "bg-foreground/30",
                )}
              />
            ))}
          {current?.kind === "video" && (
            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              aria-label={muted ? "Turn sound on" : "Turn sound off"}
              className="absolute -right-2.5 flex size-11 items-center justify-center rounded-full hover:bg-foreground/10"
            >
              {muted ? <VolumeX className="size-5" aria-hidden /> : <Volume2 className="size-5" aria-hidden />}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
