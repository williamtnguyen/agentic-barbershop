import type { HairRead, SideOption, StyleRecommendation } from "@/lib/api";

function side(id: string, weeks: number, recommended = false, why: string | null = null): SideOption {
  const [level, kind] = id.includes("_") ? id.split("_") : [null, id];
  const name = level ? `${level.charAt(0).toUpperCase()}${level.slice(1)} ${kind}` : kind;
  return {
    id,
    name,
    kind: kind as SideOption["kind"],
    level: level as SideOption["level"],
    weeks_between_cuts: weeks,
    ask_for: `${name} please.`,
    barber_notes: `${name} spec.`,
    recommended,
    why,
  };
}

export const FRENCH_CROP: StyleRecommendation = {
  cut_id: "french_crop",
  cut: "French crop",
  sides_id: "low_fade",
  sides: "Low fade",
  beard_id: null,
  beard: null,
  score: 1.2,
  weeks_between_cuts: 3,
  months_to_grow: 0,
  ask_for: "Short textured top pushed forward to a blunt, straight fringe. Fade to skin just above the ears.",
  cut_ask_for: "Short textured top pushed forward to a blunt, straight fringe.",
  barber_notes: {
    top: '1–2", point-cut, pushed forward to a blunt fringe at mid-forehead.',
    sides: 'Skin from ½" above the ears, blended #1–#2 up to #3 (⅜") below the parietal ridge.',
    beard: null,
  },
  reasons: [{ principle: "P10", text: "bringing hair forward softens a higher or receding hairline" }],
  cautions: [],
  photos: [],
  side_options: [
    {
      ...side("low_fade", 3, true, "close sides keep a shorter face from reading wide"),
      barber_notes: 'Skin from ½" above the ears, blended #1–#2 up to #3 (⅜") below the parietal ridge.',
    },
    side("mid_fade", 3),
    side("high_fade", 2),
    side("low_taper", 5),
    side("mid_taper", 4),
    side("undercut", 3),
  ],
  beard_options: [],
};

export const POMPADOUR: StyleRecommendation = {
  cut_id: "pompadour",
  cut: "Pompadour",
  sides_id: "high_fade",
  sides: "High fade",
  beard_id: "full",
  beard: "Full beard",
  score: 0.9,
  weeks_between_cuts: 2,
  months_to_grow: 4,
  ask_for: "Lots of height swept up and back from the front. Fade to skin starting high, near the top of the head.",
  cut_ask_for: "Lots of height swept up and back from the front.",
  barber_notes: {
    top: 'Front 4–6" graduating to 2" at the crown.',
    sides: "Skin up to just below the parietal ridge, blended tight through #1–#2 into the top.",
    beard: '1–2" at the chin, sides kept to ½–¾".',
  },
  reasons: [{ principle: "P4", text: "your face is on the short side, so height lengthens it" }],
  cautions: ["needs thicker hair to hold its shape (P11)"],
  photos: [],
  side_options: [
    {
      ...side("high_fade", 2, true),
      barber_notes: "Skin up to just below the parietal ridge, blended tight through #1–#2 into the top.",
    },
    side("mid_fade", 3),
    side("low_taper", 5),
  ],
  beard_options: [
    { id: "clean", name: "No beard", ask_for: "Clean shave.", barber_notes: "Clean shave.", recommended: false },
    { id: "stubble", name: "Stubble", ask_for: "Stubble.", barber_notes: "3–5 mm.", recommended: false },
    {
      id: "full",
      name: "Full beard",
      ask_for: "Fuller beard.",
      barber_notes: '1–2" at the chin, sides kept to ½–¾".',
      recommended: true,
    },
  ],
};

export const STYLES = [FRENCH_CROP, POMPADOUR];

export const HAIR_READ: HairRead = {
  texture: "wavy",
  density: "thick",
  thinning: false,
  top_length_inches: 2,
  beard: "short",
  note: "Thick, natural wave with plenty to work with on top.",
};
