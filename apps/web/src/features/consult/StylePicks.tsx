import { CalendarDays, ChevronDown, Clock, Scissors } from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { messageOf, Notice } from "@/features/booking/shared";
import {
  type FaceProfile,
  type FaceProfileRequest,
  getStyles,
  type Hair,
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
}: {
  label: string;
  options: Option<T>[];
  value: T | undefined;
  onChange: (value: T | undefined) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">{label}</p>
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

function hairFrom(texture: Hair["texture"], thickness: Thickness | undefined): Hair {
  if (thickness === "thinning") return { texture, thinning: true };
  return { texture, density: thickness };
}

function StyleCard({ rec, top, onBook }: { rec: StyleRecommendation; top: boolean; onBook: () => void }) {
  return (
    <article className="space-y-4 rounded-xl border bg-card p-4" aria-label={rec.cut}>
      <div className="flex items-center justify-between gap-3">
        {top ? <Badge variant="secondary">Top pick</Badge> : <span />}
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <Clock className="size-3.5" aria-hidden />
          Every {rec.weeks_between_cuts} weeks
        </span>
      </div>
      <div>
        <h3 className="text-2xl leading-tight font-semibold tracking-tight">{rec.cut}</h3>
        <p className="mt-1 text-muted-foreground">{[rec.sides, rec.beard].filter(Boolean).join(" · ")}</p>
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
      <details className="group border-t pt-3">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm text-muted-foreground pointer-coarse:min-h-11">
          <Scissors className="size-4" aria-hidden />
          Barber notes
          <ChevronDown className="ml-auto size-4 transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <dl className="mt-2 space-y-1.5 text-sm text-muted-foreground">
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
      </details>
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
  onBook,
}: {
  face: FaceProfileRequest;
  profile: FaceProfile;
  onBook: (pick: StylePick) => void;
}) {
  const [texture, setTexture] = useState<Hair["texture"]>();
  const [thickness, setThickness] = useState<Thickness>();
  const [maintenance, setMaintenance] = useState<StylePreferences["maintenance"]>();
  const [beard, setBeard] = useState<StylePreferences["beard"]>();
  const [jaw, setJaw] = useState<StylePreferences["jaw"]>();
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
    getStyles(face, hairFrom(texture, thickness), { maintenance, beard, jaw: angularJaw ? jaw : undefined })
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
  }, [face, texture, thickness, maintenance, beard, jaw, angularJaw, retry]);

  return (
    <section className="space-y-5" aria-labelledby="styles-heading">
      <div>
        <h2 id="styles-heading" className="text-lg font-semibold">
          Styles for you
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">Tell us about your hair and the picks update. All optional.</p>
      </div>

      <div className="space-y-3">
        <Choice
          label="Hair type"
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

      {!picks && loading && <p className="text-sm text-muted-foreground">Finding styles…</p>}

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
                  className="flex w-full items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-left hover:bg-accent pointer-coarse:min-h-14"
                >
                  <span className="min-w-0">
                    <span className="block text-lg leading-tight font-semibold">{rec.cut}</span>
                    <span className="block truncate text-sm text-muted-foreground">
                      {[rec.sides, rec.beard].filter(Boolean).join(" · ")} · every {rec.weeks_between_cuts} weeks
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
