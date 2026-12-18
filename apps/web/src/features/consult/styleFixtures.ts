import type { HairRead, StyleRecommendation } from "@/lib/api";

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
  barber_notes: {
    top: '1–2", point-cut, pushed forward to a blunt fringe at mid-forehead.',
    sides: 'Skin from ½" above the ears, blended #1–#2 up to #3 (⅜") below the parietal ridge.',
    beard: null,
  },
  reasons: [{ principle: "P10", text: "bringing hair forward softens a higher or receding hairline" }],
  cautions: [],
  photos: [],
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
  barber_notes: {
    top: 'Front 4–6" graduating to 2" at the crown.',
    sides: "Skin up to just below the parietal ridge, blended tight through #1–#2 into the top.",
    beard: '1–2" at the chin, sides kept to ½–¾".',
  },
  reasons: [{ principle: "P4", text: "your face is on the short side, so height lengthens it" }],
  cautions: ["needs thicker hair to hold its shape (P11)"],
  photos: [],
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
