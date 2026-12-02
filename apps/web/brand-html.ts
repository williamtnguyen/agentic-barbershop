import type { Plugin } from "vite";

const PALETTES = ["sky", "sunset", "matcha", "rotate"];

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Puts the brand into index.html, so the splash and page title show the shop's name
 * before any script runs: __BRAND_NAME__ from VITE_BUSINESS_NAME, __BRAND_PALETTE__
 * from VITE_BRAND_PALETTE (same defaults as src/config.ts).
 */
export function brandHtml(env: Record<string, string | undefined>): Plugin {
  const name = escapeHtml(env.VITE_BUSINESS_NAME || "The Barbershop");
  const palette = PALETTES.includes(env.VITE_BRAND_PALETTE ?? "") ? env.VITE_BRAND_PALETTE! : "rotate";
  return {
    name: "brand-html",
    transformIndexHtml: (html) => html.replaceAll("__BRAND_NAME__", name).replaceAll("__BRAND_PALETTE__", palette),
  };
}
