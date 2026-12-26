import { Camera, ChevronLeft, Play, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Loading } from "@/components/loading";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
 * The Gallery tab: every style that's on as a tile that opens on its sketch and swipes
 * through the shop's photos of it, and a page for each (a tap on the tile) with all its photos
 * and videos, up close on a tap, and a way to book it.
 */
export function StyleGallery({ onBook }: { onBook: (pick: StylePick) => void }) {
  const [styles, setStyles] = useState<GalleryStyle[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    setError(null);
    getGallery()
      .then(setStyles)
      .catch((err: unknown) => setError(messageOf(err)));
  }, []);
  useEffect(load, [load]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (styles ?? []).filter((s) => !q || s.cut.toLowerCase().includes(q));
  }, [styles, query]);

  // A style page, and back to the grid, start at the top.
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

  const style = styles.find((s) => s.cut_id === open);
  if (style) {
    return (
      <div ref={top} className="scroll-mt-4">
        <StylePage style={style} onBack={() => setOpen(null)} onBook={onBook} />
      </div>
    );
  }

  return (
    <div ref={top} className="scroll-mt-4 space-y-4">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">Gallery</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Every style, and the shop's cuts of each. Swipe a style to see them.
        </p>
      </div>
      {styles.length > 6 && (
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Find a style"
            placeholder="Find a style"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-10 rounded-full pl-9"
          />
        </div>
      )}
      {shown.length === 0 ? (
        <p className="rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          {styles.length === 0 ? "No styles to show yet." : `No style called “${query.trim()}”.`}
        </p>
      ) : (
        <ul aria-label="Styles" className="grid grid-cols-2 gap-2.5">
          {shown.map((s) => (
            <li key={s.cut_id}>
              <Tile style={s} onOpen={() => setOpen(s.cut_id)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What a tile swipes through: the sketch, then each photo (a video's still). */
function framesOf(style: GalleryStyle): { url: string; sketch: boolean }[] {
  const sketch = sketchFor(style.cut_id, style.cut);
  const stills = style.media.flatMap((m) => (m.kind === "photo" ? [m.url] : m.poster ? [m.poster] : []));
  return [...(sketch ? [{ url: sketch.url, sketch: true }] : []), ...stills.map((url) => ({ url, sketch: false }))];
}

/**
 * A style's tile: it opens on the sketch, swipes sideways through the shop's photos of it
 * (dots say where you are), and a tap opens the style's page. The name is the button for the
 * keyboard and screen readers; the pictures are a tap target for fingers.
 */
function Tile({ style, onOpen }: { style: GalleryStyle; onOpen: () => void }) {
  const frames = framesOf(style);
  const strip = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const onScroll = () => {
    const el = strip.current;
    if (el && el.clientWidth) setAt(Math.round(el.scrollLeft / el.clientWidth));
  };
  return (
    <div className="relative aspect-[4/5] w-full overflow-hidden rounded-2xl">
      {frames.length ? (
        <div
          ref={strip}
          onScroll={onScroll}
          className="flex size-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {frames.map((f) => (
            <button
              key={f.url}
              type="button"
              tabIndex={-1}
              aria-hidden
              onClick={onOpen}
              className="size-full shrink-0 snap-center"
            >
              <img
                src={f.url}
                alt=""
                loading="lazy"
                decoding="async"
                draggable={false}
                className={cn("size-full object-cover", f.sketch ? "sketch-paper" : "bg-muted")}
              />
            </button>
          ))}
        </div>
      ) : (
        <Cover style={style} className="absolute inset-0 size-full" />
      )}
      {frames.length > 1 && (
        <span
          aria-hidden
          className="pointer-events-none absolute top-2.5 right-2.5 flex max-w-[60%] flex-wrap justify-end gap-1"
        >
          {frames.slice(0, 8).map((f, i) => (
            <span
              key={f.url}
              className={cn(
                "size-1.5 rounded-full shadow-sm transition-colors",
                i === Math.min(at, 7) ? "bg-white" : "bg-white/45",
              )}
            />
          ))}
        </span>
      )}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-black/75 via-black/30 to-transparent"
      />
      <button
        type="button"
        onClick={onOpen}
        className="absolute inset-x-0 bottom-0 px-3 pt-6 pb-2.5 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <span className="block text-[15px] leading-tight font-semibold text-white">{style.cut}</span>
        <span className="mt-0.5 flex items-center gap-1 text-[11px] text-white/85">
          <Camera aria-hidden className="size-3" />
          {style.media.length ? cuts(style.media.length) : "Photos soon"}
        </span>
      </button>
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
