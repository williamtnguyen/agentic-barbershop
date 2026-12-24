import { CalendarDays, Camera, Clock, Scissors, Sprout } from "lucide-react";
import { useEffect, useState } from "react";

import { Loading } from "@/components/loading";
import { Button } from "@/components/ui/button";
import { messageOf, Notice } from "@/features/booking/shared";
import {
  type FaceProfile,
  type FaceProfileRequest,
  getStyles,
  type Hair,
  type HairRead,
  type StylePreferences,
  type SideOption,
  type StyleRecommendation,
} from "@/lib/api";
import { cn } from "@/lib/utils";

/** What the Book tab needs from a pick: a name to show and the note for the barber. */
export interface StylePick {
  style: string;
  note: string;
}

const NOTE_LIMIT = 500; // the booking note's limit

/** What the client built on a base: sides, neckline, top length and beard. */
export interface Build {
  sides: string; // a side option's id
  neckline: Neckline;
  top: Top;
  beard: string | null; // a beard option's id; null when there are none
}

type Neckline = "natural" | "tapered" | "blocked";
type Top = "shorter" | "as_pictured" | "longer";

const NECKLINES: Record<Neckline, { name: string; note: string }> = {
  natural: { name: "Natural", note: "left natural, just cleaned up" },
  tapered: { name: "Tapered", note: "tapered short into the nape" },
  blocked: { name: "Blocked", note: "squared off straight across" },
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

/** A neckline to go with the sides: natural with scissor-cut sides, tapered otherwise. */
function necklineFor(side: SideOption): Neckline {
  return side.kind === "scissor" ? "natural" : "tapered";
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
    `Neckline: ${NECKLINES[build.neckline].note}`,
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

type Media = NonNullable<StyleRecommendation["media"]>[number];

/** One photo or video of a cut. Videos play muted on a loop, like a reel. */
function Shot({ cut, item, n, className }: { cut: string; item: Media; n?: number; className?: string }) {
  const label = `${cut} cut at the shop`;
  return item.kind === "video" ? (
    <video
      src={item.url}
      poster={item.poster ?? undefined}
      autoPlay
      muted
      loop
      playsInline
      preload="metadata"
      aria-label={n ? `${label}, video ${n}` : `${label}, video`}
      className={cn("object-cover", className)}
    />
  ) : (
    <img
      src={item.url}
      alt={n ? `${label}, photo ${n}` : label}
      loading="lazy"
      className={cn("object-cover", className)}
    />
  );
}

function mediaOf(rec: StyleRecommendation): Media[] {
  if (rec.media?.length) return rec.media;
  return (rec.photos ?? []).map((url) => ({ kind: "photo" as const, url, poster: null }));
}

/** The shop's other photos and videos of a cut (the card shows the first), in a row. */
function MoreMedia({ cut, media }: { cut: string; media: Media[] }) {
  return (
    <ul
      aria-label={`More of ${cut}`}
      className="-mx-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {media.map((m, i) => (
        <li key={m.url} className="w-20 shrink-0">
          <Shot cut={cut} item={m} n={i + 2} className="aspect-[4/5] w-full rounded-xl bg-muted" />
        </li>
      ))}
    </ul>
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

/** A card's picture: the first photo, or the first video playing while its card is picked
 * (its still otherwise). With none yet, a tile in the page's colour with the cut's initials. */
function CardPicture({ rec, playing }: { rec: StyleRecommendation; playing: boolean }) {
  const first = mediaOf(rec)[0];
  const frame = "aspect-[4/5] h-full w-full";
  if (first?.kind === "video" && playing) return <Shot cut={rec.cut} item={first} className={frame} />;
  const still = first?.kind === "video" ? first.poster : first?.url;
  if (still) return <Shot cut={rec.cut} item={{ kind: "photo", url: still, poster: null }} className={frame} />;
  return (
    <span
      className={cn(
        frame,
        "relative flex flex-col justify-between bg-[color-mix(in_oklab,var(--chart)_14%,transparent)] p-3",
      )}
    >
      <span aria-hidden className="text-5xl leading-none font-light tracking-tight text-[var(--chart)]">
        {initials(rec.cut)}
      </span>
      <span className="text-[11px] text-muted-foreground">No photo yet</span>
    </span>
  );
}

/** Step 1: a base to build on, as cards in a row (words left, picture right); swipe for more. */
function BaseCards({ picks, at, onPick }: { picks: StyleRecommendation[]; at: number; onPick: (i: number) => void }) {
  return (
    <ul
      aria-label="Styles for you"
      className="-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {picks.map((rec, i) => (
        <li key={rec.cut_id} className="w-[86%] max-w-sm shrink-0 snap-start">
          <button
            type="button"
            aria-pressed={i === at}
            onClick={() => onPick(i)}
            className={cn(
              "grid w-full grid-cols-2 overflow-hidden rounded-2xl border bg-card text-left transition-shadow",
              i === at && "border-foreground ring-1 ring-foreground",
            )}
          >
            <span className="flex min-w-0 flex-col p-3">
              {i === 0 && <span className="mb-1.5 text-[11px] font-medium text-[var(--chart)]">Top pick</span>}
              <span className="text-lg leading-tight font-semibold tracking-tight">{rec.cut}</span>
              {rec.reasons[0] && (
                <span className="mt-1 line-clamp-4 text-xs leading-snug text-muted-foreground">
                  {sentence(rec.reasons[0].text)}
                </span>
              )}
            </span>
            <CardPicture rec={rec} playing={i === at} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Step 2: build the chosen base: sides, neckline, top, beard. */
function Builder({ rec, onBook }: { rec: StyleRecommendation; onBook: (pick: StylePick) => void }) {
  const [build, setBuild] = useState<Build>(() => suggested(rec));
  const set = (changes: Partial<Build>) => setBuild((b) => ({ ...b, ...changes }));
  const options = sidesOf(rec);
  const best = suggested(rec);
  const { side, beard } = chosen(rec, build);
  const bestSide = options.find((o) => o.recommended);
  const kinds = [...new Set(options.map((o) => o.kind))];
  const levels = options.filter((o) => o.kind === side.kind && o.level);
  const more = mediaOf(rec).slice(1);

  function pickKind(kind: SideOption["kind"]) {
    if (kind === side.kind) return;
    const next =
      options.find((o) => o.kind === kind && o.recommended) ??
      options.find((o) => o.kind === kind && o.level === "mid") ??
      options.find((o) => o.kind === kind)!;
    set({ sides: next.id, neckline: necklineFor(next) });
  }

  return (
    <section aria-label={`Build your ${rec.cut}`} className="rise-in space-y-3.5 rounded-[20px] border bg-card p-4">
      <div>
        <h3 className="text-xl leading-tight font-semibold tracking-tight">{rec.cut}</h3>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {[side.name, `${NECKLINES[build.neckline].name.toLowerCase()} neckline`, beard?.name]
            .filter(Boolean)
            .join(", ")}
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
      {more.length > 0 && <MoreMedia cut={rec.cut} media={more} />}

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
          onChange={(id) => set({ sides: id })}
        />
      )}
      {bestSide?.why && (
        <p className="-mt-1 text-xs text-muted-foreground">
          <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full bg-[var(--chart)] align-middle" />
          {bestSide.name}: {withoutIds(bestSide.why)}
        </p>
      )}
      <Chips
        label="Neckline"
        options={(Object.keys(NECKLINES) as Neckline[]).map((n) => [n, NECKLINES[n].name])}
        value={build.neckline}
        best={necklineFor(side)}
        onChange={(neckline) => set({ neckline })}
      />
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
          “{rec.cut_ask_for ? [rec.cut_ask_for, side.ask_for, beard?.ask_for].filter(Boolean).join(" ") : rec.ask_for}”
        </p>
      </details>
      <Button
        className="w-full"
        onClick={() => onBook({ style: styleName(rec, build), note: bookingNote(rec, build) })}
      >
        <CalendarDays />
        Book this cut
      </Button>
    </section>
  );
}

export function StylePicks({
  face,
  profile,
  hairRead = null,
  onBook,
}: {
  face: FaceProfileRequest;
  profile: FaceProfile;
  /** What the photo showed, if it was read; it pre-fills the hair answers. */
  hairRead?: HairRead | null;
  onBook: (pick: StylePick) => void;
}) {
  const [fromPhoto] = useState(() => answersFrom(hairRead));
  const [texture, setTexture] = useState<Hair["texture"]>(fromPhoto.texture);
  const [thickness, setThickness] = useState<Thickness | undefined>(fromPhoto.thickness);
  const currentTop = hairRead?.top_length_inches ?? undefined;
  const [jaw, setJaw] = useState<StylePreferences["jaw"]>();
  const [editing, setEditing] = useState(!hairRead);
  const [look, setLook] = useState<StylePreferences["look"]>();
  const [picks, setPicks] = useState<StyleRecommendation[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(0);
  const [retry, setRetry] = useState(0);

  const angularJaw = profile.regions.jaw_line === "angular";

  // Every answer re-ranks straight away; a slower earlier answer never overwrites a newer one.
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError(null);
    getStyles(face, hairFrom(texture, thickness, currentTop), {
      beard: fromPhoto.beard ?? "maybe",
      jaw: angularJaw ? jaw : undefined,
      look,
    })
      .then((next) => {
        if (!current) return;
        setPicks(next);
        setOpen(0);
      })
      .catch((err) => current && setError(messageOf(err)))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [face, texture, thickness, currentTop, fromPhoto.beard, jaw, angularJaw, look, retry]);

  return (
    <section className="space-y-4" aria-labelledby="styles-heading">
      <div>
        <h2 id="styles-heading" className="text-lg font-semibold">
          Styles for you
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">Pick a base, then make it yours.</p>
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
          <BaseCards picks={picks} at={Math.min(open, picks.length - 1)} onPick={setOpen} />
          <Builder
            key={picks[Math.min(open, picks.length - 1)].cut_id}
            rec={picks[Math.min(open, picks.length - 1)]}
            onBook={onBook}
          />
        </div>
      )}
    </section>
  );
}
