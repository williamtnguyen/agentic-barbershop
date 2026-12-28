import { CalendarDays, Camera, Check, Clock, Images, Play, Scissors, Sprout } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Loading } from "@/components/loading";
import { Button } from "@/components/ui/button";
import { messageOf, Notice } from "@/features/booking/shared";
import {
  type Ask,
  type FaceProfile,
  type FaceProfileRequest,
  getPicks,
  type Hair,
  type HairRead,
  type StylePreferences,
  type SideOption,
  type StyleRecommendation,
} from "@/lib/api";
import { FIT_WORD, VERDICT } from "@/lib/fit";
import { sketchFor } from "@/lib/styleArt";
import { cn } from "@/lib/utils";

import { type Media, mediaLabel, MediaViewer } from "./MediaViewer";
import { at, useCountUp, useReveal } from "./reveal";

/** What the Book tab needs from a pick: a name to show and the note for the barber. */
export interface StylePick {
  style: string;
  note: string;
}

const NOTE_LIMIT = 500; // the booking note's limit

/** What the client built on a base: sides, the back (neckline), top length and beard. */
export interface Build {
  sides: string; // a side option's id
  neckline: Neckline; // one of backFor(the sides).options

  top: Top;
  beard: string | null; // a beard option's id; null when there are none
}

type Neckline = "natural" | "tapered" | "blocked" | "faded";
type Top = "shorter" | "as_pictured" | "longer";

const NECKLINES: Record<Neckline, { name: string; note: string }> = {
  natural: { name: "Natural", note: "left natural, just cleaned up" },
  tapered: { name: "Tapered", note: "tapered short into the nape" },
  blocked: { name: "Blocked", note: "squared off straight across" },
  faded: { name: "Faded", note: "faded with the sides, all the way round" },
};
const TOPS: Record<Top, { name: string; note: string | null }> = {
  shorter: { name: "Shorter", note: "a little shorter than the spec" },
  as_pictured: { name: "As pictured", note: null },
  longer: { name: "Longer", note: "a little longer than the spec" },
};
const KINDS: Record<SideOption["kind"], string> = {
  scissor: "Scissor",
  even: "Same all over",
  taper: "Taper",
  fade: "Fade",
  undercut: "Undercut",
};
const LEVELS: Record<NonNullable<SideOption["level"]>, string> = {
  low: "Low",
  mid: "Mid",
  high: "High",
  drop: "Drop",
  burst: "Burst",
};

function sidesOf(rec: StyleRecommendation): SideOption[] {
  // A server older than this page sends none: the recommended sides alone.
  if (rec.side_options?.length) return rec.side_options;
  const notes = rec.barber_notes.sides;
  return [
    {
      id: rec.sides_id,
      name: rec.sides,
      kind: "scissor",
      level: null,
      weeks_between_cuts: rec.weeks_between_cuts,
      ask_for: "",
      barber_notes: notes,
      recommended: true,
      why: null,
    },
  ];
}

/**
 * What the back can be with these sides, the first being what we'd suggest. A fade runs all
 * the way round, so its back is faded too: no choice. A burst fade curves around the ear and
 * leaves the back longer: no choice either. A taper can take the back with it, stop at the
 * sides (the back grown out) or square the back off. An undercut's back is cut short, so it
 * can't be grown out. With `fixed`, the back follows from the sides and isn't asked.
 */
export function backFor(side: Pick<SideOption, "kind" | "level">): { options: Neckline[]; fixed?: string } {
  switch (side.kind) {
    case "fade":
      return side.level === "burst"
        ? { options: ["natural"], fixed: "Left longer: a burst fade curves around the ear." }
        : { options: ["faded"], fixed: "Faded all the way round, with the sides." };
    case "taper":
      return { options: ["tapered", "natural", "blocked"] };
    case "undercut":
      return { options: ["tapered", "blocked"] };
    case "scissor":
      return { options: ["natural", "tapered", "blocked"] };
    default:
      return { options: ["tapered", "natural", "blocked"] };
  }
}

/** The back we'd suggest with these sides. */
function necklineFor(side: SideOption): Neckline {
  return backFor(side).options[0];
}

