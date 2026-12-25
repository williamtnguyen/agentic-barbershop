import { describe, expect, it } from "vitest";

import { drawingFor, portraitOf } from "./styleArt";
import tones from "./styleArt.json";

describe("drawingFor", () => {
  it("matches a built-in style by its id, whatever it's called now", () => {
    expect(drawingFor("quiff", "Quiff")?.key).toBe("quiff");
    expect(drawingFor("edgar", "The Edgar special")?.key).toBe("edgar");
    expect(drawingFor("comb_over", "Comb over")?.key).toBe("side_part"); // the same cut
    expect(drawingFor("mohawk", "Mohawk")?.key).toBe("faux_hawk");
    expect(drawingFor("french_crop", "French crop")?.key).toBe("textured_crop");
  });

  it("leaves a built-in style without a drawing alone, rather than showing another cut", () => {
    expect(drawingFor("flat_top", "Flat top")).toBeNull();
    expect(drawingFor("afro", "Curly afro")).toBeNull();
  });

  it("matches the owner's own styles by the words they were added with, or their name", () => {
    expect(drawingFor("custom_70_30_split", "70/30 split")?.key).toBe("split_70_30");
    expect(drawingFor("custom_60_40_split", "Soft part")?.key).toBe("split_60_40"); // renamed
    expect(drawingFor("custom_soft_part", "6:4 split")?.key).toBe("split_60_40");
    expect(drawingFor("custom_korean_7_3", "Korean 7:3")?.key).toBe("split_70_30");
    expect(drawingFor("custom_curtain_bangs", "Curtain bangs")?.key).toBe("curtains");
    expect(drawingFor("custom_low_crop", "Low crop")).toBeNull();
  });

  it("gives three portraits, one per skin tone", () => {
    const d = drawingFor("quiff", "Quiff")!;
    expect(d.urls).toEqual([0, 1, 2].map((i) => `/style-art/quiff-${i}.svg`));
    expect(d.lightness).toEqual(tones.quiff);
  });
});

describe("portraitOf", () => {
  const d = { key: "x", urls: ["a", "b", "c"], lightness: [80, 55, 35] };

  it("picks the portrait whose skin is closest to the client's", () => {
    expect(portraitOf(d, 78)).toBe("a");
    expect(portraitOf(d, 60)).toBe("b");
    expect(portraitOf(d, 20)).toBe("c");
  });

  it("shows the first when the client's skin isn't known", () => {
    expect(portraitOf(d)).toBe("a");
    expect(portraitOf(d, null)).toBe("a");
  });
});
