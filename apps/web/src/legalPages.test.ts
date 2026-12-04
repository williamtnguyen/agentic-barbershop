import { describe, expect, it } from "vitest";

import { privacyPage, termsPage } from "../legal-pages";

const SHOP = {
  VITE_BUSINESS_NAME: "Fade & Co",
  VITE_BRAND_EMAIL: "hi@fade.example",
  VITE_BRAND_PHONE: "(408) 555-0100",
};

describe("legal pages", () => {
  it("name the shop from settings, escaped", () => {
    const html = privacyPage(SHOP);
    expect(html).toContain("<title>Privacy policy · Fade &amp; Co</title>");
    expect(html).not.toContain("Fade & Co");
  });

  it("cover what texting providers check for", () => {
    for (const html of [privacyPage(SHOP), termsPage(SHOP)]) {
      expect(html).toContain("Text me about this appointment");
      expect(html).toContain("Message and data rates may apply");
      expect(html).toMatch(/Reply <strong>STOP<\/strong>/);
      expect(html).toMatch(/<strong>HELP<\/strong>/);
      expect(html).toContain("about 2 to 6 texts per appointment");
    }
    expect(privacyPage(SHOP)).toContain("never shared with third parties");
    expect(termsPage(SHOP)).toContain("we text a one-time code");
  });

  it("give the configured ways to reach the shop", () => {
    expect(termsPage(SHOP)).toContain(
      'email <a href="mailto:hi@fade.example">hi@fade.example</a> or call or text (408) 555-0100',
    );
    expect(termsPage({})).toContain("message us through the chat on our booking page");
    expect(termsPage({})).toContain("The Barbershop");
  });
});