/** The back the client picked, if these sides allow it; else the one we'd suggest. */
function backWith(side: SideOption, neckline: Neckline): Neckline {
  return backFor(side).options.includes(neckline) ? neckline : necklineFor(side);
}

/** A back's name with these sides: a taper's natural back is the back grown out. */
function backName(side: SideOption, neckline: Neckline) {
  return neckline === "natural" && side.kind === "taper" ? "Grown out" : NECKLINES[neckline].name;
}

/** The back for the booking note. */
function backNote(side: SideOption, neckline: Neckline) {
  if (neckline === "natural" && side.kind === "taper")
    return "taper on the sides only; back left grown out, cleaned up";
  if (neckline === "natural" && side.kind === "fade") return "left longer (burst fade around the ear)";
  return NECKLINES[neckline].note;
}

/** What to say about the back, in the client's words to the barber; a fade's goes without saying. */
function backAsk(side: SideOption, neckline: Neckline) {
  if (backFor(side).fixed) return null;
  if (neckline === "natural") {
    return side.kind === "taper" ? "Taper the sides only, leave the back grown out." : "Leave the neckline natural.";
  }
  if (neckline === "tapered") return side.kind === "taper" ? "Take the taper round the back." : "Taper the neckline.";
  return "Block the neckline.";
}

/** The back in the build's one-line summary; a fade's goes without saying. */
function backSummary(side: SideOption, neckline: Neckline) {
  if (backFor(side).fixed) return null;
  return neckline === "natural" && side.kind === "taper"
    ? "back grown out"
    : `${NECKLINES[neckline].name.toLowerCase()} back`;
}

/** The build we'd suggest: everything recommended. */
export function suggested(rec: StyleRecommendation): Build {
  const side = sidesOf(rec).find((o) => o.recommended) ?? sidesOf(rec)[0];
  const beard = rec.beard_options?.find((b) => b.recommended) ?? null;
  return { sides: side.id, neckline: necklineFor(side), top: "as_pictured", beard: beard?.id ?? null };
}

function chosen(rec: StyleRecommendation, build: Build) {
  const side = sidesOf(rec).find((o) => o.id === build.sides) ?? sidesOf(rec)[0];
  // A server older than this page sends no beard options: the recommended beard, if any.
  const older =
    !rec.beard_options && rec.beard
      ? { name: rec.beard, ask_for: "", barber_notes: rec.barber_notes.beard ?? "" }
      : null;
  const beard = older ?? rec.beard_options?.find((b) => b.id === build.beard && b.id !== "clean") ?? null;
  return { side, beard };
}

export function styleName(rec: StyleRecommendation, build: Build = suggested(rec)) {
  const { side, beard } = chosen(rec, build);
  return [rec.cut, side.name, beard?.name].filter(Boolean).join(" + ");
}

/** The booking note: the build by name, then the barber's spec. */
export function bookingNote(rec: StyleRecommendation, build: Build = suggested(rec)) {
  const { side, beard } = chosen(rec, build);
  const top = TOPS[build.top].note;
  const lines = [
    `Consult pick: ${styleName(rec, build)}`,
    `Top: ${rec.barber_notes.top}${top ? ` (${top})` : ""}`,
    `Sides: ${side.barber_notes}`,
    `Back: ${backNote(side, backWith(side, build.neckline))}`,
  ];
  if (beard) lines.push(`Beard: ${beard.barber_notes}`);
  return lines.join("\n").slice(0, NOTE_LIMIT);
}

/** Principle IDs help the barber, not the client. */
function withoutIds(text: string) {
  return text.replace(/\s*\(P\d+(?:,\s*P\d+)*\)/g, "");
}

function sentence(text: string) {
  const clean = withoutIds(text);
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

type Option<T> = [T, string];

function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
  fromPhoto = false,
}: {
  label: string;
  options: Option<T>[];
  value: T | undefined;
  onChange: (value: T | undefined) => void;
  /** The answer shown came from the photo, not the client. */
  fromPhoto?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">
        {label}
        {fromPhoto && <span> · from your photo</span>}
      </p>
      <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
        {options.map(([key, text]) => (
          <Button
            key={key}
            type="button"
            variant={value === key ? "default" : "outline"}
            aria-pressed={value === key}
            // Tapping the chosen answer again clears it.
            onClick={() => onChange(value === key ? undefined : key)}
          >
            {text}
          </Button>
        ))}
      </div>
    </div>
  );
}

