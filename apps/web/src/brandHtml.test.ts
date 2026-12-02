import { describe, expect, it } from "vitest";

import { brandHtml } from "../brand-html";

const html = '<title>__BRAND_NAME__</title><div data-palette="__BRAND_PALETTE__">__BRAND_NAME__</div>';

function render(env: Record<string, string | undefined>) {
  const transform = brandHtml(env).transformIndexHtml as (html: string) => string;
  return transform(html);
}

describe("brandHtml", () => {
  it("puts the shop's name and palette into the page", () => {
    expect(render({ VITE_BUSINESS_NAME: "Fade Studio", VITE_BRAND_PALETTE: "matcha" })).toBe(
      '<title>Fade Studio</title><div data-palette="matcha">Fade Studio</div>',
    );
  });

  it("falls back to the defaults, and escapes the name", () => {
    expect(render({ VITE_BUSINESS_NAME: "<b>Cuts & Co</b>", VITE_BRAND_PALETTE: "neon" })).toBe(
      '<title>&lt;b&gt;Cuts &amp; Co&lt;/b&gt;</title><div data-palette="rotate">&lt;b&gt;Cuts &amp; Co&lt;/b&gt;</div>',
    );
    expect(render({})).toContain("The Barbershop");
  });
});
