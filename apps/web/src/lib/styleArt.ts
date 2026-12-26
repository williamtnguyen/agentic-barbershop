import tones from "./styleArt.json";

/**
 * The drawn pictures of the styles (scripts/style_art.py draws them into public/style-art/):
 * three portraits per drawing, each on a different skin tone. A style shows its drawing first,
 * before the shop's own photos, so every style has a picture from the start.
 *
 * A style is matched by its id first, so renaming it keeps its picture; one of the owner's
 * own (its id is made from the name it was added with) is matched by that id's words or its
 * current name.
 */
export interface Drawing {
  /** The drawing's name, e.g. "side_part". */
  key: string;
  /** The three portraits, in the same order as `lightness`. */
  urls: string[];
  /** How light each portrait's skin is: CIE L*, 0 black to 100 white. */
  lightness: number[];
}

const DRAWN = tones as Record<string, number[]>;

/** Built-in styles drawn under another drawing's name: the same cut. */
const SAME_AS: Record<string, string> = {
  comb_over: "side_part",
  mohawk: "faux_hawk",
  french_crop: "textured_crop",
};

/** Words in a style's id or name that say which drawing it is, most specific first. */
const BY_WORDS: [RegExp, string][] = [
  [/\b(70\W*30|7\W*3)\b/, "split_70_30"],
  [/\b(60\W*40|6\W*4)\b/, "split_60_40"],
  [/curtain|middle\W*part|center\W*part/, "curtains"],
  [/comb\W*over|side\W*part/, "side_part"],
  [/faux\W*hawk|fo\W*hawk|mohawk/, "faux_hawk"],
  [/wolf/, "wolf_cut"],
  [/\bmod\b|mop\W*top/, "mod_cut"],
  [/edgar/, "edgar"],
  [/pomp/, "pompadour"],
  [/brush\W*back/, "brush_back"],
  [/quiff/, "quiff"],
  [/warrior/, "warrior_cut"],
  [/textured\W*crop|french\W*crop/, "textured_crop"],
  [/crew/, "crew_cut"],
  [/buzz/, "buzz_cut"],
  [/360|waves/, "waves"],
  [/curl/, "curly_top"],
];

function drawing(key: string): Drawing {
  return { key, urls: [0, 1, 2].map((i) => `/style-art/${key}-${i}.svg`), lightness: DRAWN[key] };
}

/** The drawing for a style, by its id and name; null if none of the drawings is that cut. */
export function drawingFor(id: string, name: string): Drawing | null {
  const key = SAME_AS[id] ?? id;
  if (DRAWN[key]) return drawing(key);
  // Only the owner's own styles are matched by words: a built-in one without a drawing of
  // its own isn't shown as some other cut.
  if (!id.startsWith("custom_")) return null;
  const words = (s: string) => s.toLowerCase().replace(/_/g, " ");
  for (const text of [words(id.replace(/^custom_/, "")), words(name)]) {
    const found = BY_WORDS.find(([pattern]) => pattern.test(text));
    if (found) return drawing(found[1]);
  }
  return null;
}

/**
 * The portrait whose skin is closest to `lightness` (the client's, from the scan photo), or
 * the first when it isn't known.
 */
export function portraitOf(d: Drawing, lightness: number | null = null): string {
  if (lightness === null) return d.urls[0];
  let best = 0;
  d.lightness.forEach((l, i) => {
    if (Math.abs(l - lightness) < Math.abs(d.lightness[best] - lightness)) best = i;
  });
  return d.urls[best];
}