type Thickness = "fine" | "medium" | "thick" | "thinning";

function hairFrom(texture: Hair["texture"], thickness: Thickness | undefined, currentTop?: number): Hair {
  const length = currentTop === undefined ? {} : { current_top_inches: currentTop };
  if (thickness === "thinning") return { texture, thinning: true, ...length };
  return { texture, density: thickness, ...length };
}

/** The answers a photo read gives; anything it couldn't tell stays unanswered. */
function answersFrom(read: HairRead | null) {
  return {
    texture: read?.texture ?? undefined,
    thickness: (read?.thinning ? "thinning" : (read?.density ?? undefined)) as Thickness | undefined,
    // A beard in the photo says they wear one; no beard doesn't say they'd refuse one.
    beard: read?.beard === "short" || read?.beard === "full" ? ("yes" as const) : undefined,
  };
}

function hairSummary(texture: Hair["texture"], thickness: Thickness | undefined) {
  const words = [thickness, texture].filter(Boolean).join(", ");
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)} hair.` : null;
}

function inches(n: number) {
  const whole = Math.round(n * 2) / 2;
  return whole === 1 ? "1 inch" : `${whole} inches`;
}

function growth(months: number | null) {
  if (months === null) return null;
  if (months === 0) return "Ready today";
  return `Grow it out about ${months} ${months === 1 ? "month" : "months"} first`;
}

/** One photo or video of a cut. Videos play muted on a loop, like a reel. */
function Shot({ cut, item, n, className }: { cut: string; item: Media; n?: number; className?: string }) {
  return item.kind === "video" ? (
    <video
      src={item.url}
      poster={item.poster ?? undefined}
      autoPlay
      muted
      loop
      playsInline
      preload="metadata"
      aria-label={mediaLabel(cut, item, n)}
      className={cn("object-cover", className)}
    />
  ) : (
    <img
      src={item.url}
      alt={mediaLabel(cut, item, n)}
      loading="lazy"
      decoding="async"
      // A sketch is the pencil alone: it sits on the site's own card colour.
      className={cn("object-cover", item.kind === "sketch" && "sketch-paper", className)}
    />
  );
}

/** The style's sketch, then the shop's photos and videos. */
function mediaOf(rec: StyleRecommendation): Media[] {
  const shop: Media[] = rec.media?.length
    ? rec.media
    : (rec.photos ?? []).map((url) => ({ kind: "photo" as const, url, poster: null }));
  const sketch = sketchFor(rec.cut_id, rec.cut);
  return sketch ? [{ kind: "sketch", url: sketch.url, poster: null }, ...shop] : shop;
}

/** The shop's photos and videos of a cut, in a row; tap one to see them up close. */
function MediaRow({ cut, media }: { cut: string; media: Media[] }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      <ul
        aria-label={`Photos of ${cut}`}
        className="-mx-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {media.map((m, i) => (
          <li key={m.url} className="w-24 shrink-0">
            <button
              type="button"
              onClick={() => setOpen(i)}
              aria-label={`See ${m.kind === "sketch" ? "the sketch" : `${m.kind} ${i + 1}`} of ${media.length} up close`}
              className="relative block w-full overflow-hidden rounded-xl bg-muted"
            >
              {m.kind === "video" && !m.poster ? (
                <Shot cut={cut} item={m} n={i + 1} className="aspect-[4/5] w-full" />
              ) : (
                <img
                  src={m.kind === "video" ? m.poster! : m.url}
                  alt=""
                  loading="lazy"
                  className={cn("aspect-[4/5] w-full object-cover", m.kind === "sketch" && "sketch-paper")}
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
      {open !== null && <MediaViewer cut={cut} media={media} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Chips for one choice; the recommended one carries a dot. */
function Chips<T extends string>({
  label,
  options,
  value,
  best,
  onChange,
}: {
  label: string;
  options: [T, string][];
  value: T;
  best?: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
        {options.map(([key, text]) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={value === key}
            onClick={() => onChange(key)}
            className={cn(
              "tap flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors",
              value === key ? "border-transparent bg-foreground text-background" : "hover:bg-accent",
            )}
          >
            {text}
            {best === key && (
              <span
                aria-label="recommended"
                className={cn("size-1.5 rounded-full", value === key ? "bg-background" : "bg-[var(--chart)]")}
              />
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Up to two initials: "Warrior cut" is WC. */
function initials(name: string) {
  return name
    .split(/[\s-]+/)
    .filter((w) => /^[A-Za-z0-9]/.test(w))
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
}

/** How long each picture stays on a style's tile before the next fades in. */
export const SLIDE_MS = 3500;

/** What a tile shows of one picture: a video plays only while its tile is picked (its still
 * otherwise; one without a still is left out). */
function tileFrames(media: Media[], picked: boolean): Media[] {
  return media.flatMap((m): Media[] => {
    if (m.kind !== "video" || picked) return [m];
    return m.poster ? [{ kind: "photo", url: m.poster, poster: null }] : [];
  });
}

function prefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * A style's pictures on its tile, fading slowly from one to the next while the tile is on
 * screen (still, on the first, when reduced motion is asked for). `delay` staggers the tiles
 * so they don't all change at once.
 */
function TileSlides({ cut, frames, delay }: { cut: string; frames: Media[]; delay: number }) {
  const [at, setAt] = useState(0);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => setAt(0), [frames.length]);
  useEffect(() => {
    if (frames.length < 2 || prefersReducedMotion()) return;
    let shown = typeof IntersectionObserver === "undefined";
    const watch = shown
      ? null
      : new IntersectionObserver(([entry]) => {
          shown = entry.isIntersecting;
        });
    if (box.current) watch?.observe(box.current);
    let every: ReturnType<typeof setInterval> | undefined;
    const first = setTimeout(() => {
      every = setInterval(() => {
        if (shown && !document.hidden) setAt((n) => (n + 1) % frames.length);
      }, SLIDE_MS);
    }, delay);
    return () => {
      clearTimeout(first);
      clearInterval(every);
      watch?.disconnect();
    };
  }, [frames.length, delay]);
  return (
    <span ref={box} className="absolute inset-0">
      {frames.map((m, i) => (
        <span
          key={m.url}
          aria-hidden={i !== at || undefined}
          className={cn(
            "absolute inset-0 transition-opacity duration-700 ease-in-out",
            i === at ? "opacity-100" : "opacity-0",
          )}
        >
          <Shot cut={cut} item={m} className="h-full w-full" />
        </span>
      ))}
      {frames.length > 1 && (
        <span aria-hidden className="absolute top-2.5 right-2.5 flex gap-1">
          {frames.map((m, i) => (
            <span
              key={m.url}
              className={cn(
                "size-1.5 rounded-full shadow-sm transition-colors duration-700",
                i === at ? "bg-white" : "bg-white/45",
              )}
            />
          ))}
        </span>
      )}
    </span>
  );
}

/** When each part of the styles reveal starts, in ms (reveal.ts). */
const GOAL_AT = (i: number) => 120 + i * 90;
const TILE_AT = (i: number) => 420 + i * 110;
const FILL_AT = (i: number) => TILE_AT(i) + 260;

/** The match's number in the tile's corner, counting up when revealed. */
function MatchPill({
  rec,
  i,
  animate,
  onPhoto,
}: {
  rec: StyleRecommendation;
  i: number;
  animate: boolean;
  onPhoto: boolean;
}) {
  const match = useCountUp(rec.match ?? 0, animate, { delay: FILL_AT(i), duration: 800 });
  return (
    <span
      aria-hidden
      className={cn(
        "absolute top-2 right-2 rounded-full px-1.5 py-0.5 font-mono text-[11.5px] font-medium tabular-nums",
        onPhoto ? "bg-black/75 text-white" : "bg-background/90 text-foreground",
      )}
    >
      {Math.round(match)}%
    </span>
  );
}

/** How well a tile's cut suits, under its name, with a bar that fills when revealed. */
function TileMatch({
  rec,
  i,
  animate,
  onPhoto,
}: {
  rec: StyleRecommendation;
  i: number;
  animate: boolean;
  onPhoto: boolean;
}) {
  if (rec.match === undefined || !rec.fit) return null;
  return (
    <>
      <span className={cn("mt-0.5 block text-[11px]", onPhoto ? "text-white/85" : "text-muted-foreground")}>
        {FIT_WORD[rec.fit]} match
      </span>
      <span
        aria-hidden
        className={cn("mt-1.5 block h-1 overflow-hidden rounded-full", onPhoto ? "bg-white/25" : "bg-foreground/10")}
      >
        <span
          className={cn(
            "block h-full rounded-full",
            onPhoto ? (rec.fit === "great" ? "bg-white" : "bg-white/65") : "bg-[var(--chart)]",
            animate && "reveal-fill",
          )}
          style={{ width: `${rec.match}%`, ...at(FILL_AT(i)) }}
        />
      </span>
    </>
  );
}

/** Step 1: a base to build on, as picture tiles in a row (two and a half show); swipe for more. */
function BaseCards({
  picks,
  at: open,
  onPick,
  animate,
}: {
  picks: StyleRecommendation[];
  at: number;
  onPick: (i: number) => void;
  animate: boolean;
}) {
  return (
    <ul
      aria-label="Styles for you"
      className="-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {picks.map((rec, i) => {
        const frames = tileFrames(mediaOf(rec), i === open);
        const hasPicture = frames.length > 0;
        const tag = i === 0 ? "Top pick" : rec.statement ? "Bold option" : null;
        return (
          <li
            key={rec.cut_id}
            className={cn("w-[calc((100%-1rem)/2.5)] max-w-44 shrink-0 snap-start", animate && "reveal-slide")}
            style={at(TILE_AT(i))}
          >
            <button
              type="button"
              aria-pressed={i === open}
              aria-label={[
                rec.cut,
                tag,
                rec.match !== undefined && rec.fit && `${FIT_WORD[rec.fit]} match, ${rec.match}%`,
              ]
                .filter(Boolean)
                .join(", ")}
              onClick={() => onPick(i)}
              className={cn(
                "relative block aspect-[4/5] w-full overflow-hidden rounded-2xl text-left ring-offset-2 ring-offset-background transition-shadow",
                i === open && "ring-2 ring-foreground",
                hasPicture ? "bg-muted" : "bg-[color-mix(in_oklab,var(--chart)_16%,var(--card))]",
              )}
            >
              {hasPicture ? (
                <>
                  <TileSlides cut={rec.cut} frames={frames} delay={i * 900} />
                  <span
                    aria-hidden
                    className="absolute inset-x-0 bottom-0 h-3/5 bg-gradient-to-t from-black/80 via-black/35 to-transparent"
                  />
                </>
              ) : (
                <span
                  aria-hidden
                  className="absolute top-9 left-2.5 text-4xl leading-none font-light tracking-tight text-[var(--chart)]"
                >
                  {initials(rec.cut)}
                </span>
              )}
              {rec.match !== undefined && rec.fit && (
                <MatchPill rec={rec} i={i} animate={animate} onPhoto={hasPicture} />
              )}
              {tag && (
                <span
                  aria-hidden
                  className="absolute top-2 left-2 rounded-full bg-background/90 px-2 py-0.5 text-[10px] font-medium text-foreground"
                >
                  {tag}
                </span>
              )}
              <span aria-hidden className="absolute inset-x-2.5 bottom-2.5">
                <span
                  className={cn(
                    "block text-[15px] leading-tight font-semibold tracking-tight",
                    hasPicture ? "text-white" : "text-foreground",
                  )}
                >
                  {rec.cut}
                </span>
                {rec.match === undefined && !hasPicture && (
                  <span className="mt-0.5 block text-[10.5px] text-muted-foreground">No photo yet</span>
                )}
                <TileMatch rec={rec} i={i} animate={animate} onPhoto={hasPicture} />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** What the face asks of a haircut, as chips that pop in one after another. */
function AsksFor({ shape, asks, animate }: { shape: string; asks: Ask[]; animate: boolean }) {
  if (!asks.length)
    return (
      <p className={cn("text-sm text-muted-foreground", animate && "reveal-rise")} style={at(GOAL_AT(0))}>
        Your {shape} face suits most styles, so these are ranked on your hair and how easy they are to keep.
      </p>
    );
  return (
    <section aria-labelledby="asks-heading" className="space-y-1.5">
      <h3 id="asks-heading" className="text-xs font-medium text-muted-foreground">
        Your {shape} face asks for
      </h3>
      <ul className="flex flex-wrap gap-1.5">
        {asks.map((ask, i) => (
          <li
            key={ask.dimension}
            className={cn(
              "inline-flex h-7 items-center rounded-full bg-muted px-3 text-[12.5px]",
              animate && "reveal-pop",
            )}
            style={at(GOAL_AT(i))}
          >
            {ask.label}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Step 2: build the chosen base: sides, neckline, top, beard. */
function Builder({
  rec,
  onBook,
  onGallery,
}: {
  rec: StyleRecommendation;
  onBook: (pick: StylePick) => void;
  onGallery?: (cutId: string) => void;
}) {
  const [build, setBuild] = useState<Build>(() => suggested(rec));
  const set = (changes: Partial<Build>) => setBuild((b) => ({ ...b, ...changes }));
  const options = sidesOf(rec);
  const best = suggested(rec);
  const { side, beard } = chosen(rec, build);
  const bestSide = options.find((o) => o.recommended);
  const kinds = [...new Set(options.map((o) => o.kind))];
  const levels = options.filter((o) => o.kind === side.kind && o.level);
  const back = backFor(side);
  const neckline = backWith(side, build.neckline);
  const media = mediaOf(rec);

  /** New sides keep the client's back if it still goes with them (see backFor). */
  function pickSides(next: SideOption) {
    set({ sides: next.id, neckline: backWith(next, build.neckline) });
  }

  function pickKind(kind: SideOption["kind"]) {
    if (kind === side.kind) return;
    const next =
      options.find((o) => o.kind === kind && o.recommended) ??
      options.find((o) => o.kind === kind && o.level === "mid") ??
      options.find((o) => o.kind === kind)!;
    pickSides(next);
  }

  return (
    <section aria-label={`Build your ${rec.cut}`} className="rise-in space-y-3.5 rounded-[20px] border bg-card p-4">
      <div>
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-xl leading-tight font-semibold tracking-tight">{rec.cut}</h3>
          {rec.fit && rec.match !== undefined && (
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold",
                rec.fit === "great" || rec.fit === "good"
                  ? "bg-success/15 text-success-foreground"
                  : "bg-muted text-foreground",
              )}
            >
              {(rec.fit === "great" || rec.fit === "good") && (
                <Check aria-hidden className="size-3 text-success" strokeWidth={3} />
              )}
              {VERDICT[rec.fit]} · <span className="tabular-nums">{rec.match}%</span>
            </span>
          )}
        </div>
        {rec.reasons[0] && <p className="mt-0.5 text-sm text-muted-foreground">{sentence(rec.reasons[0].text)}</p>}
        <p className="mt-1.5 text-sm font-medium">
          {[side.name, backSummary(side, neckline), beard?.name].filter(Boolean).join(", ")}
        </p>
        <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <span className="flex items-center gap-1.5">
            <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            Every {side.weeks_between_cuts} weeks
          </span>
          {rec.months_to_grow ? (
            <span className="flex items-center gap-1.5">
              <Sprout className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              {growth(rec.months_to_grow)}
            </span>
          ) : null}
        </p>
      </div>
      {media.length > 0 && <MediaRow cut={rec.cut} media={media} />}

      {kinds.length > 1 && (
        <Chips
          label="Sides"
          options={kinds.map((k) => [k, KINDS[k]])}
          value={side.kind}
          best={bestSide?.kind}
          onChange={pickKind}
        />
      )}
      {levels.length > 1 && (
        <Chips
          label={`${KINDS[side.kind]} starts`}
          options={levels.map((o) => [o.id, LEVELS[o.level!]])}
          value={side.id}
          best={bestSide?.id}
          onChange={(id) => pickSides(options.find((o) => o.id === id)!)}
        />
      )}
      {bestSide?.why && (
        <p className="-mt-1 text-xs text-muted-foreground">
          <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full bg-[var(--chart)] align-middle" />
          {bestSide.name}: {withoutIds(bestSide.why)}
        </p>
      )}
      {back.fixed ? (
        <div className="space-y-0.5">
          <p className="text-xs text-muted-foreground">Back</p>
          <p className="text-sm">{back.fixed}</p>
        </div>
      ) : (
        <Chips
          label="Back"
          options={back.options.map((n) => [n, backName(side, n)])}
          value={neckline}
          best={necklineFor(side)}
          onChange={(n) => set({ neckline: n })}
        />
      )}
      <Chips
        label="Top"
        options={(Object.keys(TOPS) as Top[]).map((t) => [t, TOPS[t].name])}
        value={build.top}
        best="as_pictured"
        onChange={(top) => set({ top })}
      />
      {rec.beard_options && rec.beard_options.length > 0 && (
        <Chips
          label="Beard"
          options={rec.beard_options.map((b) => [b.id, b.name])}
          value={build.beard ?? "clean"}
          best={best.beard ?? undefined}
          onChange={(id) => set({ beard: id })}
        />
      )}
      {rec.cautions.length > 0 && (
        <p className="text-sm text-muted-foreground">Heads up: {rec.cautions.map(withoutIds).join("; ")}.</p>
      )}
      <details className="group text-sm">
        <summary className="cursor-pointer list-none text-muted-foreground pointer-coarse:py-2">
          <Scissors className="mr-1.5 inline size-3.5" aria-hidden />
          What to tell the barber
        </summary>
        <p className="mt-2 leading-relaxed">
          “
          {[
            rec.cut_ask_for ? [rec.cut_ask_for, side.ask_for].filter(Boolean).join(" ") : rec.ask_for,
            backAsk(side, neckline),
            rec.cut_ask_for ? beard?.ask_for : null,
          ]
            .filter(Boolean)
            .join(" ")}
          ”
        </p>
      </details>
      <Button
        className="w-full"
        onClick={() => onBook({ style: styleName(rec, build), note: bookingNote(rec, build) })}
      >
        <CalendarDays />
        Book this cut
      </Button>
      {/* The other way in: the style's page in the gallery, with the shop's photos and which faces it suits. */}
      {onGallery && media.length > 0 && (
        <Button variant="ghost" className="-mt-2 w-full" onClick={() => onGallery(rec.cut_id)}>
          <Images />
          See it in the Gallery
        </Button>
      )}
    </section>
  );
}

export function StylePicks({
  face,
  profile,
  hairRead = null,
  hair = null,
  onHair,
  onBook,
  onGallery,
}: {
  face: FaceProfileRequest;
  profile: FaceProfile;
  /** What the photo showed, if it was read; it pre-fills the hair answers. */
  hairRead?: HairRead | null;
  /** The client's own answers from earlier, which win over the photo. */
  hair?: Hair | null;
  /** Called with the hair answers whenever they change, so other tabs can use them. */
  onHair?: (hair: Hair) => void;
  onBook: (pick: StylePick) => void;
  onGallery?: (cutId: string) => void;
}) {
  const [fromPhoto] = useState(() => answersFrom(hairRead));
  const [texture, setTexture] = useState<Hair["texture"]>(() => (hair ? hair.texture : fromPhoto.texture));
  const [thickness, setThickness] = useState<Thickness | undefined>(() =>
    hair ? (hair.thinning ? "thinning" : hair.density) : fromPhoto.thickness,
  );
  const currentTop = hairRead?.top_length_inches ?? undefined;
  const [jaw, setJaw] = useState<StylePreferences["jaw"]>();
  const [editing, setEditing] = useState(!hairRead);
  const [look, setLook] = useState<StylePreferences["look"]>();
  const [picks, setPicks] = useState<StyleRecommendation[] | null>(null);
  const [asks, setAsks] = useState<Ask[]>([]);
  // The first picks for this scan arrive in sequence; re-ranking after an answer doesn't replay it.
  const { animate, skip } = useReveal(profile, "styles");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(0);
  const [retry, setRetry] = useState(0);

  const angularJaw = profile.regions.jaw_line === "angular";
  const reportHair = useRef(onHair);
  reportHair.current = onHair;

  // Every answer re-ranks straight away; a slower earlier answer never overwrites a newer one.
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError(null);
    const answers = hairFrom(texture, thickness, currentTop);
    reportHair.current?.(answers);
    getPicks(face, answers, {
      beard: fromPhoto.beard ?? "maybe",
      jaw: angularJaw ? jaw : undefined,
      look,
    })
      .then((next) => {
        if (!current) return;
        setPicks(next.picks);
        setAsks(next.asks_for);
        setOpen(0);
      })
      .catch((err) => current && setError(messageOf(err)))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [face, texture, thickness, currentTop, fromPhoto.beard, jaw, angularJaw, look, retry]);

  return (
    // A tap anywhere finishes the reveal (reveal.ts).
    <section className="space-y-4" aria-labelledby="styles-heading" onPointerDown={animate ? skip : undefined}>
      <div>
        <h2 id="styles-heading" className="text-lg font-semibold">
          Styles for you
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">Matched to your face. Pick a base, then make it yours.</p>
      </div>

      <div className="rounded-2xl border px-3 py-2.5 text-sm">
        <div className="flex items-start gap-3">
          <Camera className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1">
            {hairSummary(texture, thickness) ?? "Tell us about your hair for better picks."}
            {currentTop !== undefined && (
              <span className="text-muted-foreground"> About {inches(currentTop)} on top now.</span>
            )}
          </p>
          <button
            type="button"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
            className="shrink-0 text-muted-foreground underline underline-offset-4 pointer-coarse:py-1"
          >
            {editing ? "Done" : "Change"}
          </button>
        </div>
        {editing && (
          <div className="mt-3 space-y-3">
            <Choice
              label="Hair type"
              fromPhoto={texture !== undefined && texture === fromPhoto.texture}
              value={texture}
              onChange={setTexture}
              options={[
                ["straight", "Straight"],
                ["wavy", "Wavy"],
                ["curly", "Curly"],
                ["coily", "Coily"],
              ]}
            />
            <Choice
              label="Thickness"
              fromPhoto={thickness !== undefined && thickness === fromPhoto.thickness}
              value={thickness}
              onChange={setThickness}
              options={[
                ["fine", "Fine"],
                ["medium", "Medium"],
                ["thick", "Thick"],
                ["thinning", "Thinning"],
              ]}
            />
            <Choice
              label="Your look"
              value={look}
              onChange={setLook}
              options={[
                ["classic", "Classic"],
                ["bold", "Something bold"],
              ]}
            />
            {angularJaw && (
              <Choice
                label="Your jaw"
                value={jaw}
                onChange={setJaw}
                options={[
                  ["soften", "Soften it"],
                  ["emphasize", "Show it off"],
                ]}
              />
            )}
          </div>
        )}
      </div>

      {error && (
        <Notice
          action={
            <Button variant="outline" size="sm" onClick={() => setRetry((n) => n + 1)}>
              Try again
            </Button>
          }
        >
          {error}
        </Notice>
      )}

      {!picks && loading && <Loading>Finding styles for you…</Loading>}

      {picks && picks.length > 0 && (
        <div className={cn("space-y-3 transition-opacity", loading && "opacity-60")} aria-busy={loading}>
          <AsksFor shape={profile.shapes[0]?.shape ?? ""} asks={asks} animate={animate} />
          <h3 className="pt-1 text-xs font-medium text-muted-foreground">Your top {picks.length}</h3>
          <BaseCards picks={picks} at={Math.min(open, picks.length - 1)} onPick={setOpen} animate={animate} />
          <Builder
            key={picks[Math.min(open, picks.length - 1)].cut_id}
            rec={picks[Math.min(open, picks.length - 1)]}
            onBook={onBook}
            onGallery={onGallery}
          />
        </div>
      )}
    </section>
  );
}
