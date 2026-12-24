import { Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { StyleRecommendation } from "@/lib/api";
import { cn } from "@/lib/utils";

export type Media = NonNullable<StyleRecommendation["media"]>[number];

/** "French crop cut at the shop", but "Crew cut at the shop", not "Crew cut cut". */
export function atTheShop(cut: string) {
  return /\bcut$/i.test(cut) ? `${cut} at the shop` : `${cut} cut at the shop`;
}

/** How far down a swipe has to go to close the viewer, in pixels. */
const CLOSE_DRAG = 90;

/**
 * A cut's photos and videos up close: zoomed to about 80% of the screen over the dimmed,
 * blurred page. Swipe sideways between them; swipe down, tap outside, the close button or
 * Escape to go back. Only the one in view plays; videos start muted, with a button for
 * sound. Pinch zooms the page.
 */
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
  const [drag, setDrag] = useState(0);
  const touch = useRef<{ x: number; y: number; down: boolean | null } | null>(null);

  // Open on the item that was tapped, without a scroll animation.
  useLayoutEffect(() => {
    const el = strip.current;
    if (el) el.scrollLeft = start * el.clientWidth;
  }, [start]);

  // Focus the close button while open, and give focus back to what opened the viewer.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    return () => opener?.focus?.();
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
      const el = strip.current;
      if (!el) return;
      if (event.key === "ArrowRight") el.scrollBy({ left: el.clientWidth, behavior: "smooth" });
      if (event.key === "ArrowLeft") el.scrollBy({ left: -el.clientWidth, behavior: "smooth" });
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Play the video in view; pause the rest.
  useEffect(() => {
    strip.current?.querySelectorAll("video").forEach((video) => {
      if (Number(video.dataset.index) === at) video.play?.()?.catch?.(() => {});
      else video.pause?.();
    });
  }, [at]);

  function onScroll() {
    const el = strip.current;
    if (el && el.clientWidth) setAt(Math.round(el.scrollLeft / el.clientWidth));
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
    if (touch.current?.down && drag > CLOSE_DRAG) onClose();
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 text-white backdrop-blur-md motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200"
      style={drag ? { opacity: fade } : undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose(); // a tap outside the picture
      }}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
    >
      <div
        className="w-[80vw] max-w-md motion-safe:animate-in motion-safe:zoom-in-90 motion-safe:duration-200"
        style={drag ? { transform: `translateY(${drag}px) scale(${1 - drag / 1500})` } : undefined}
      >
        <div className="flex items-center justify-between pb-1">
          <p className="text-sm font-medium tabular-nums" aria-live="polite">
            {media.length > 1 ? `${at + 1} of ${media.length}` : cut}
          </p>
          <button
            ref={closeButton}
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-2.5 flex size-11 items-center justify-center rounded-full hover:bg-white/10"
          >
            <X className="size-6" aria-hidden />
          </button>
        </div>

        <div
          ref={strip}
          onScroll={onScroll}
          className="flex h-[min(72vh,120vw)] snap-x snap-mandatory overflow-x-auto overscroll-contain [scrollbar-width:none] [touch-action:pan-x_pinch-zoom] [&::-webkit-scrollbar]:hidden"
        >
          {media.map((m, i) => (
            <div key={m.url} className="flex w-full shrink-0 snap-center items-center justify-center">
              {m.kind === "video" ? (
                <video
                  data-index={i}
                  src={m.url}
                  poster={m.poster ?? undefined}
                  muted={muted}
                  loop
                  playsInline
                  autoPlay={i === start}
                  preload={Math.abs(i - start) <= 1 ? "auto" : "metadata"}
                  aria-label={`${atTheShop(cut)}, video ${i + 1}`}
                  className="max-h-full max-w-full rounded-2xl shadow-2xl"
                />
              ) : (
                <img
                  src={m.url}
                  alt={`${atTheShop(cut)}, photo ${i + 1}`}
                  draggable={false}
                  className="max-h-full max-w-full rounded-2xl shadow-2xl select-none"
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
                className={cn("size-1.5 rounded-full transition-colors", i === at ? "bg-white" : "bg-white/35")}
              />
            ))}
          {current?.kind === "video" && (
            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              aria-label={muted ? "Turn sound on" : "Turn sound off"}
              className="absolute -right-2.5 flex size-11 items-center justify-center rounded-full hover:bg-white/10"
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
