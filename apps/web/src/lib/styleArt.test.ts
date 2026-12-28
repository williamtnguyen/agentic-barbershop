import { describe, expect, it } from "vitest";

import { SKETCHED, sketchFor } from "./styleArt";

const ALL = new Set([
  "side_part",
  "split_70_30",
  "split_60_40",
  "curtains",
  "faux_hawk",
  "textured_crop",
  "quiff",
  "edgar",
]);

describe("sketchFor", () => {
  it("matches a built-in style by its id, whatever it's called now", () => {
    expect(sketchFor("quiff", "Quiff", ALL)).toEqual({ key: "quiff", url: "/style-art/quiff.webp" });
    expect(sketchFor("edgar", "The Edgar special", ALL)?.key).toBe("edgar");
    expect(sketchFor("comb_over", "Comb over", ALL)?.key).toBe("side_part"); // the same cut
    expect(sketchFor("mohawk", "Mohawk", ALL)?.key).toBe("faux_hawk");
    expect(sketchFor("french_crop", "French crop", ALL)?.key).toBe("textured_crop");
    expect(sketchFor("textured_fringe", "Textured fringe", ALL)?.key).toBe("textured_crop");
  });

  it("leaves a style without a sketch alone, rather than showing another cut", () => {
    expect(sketchFor("flat_top", "Flat top", ALL)).toBeNull();
    expect(sketchFor("wolf_cut", "Wolf cut", ALL)).toBeNull(); // not sketched yet
  });

  it("matches the owner's own styles by the words they were added with, or their name", () => {
    expect(sketchFor("custom_70_30_split", "70/30 split", ALL)?.key).toBe("split_70_30");
    expect(sketchFor("custom_60_40_split", "Soft part", ALL)?.key).toBe("split_70_30"); // renamed; shares the 70/30's
    expect(sketchFor("custom_soft_part", "6:4 split", ALL)?.key).toBe("split_70_30");
    expect(sketchFor("custom_korean_7_3", "Korean 7:3", ALL)?.key).toBe("split_70_30");
    expect(sketchFor("custom_curtain_bangs", "Curtain bangs", ALL)?.key).toBe("curtains");
    expect(sketchFor("custom_low_crop", "Low crop", ALL)).toBeNull();
  });

  it("has the 70/30 split, which the 60/40 shares", () => {
    expect(sketchFor("custom_70_30", "70/30 split")).toEqual({
      key: "split_70_30",
      url: "/style-art/split_70_30.webp",
    });
    expect(sketchFor("custom_60_40", "60/40 split")?.key).toBe("split_70_30");
  });

  it("has the mullet and two-block, by id or by the owner's own name for them", () => {
    expect(sketchFor("mullet", "Modern mullet")).toEqual({ key: "mullet", url: "/style-art/mullet.webp" });
    expect(sketchFor("two_block", "Two-block")?.key).toBe("two_block");
    expect(sketchFor("custom_burst_mullet", "Burst fade mullet")?.key).toBe("mullet");
    expect(sketchFor("custom_korean_2_block", "Korean 2 block")?.key).toBe("two_block");
    expect(sketchFor("custom_choppy_fringe", "Textured fringe", ALL)?.key).toBe("textured_crop");
  });

  it("uses the textured crop's sketch for a textured fringe and a French crop too", () => {
    for (const [id, name] of [
      ["textured_crop", "Textured crop"],
      ["textured_fringe", "Textured fringe"],
      ["french_crop", "French crop"],
    ])
      expect(sketchFor(id, name)).toEqual({ key: "textured_crop", url: "/style-art/textured_crop.webp" });
  });

  it("uses the side part's sketch for a comb over, the same cut", () => {
    expect(sketchFor("comb_over", "Comb over")).toEqual({ key: "side_part", url: "/style-art/side_part.webp" });
    expect(sketchFor("side_part", "Classic side part")?.key).toBe("side_part");
  });

  it("has a file for every sketch it lists", async () => {
    const { readdirSync } = await import("node:fs");
    const files = new Set(readdirSync("public/style-art")); // tests run from apps/web
    for (const key of SKETCHED) expect(files).toContain(`${key}.webp`);
  });
});
