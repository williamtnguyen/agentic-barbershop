import { CalendarDays, Camera, ChevronDown, Clock, Scissors, Sprout } from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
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
  type StyleRecommendation,
} from "@/lib/api";
import { cn } from "@/lib/utils";

/** What the Book tab needs from a pick: a name to show and the note for the barber. */
export interface StylePick {
  style: string;
  note: string;
}

const NOTE_LIMIT = 500; // the booking note's limit

export function styleName(rec: StyleRecommendation) {
  return [rec.cut, rec.sides, rec.beard].filter(Boolean).join(" + ");
}

/** The booking note: the pick by name, then the barber's spec. */
export function bookingNote(rec: StyleRecommendation) {
  const n = rec.barber_notes;
  const lines = [`Consult pick: ${styleName(rec)}`, `Top: ${n.top}`, `Sides: ${n.sides}`];
  if (n.beard) lines.push(`Beard: ${n.beard}`);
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

function inches(n: number) {
  const whole = Math.round(n * 2) / 2;
  return whole === 1 ? "1 inch" : `${whole} inches`;
}

function growth(months: number | null) {
  if (months === null) return null;
  if (months === 0) return "Ready today";
  return `Grow it out about ${months} ${months === 1 ? "month" : "months"} first`;
}

/** One photo at a time in a small frame beside the cut's name; swipe for the rest. */
function PhotoStrip({ cut, photos }: { cut: string; photos: string[] }) {
  const [at, setAt] = useState(0);
  return (
    <div className="relative w-28 shrink-0">
      <ul
        aria-label={`Photos of ${cut}`}
        className="flex snap-x snap-mandatory overflow-x-auto rounded-2xl bg-muted [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
      >
        {photos.map((url, i) => (
          <li key={url} className="w-full shrink-0 snap-center">
            <img
              src={url}
              alt={`${cut} cut at the shop, photo ${i + 1}`}
              loading="lazy"
              className="aspect-[4/5] w-full object-cover"
            />
          </li>
        ))}
      </ul>
      {photos.length > 1 && (
        <span
          aria-hidden
          className="pointer-events-none absolute right-1.5 bottom-1.5 rounded-full bg-black/55 px-1.5 py-0.5 text-[11px] font-medium text-white tabular-nums"
        >
          {Math.min(at, photos.length - 1) + 1}/{photos.length}
        </span>
      )}
    </div>
  );
}

function StyleCard({ rec, top, onBook }: { rec: StyleRecommendation; top: boolean; onBook: () => void }) {
  // Missing only from a server older than this page (mid-deploy, say): no photos, not a crash.
  const photos = rec.photos ?? [];
  return (
    <article className="rise-in space-y-4 rounded-[20px] border bg-card p-4" aria-label={rec.cut}>
      <div className="flex items-center justify-between gap-3">
        {top ? <Badge variant="secondary">Top pick</Badge> : <span />}
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <Clock className="size-3.5" aria-hidden />
          Every {rec.weeks_between_cuts} weeks
        </span>
      </div>
      <div className="flex items-start gap-3">
        {/* The shop's own photos of the cut, beside its name. None yet: no gap, no placeholder. */}
        {photos.length > 0 && <PhotoStrip cut={rec.cut} photos={photos} />}
        <div className="min-w-0 flex-1">
          <h3 className="text-2xl leading-tight font-semibold tracking-tight">{rec.cut}</h3>
          <p className="mt-1 text-muted-foreground">{[rec.sides, rec.beard].filter(Boolean).join(" · ")}</p>
          {growth(rec.months_to_grow) && (
            <p className="mt-2 flex items-center gap-1.5 text-sm">
              <Sprout className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              {growth(rec.months_to_grow)}
            </p>
          )}
        </div>
      </div>
      <div>
        <p className="text-xs text-muted-foreground">Ask for</p>
        <p className="mt-0.5 text-sm leading-relaxed">“{rec.ask_for}”</p>
      </div>
      {rec.reasons.length > 0 && (
        <div>
          <p className="text-xs text-muted-foreground">Why it suits you</p>
          <ul className="mt-0.5 space-y-0.5 text-sm leading-relaxed">
            {rec.reasons.slice(0, 2).map((r) => (
              <li key={r.text}>{sentence(r.text)}.</li>
            ))}
          </ul>
        </div>
      )}
      {rec.cautions.length > 0 && (
        <p className="text-sm text-muted-foreground">Heads up: {rec.cautions.map(withoutIds).join("; ")}.</p>
      )}
      <div className="border-t pt-3">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Scissors className="size-3.5" aria-hidden />
          Barber notes
        </p>
        <dl className="mt-1.5 space-y-1.5 text-sm text-muted-foreground">
          <div>
            <dt className="inline font-medium text-foreground">Top </dt>
            <dd className="inline">{rec.barber_notes.top}</dd>
          </div>
          <div>
            <dt className="inline font-medium text-foreground">Sides </dt>
            <dd className="inline">{rec.barber_notes.sides}</dd>
          </div>
          {rec.barber_notes.beard && (
            <div>
              <dt className="inline font-medium text-foreground">Beard </dt>
              <dd className="inline">{rec.barber_notes.beard}</dd>
            </div>
          )}
        </dl>
      </div>
      <Button className="w-full" onClick={onBook}>
        <CalendarDays />
        Book this
      </Button>
    </article>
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
  const [maintenance, setMaintenance] = useState<StylePreferences["maintenance"]>();
  const [beard, setBeard] = useState<StylePreferences["beard"]>(fromPhoto.beard);
  const currentTop = hairRead?.top_length_inches ?? undefined;
  const [jaw, setJaw] = useState<StylePreferences["jaw"]>();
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
      maintenance,
      beard,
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
  }, [face, texture, thickness, currentTop, maintenance, beard, jaw, angularJaw, look, retry]);

  return (
    <section className="space-y-5" aria-labelledby="styles-heading">
      <div>
        <h2 id="styles-heading" className="text-lg font-semibold">
          Styles for you
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {hairRead
            ? "We filled in what your photo shows. Change anything that's off and the picks update."
            : "Tell us about your hair and the picks update. All optional."}
        </p>
      </div>

      {hairRead?.note && (
        <div className="flex gap-3 rounded-2xl border bg-muted/40 px-3 py-2.5 text-sm">
          <Camera className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0">
            <p>{hairRead.note}</p>
            {currentTop !== undefined && (
              <p className="mt-1 text-muted-foreground">About {inches(currentTop)} on top now.</p>
            )}
          </div>
        </div>
      )}

      <div className="space-y-3">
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
        <Choice
          label="Time between cuts"
          value={maintenance}
          onChange={setMaintenance}
          options={[
            ["high", "2 weeks"],
            ["medium", "3–4 weeks"],
            ["low", "5+ weeks"],
          ]}
        />
        <Choice
          label="Beard"
          fromPhoto={beard !== undefined && beard === fromPhoto.beard}
          value={beard}
          onChange={setBeard}
          options={[
            ["yes", "Yes"],
            ["maybe", "Open to it"],
            ["no", "No"],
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

      {picks && (
        <ol className={cn("space-y-2 transition-opacity", loading && "opacity-60")} aria-busy={loading}>
          {picks.map((rec, i) => (
            <li key={rec.cut_id}>
              {i === open ? (
                <StyleCard
                  rec={rec}
                  top={i === 0}
                  onBook={() => onBook({ style: styleName(rec), note: bookingNote(rec) })}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setOpen(i)}
                  className="flex w-full items-center justify-between gap-3 rounded-[20px] border bg-card px-4 py-3 text-left transition-transform hover:bg-accent active:scale-[0.99] pointer-coarse:min-h-14"
                >
                  <span className="min-w-0">
                    <span className="block text-lg leading-tight font-semibold">{rec.cut}</span>
                    <span className="block text-sm text-muted-foreground">
                      {[
                        rec.sides,
                        rec.beard,
                        `every ${rec.weeks_between_cuts} weeks`,
                        rec.months_to_grow ? `grow ${rec.months_to_grow} mo first` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
