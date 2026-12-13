/** Brand and API settings, from VITE_* variables at build time (apps/web/.env locally). */

export type Palette = "sky" | "sunset" | "matcha" | "rotate";
const PALETTES: Palette[] = ["sky", "sunset", "matcha", "rotate"];

function palette(value: string | undefined): Palette {
  return PALETTES.includes(value as Palette) ? (value as Palette) : "rotate";
}

export const config = {
  businessName: import.meta.env.VITE_BUSINESS_NAME || "The Barbershop",
  /** The small line next to the name: hours, a tagline. */
  brandStatus: import.meta.env.VITE_BRAND_STATUS || "Open for online booking",
  /** The ombre band's colors: one palette, or "rotate" to ease through them all. */
  brandPalette: palette(import.meta.env.VITE_BRAND_PALETTE),
  /** The shop card behind the sheet (pull it down). Each shows only when set. */
  shop: {
    hours: import.meta.env.VITE_BRAND_HOURS || "",
    address: import.meta.env.VITE_BRAND_ADDRESS || "",
    instagram: (import.meta.env.VITE_BRAND_INSTAGRAM || "").replace(/^@/, ""),
    phone: import.meta.env.VITE_BRAND_PHONE || "",
  },
  apiBaseUrl: (import.meta.env.VITE_API_BASE_URL || "/api").replace(/\/$/, ""),
  /** Cloudflare Turnstile's site key: with it, chat and booking first pass a bot check (lib/human.ts). */
  turnstileSiteKey: import.meta.env.VITE_TURNSTILE_SITE_KEY || "",
};
