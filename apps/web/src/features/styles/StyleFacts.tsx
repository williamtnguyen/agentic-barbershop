import { ChevronRight, ScanFace } from "lucide-react";

import type { FaceShape, GalleryStyle, HairTexture, StyleFit } from "@/lib/api";
import { cn } from "@/lib/utils";

/** The face shapes in the order the consult names them, with an outline of each. */
const SHAPES: { shape: FaceShape; name: string; outline: React.ReactNode }[] = [
  { shape: "oval", name: "Oval", outline: <ellipse cx="13" cy="15" rx="9" ry="12.5" /> },
  { shape: "round", name: "Round", outline: <circle cx="13" cy="15" r="11" /> },
  { shape: "square", name: "Square", outline: <rect x="3" y="4" width="20" height="22" rx="5" /> },
  { shape: "oblong", name: "Long", outline: <rect x="5.5" y="2" width="15" height="26" rx="6" /> },
  {
    shape: "heart",
    name: "Heart",
    outline: <path d="M3 9C3 5 7 3 13 3s10 2 10 6c0 7-5 17-10 18.5C8 26 3 16 3 9Z" />,
  },
  { shape: "diamond", name: "Diamond", outline: <path d="M13 2.5 22.5 13 13 27.5 3.5 13Z" /> },
  {
    shape: "triangle",
    name: "Triangle",
    outline: <path d="M8 3.5h10c3 0 5 8.5 5.5 16.5.5 5-4.5 7.5-10.5 7.5S2 25 2.5 20C3 12 5 3.5 8 3.5Z" />,
  },
];

const FIT_WORD: Record<StyleFit, string> = { great: "Great", good: "Good", neutral: "Okay", avoid: "Not ideal" };
const TEXTURES: { texture: HairTexture; name: string }[] = [
  { texture: "straight", name: "Straight" },
  { texture: "wavy", name: "Wavy" },
  { texture: "curly", name: "Curly" },
  { texture: "coily", name: "Coily" },
];

/** 1.5 -> "1½", 3 -> "3". */
function inches(n: number) {
  const whole = Math.floor(n);
  const part = n - whole;
  const frac = part >= 0.75 ? "¾" : part >= 0.5 ? "½" : part >= 0.25 ? "¼" : "";
  return whole ? `${whole}${frac}` : frac || "0";
}

export const onTop = (n: number) => (n <= 0.5 ? "Any length" : `${inches(n)} in or more`);
export const weeks = ([least, most]: [number, number]) =>
  least === most ? `${least} weeks` : `${least}–${most} weeks`;

/**
 * What a style suits and needs, under the roundabout: the face shapes it suits (from the
 * consult's own rules, so the two agree), the hair it holds in, how long the top has to be,
 * whether it needs thick hair and how often it's cut. A nudge to the consult says that a scan
 * makes the ratings personal.
 */
export function StyleFacts({ style, onScan }: { style: GalleryStyle; onScan?: () => void }) {
  const fit = style.fit ?? {};
  const rated = SHAPES.filter((s) => fit[s.shape]);
  const textures = new Set(style.textures ?? []);
  return (
    <section
      key={style.cut_id}
      aria-labelledby="gallery-front"
      className="animate-[facts-in_300ms_ease-out] space-y-3.5 motion-reduce:animate-none"
    >
      <div>
        <h3 id="gallery-front" className="text-2xl font-semibold tracking-tight">
          {style.cut}
        </h3>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          <span className="text-foreground">Ask for:</span> {style.ask_for}
        </p>
      </div>

      {rated.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-medium text-muted-foreground">Face shapes it suits</h4>
          <ul className="grid grid-cols-7 gap-0.5">
            {rated.map(({ shape, name, outline }) => {
              const level = fit[shape]!;
              return (
                <li
                  key={shape}
                  aria-label={`${name}: ${FIT_WORD[level].toLowerCase()}`}
                  className="flex flex-col items-center gap-1 text-center"
                >
                  <svg
                    aria-hidden
                    viewBox="0 0 26 30"
                    className={cn(
                      "h-[26px] w-[22px] stroke-[1.8]",
                      level === "great" && "fill-foreground stroke-foreground",
                      level === "good" && "fill-none stroke-foreground",
                      level === "neutral" && "fill-none stroke-muted-foreground",
                      level === "avoid" && "fill-none stroke-muted-foreground/70 [stroke-dasharray:2.5_2.5]",
                    )}
                  >
                    {outline}
                  </svg>
                  <span className="text-[11px] leading-tight max-[359px]:text-[9.5px] max-[359px]:tracking-tight">
                    {name}
                  </span>
                  <span
                    className={cn(
                      "text-[10px] leading-none",
                      level === "great" || level === "good" ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {FIT_WORD[level]}
                  </span>
                </li>
              );
            })}
          </ul>
          {onScan && (
            <button
              type="button"
              onClick={onScan}
              className="tap flex min-h-11 w-full items-center gap-2 rounded-2xl border border-dashed px-3 text-left text-[13px] font-medium transition-colors outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <ScanFace aria-hidden className="size-[18px] shrink-0" />
              <span className="flex-1">Scan your face to personalise these ratings</span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </button>
          )}
        </div>
      )}

      {textures.size > 0 && (
        <div className="flex items-center gap-2">
          <h4 className="w-9 shrink-0 text-xs font-medium text-muted-foreground">Hair</h4>
          <ul className="flex flex-wrap gap-1.5">
            {TEXTURES.map(({ texture, name }) => {
              const works = textures.has(texture);
              return (
                <li
                  key={texture}
                  aria-label={`${name}: ${works ? "works" : "doesn't hold"}`}
                  className={cn(
                    "rounded-full px-2.5 py-0.5 text-[12.5px]",
                    works ? "bg-foreground text-background" : "border border-dashed text-muted-foreground",
                  )}
                >
                  {name}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <dl className="grid grid-cols-3 gap-2">
        {[
          ["On top", onTop(style.min_top_inches ?? 0)],
          ["Hair density", style.needs_density ? "Thick is best" : "Any"],
          ["Between cuts", weeks(style.weeks_between_cuts ?? [4, 4])],
        ].map(([term, value]) => (
          <div key={term} className="min-w-0 rounded-2xl bg-muted px-2.5 py-2">
            <dt className="text-[11px] text-muted-foreground">{term}</dt>
            <dd className="mt-0.5 text-[13px] font-semibold max-[359px]:text-xs">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
