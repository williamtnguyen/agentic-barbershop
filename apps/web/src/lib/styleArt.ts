/**
 * The pencil sketches of the styles (public/style-art/<key>.webp): one per style, shown
 * first on the consult, before the shop's own photos. A style without a sketch shows just
 * its photos, or its initials.
 *
 * A style is matched by its id first, so renaming it keeps its sketch; one of the owner's
 * own (its id is made from the name it was added with) is matched by that id's words or its
 * current name. Each is the pencil alone, on a see-through background (the paper taken out),
 * shown on the site's own card colour: the `sketch-paper` class. To add one: save it as
 * public/style-art/<key>.webp (640×800, 4:5, the same crop as the others) and add the key to
 * SKETCHED.
 */
export interface Sketch {
  /** The sketch's name, e.g. "quiff". */
  key: string;
  url: string;
}

/** The styles with a sketch so far. */
export const SKETCHED = new Set([
  "brush_back",
  "mod_cut",
  "quiff",
  "curtains",
  "edgar",
  "pompadour",
  "warrior_cut",
  "wolf_cut",
  "side_part",
  "buzz_cut",
  "curly_top",
  "mullet",
  "two_block",
  "textured_crop",
  "split_70_30",
]);

/** Built-in styles sketched under another name: the same cut. */
const SAME_AS: Record<string, string> = {
  comb_over: "side_part",
  mohawk: "faux_hawk",
  french_crop: "textured_crop",
  textured_fringe: "textured_crop",
};

/** Words in a style's id or name that say which sketch it is, most specific first. */
const BY_WORDS: [RegExp, string][] = [
  [/\b(70\W*30|7\W*3)\b/, "split_70_30"],
  [/\b(60\W*40|6\W*4)\b/, "split_70_30"], // close enough to share a sketch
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
  [/mullet/, "mullet"],
  [/\b(two|2)\W*block/, "two_block"],
  [/textured\W*(crop|fringe)|french\W*crop/, "textured_crop"],
  [/crew/, "crew_cut"],
  [/buzz/, "buzz_cut"],
  [/360|waves/, "waves"],
  [/curl/, "curly_top"],
];

function sketch(key: string, sketched: Set<string>): Sketch | null {
  return sketched.has(key) ? { key, url: `/style-art/${key}.webp` } : null;
}

/** The sketch for a style, by its id and name; null if there's none of that cut yet. */
export function sketchFor(id: string, name: string, sketched: Set<string> = SKETCHED): Sketch | null {
  const key = SAME_AS[id] ?? id;
  if (!id.startsWith("custom_")) return sketch(key, sketched);
  // Only the owner's own styles are matched by words: a built-in one without a sketch of its
  // own isn't shown as some other cut.
  if (sketched.has(key)) return sketch(key, sketched);
  const words = (s: string) => s.toLowerCase().replace(/_/g, " ");
  for (const text of [words(id.replace(/^custom_/, "")), words(name)]) {
    const found = BY_WORDS.find(([pattern]) => pattern.test(text));
    if (found) return sketch(found[1], sketched);
  }
  return null;
}
