import type { Plugin } from "vite";

/** Change this whenever the wording below changes. */
export const LEGAL_UPDATED = "December 2, 2026";

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

interface Shop {
  name: string;
  email: string;
  phone: string;
  address: string;
}

function shopFrom(env: Record<string, string | undefined>): Shop {
  return {
    name: env.VITE_BUSINESS_NAME || "The Barbershop",
    email: env.VITE_BRAND_EMAIL || "",
    phone: env.VITE_BRAND_PHONE || "",
    address: env.VITE_BRAND_ADDRESS || "",
  };
}

/** How to reach the shop, from whatever contact details are configured. */
function contact(shop: Shop) {
  const ways = [
    shop.email && `email <a href="mailto:${escapeHtml(shop.email)}">${escapeHtml(shop.email)}</a>`,
    shop.phone && `call or text ${escapeHtml(shop.phone)}`,
  ].filter(Boolean);
  return ways.length ? ways.join(" or ") : "message us through the chat on our booking page";
}

const TEXTS = `
<h2>Text messages</h2>
<p>To confirm a booking, we text a one-time code to the mobile number you give us, so nobody can book with a number that isn't theirs. You asked for it by booking, and it's the only text you get unless you opt in below.</p>
<p>If a day you want is full, you can join its waitlist the same way, confirming your number with a code. We then text you once if a spot opens that day; the first to book it gets it. Booking that day, or the day passing, takes you off.</p>
<p>When you book, you can tick <strong>Text me updates and reminders</strong>. It's optional, never ticked for you, and you can book without it.</p>
<p>If you tick it, we text the mobile number you gave us about your appointments only:</p>
<ul>
  <li>a confirmation when you book, move or cancel;</li>
  <li>a reminder before your appointment;</li>
  <li>replies when you text us, and answers to requests you make (such as a custom time);</li>
  <li>a reminder the day after, with how to pay, if your appointment isn't marked paid.</li>
</ul>
<p>No marketing. Expect about 2 to 6 texts per appointment. Message and data rates may apply.</p>
<p>Reply <strong>STOP</strong> to any text to stop them, and <strong>START</strong> to get them again. Reply <strong>HELP</strong> for help. Carriers aren't liable for delayed or undelivered messages.</p>
`;

function page(shop: Shop, title: string, body: string) {
  const name = escapeHtml(shop.name);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title} · ${name}</title>
<style>
  :root { color-scheme: light dark; --fg: #0a0a0a; --muted: #6b6b6b; --line: #e6e6e6; --bg: #fff; }
  @media (prefers-color-scheme: dark) { :root { --fg: #f2f2f2; --muted: #a3a3a3; --line: #2a2a2a; --bg: #0a0a0a; } }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 38rem; margin: 0 auto; padding: 40px 16px 64px; }
  .back { color: var(--muted); font-size: 14px; text-decoration: none; }
  h1 { font-weight: 300; font-size: 34px; line-height: 1.1; letter-spacing: -0.03em; margin: 24px 0 4px; }
  .updated { color: var(--muted); font-size: 14px; margin: 0 0 32px; }
  h2 { font-size: 17px; font-weight: 600; margin: 36px 0 8px; padding-top: 16px; border-top: 1px solid var(--line); }
  ul { padding-left: 1.2em; }
  a { color: inherit; }
</style>
</head>
<body>
<main>
<a class="back" href="/">← ${name}</a>
<h1>${title}</h1>
<p class="updated">Last updated ${LEGAL_UPDATED}</p>
${body}
</main>
</body>
</html>
`;
}

export function privacyPage(env: Record<string, string | undefined>) {
  const shop = shopFrom(env);
  const name = escapeHtml(shop.name);
  return page(
    shop,
    "Privacy policy",
    `
<p>${name} uses this site to take bookings, answer questions and suggest haircuts. This page says what we collect, why, and who else handles it.</p>

<h2>What we collect</h2>
<ul>
  <li><strong>Booking details:</strong> your name, mobile number, the service and time you pick, and any note for the barber.</li>
  <li><strong>Chat messages:</strong> what you write to the chat, used to answer you. We don't save chat transcripts.</li>
  <li><strong>Style consultation:</strong> face measurements are worked out on your own device from the camera; the video never leaves it. At the end, one photo is sent to an AI model to read your hair type and length. We don't store or log that photo.</li>
  <li><strong>Payments:</strong> handled by Square. We never see your full card number.</li>
  <li><strong>Visits:</strong> signing in to see your visits keeps a sign-in on your device for 30 days, until you sign out. Your visits are read from Square each time; we don't keep a copy.</li>
  <li><strong>Leaderboard:</strong> the Visits page ranks our clients by visits, how long they've been coming and their streak, showing first name and last initial. To be left off, sign in to Visits and turn off "Show me on the leaderboard", or ask us.</li>
  <li><strong>Photos of our cuts:</strong> with your OK, we may show a photo of your haircut as an example of that style in the consultation. The consultation photo above is never used for this. Ask us and we'll take yours down.</li>
</ul>

<h2>How we use it</h2>
<p>To book, change and remind you of appointments, to answer your messages, and to run the shop. We don't sell your information or use it for advertising.</p>

<h2>Who else handles it</h2>
<ul>
  <li><strong>Square</strong> keeps our bookings, client records and payments.</li>
  <li><strong>Amazon Web Services</strong> hosts this site, runs the AI that answers chats and reads consultation photos, and sends our text messages.</li>
  <li><strong>Cloudflare Turnstile</strong> checks that a person, not a bot, is booking or chatting. It looks at signals from your browser, not your bookings.</li>
</ul>
<p>They handle it only to provide these services to us.</p>
${TEXTS}
<p>We don't share your mobile number, or your agreement to get texts, with anyone for their marketing. Text opt-in data and consent are never shared with third parties, except the provider that delivers our texts.</p>

<h2>Keeping and deleting</h2>
<p>Bookings and client records stay in Square as our business records. To see, correct or delete what we have about you, ${contact(shop)}.</p>

<h2>Children</h2>
<p>This site isn't meant for children under 13, and we don't knowingly collect their information.</p>

<h2>Changes</h2>
<p>If this policy changes, we'll update this page and the date at the top.</p>

<p>Questions? ${contact(shop).replace(/^./, (c) => c.toUpperCase())}.${shop.address ? ` ${name}, ${escapeHtml(shop.address)}.` : ""}</p>
<p><a href="/terms.html">Terms</a></p>
`,
  );
}

export function termsPage(env: Record<string, string | undefined>) {
  const shop = shopFrom(env);
  const name = escapeHtml(shop.name);
  return page(
    shop,
    "Terms",
    `
<p>These terms cover booking with ${name} through this site, our chat, and our text messages.</p>

<h2>Bookings</h2>
<p>Times shown are open when you look and are confirmed when you book. Keep your booking reference: with your mobile number it lets you change or cancel online. Prices are listed with each service and paid at the shop, or afterwards in the way our payment reminder gives.</p>

<h2>Chat and style suggestions</h2>
<p>The chat and the style consultation are run by AI. Suggestions are a starting point to talk through with your barber, not a promise of a result. If something the chat says doesn't match your booking confirmation, the confirmation is right.</p>
${TEXTS}
<h2>Your information</h2>
<p>See our <a href="/privacy.html">privacy policy</a>.</p>

<h2>Contact</h2>
<p>For help with a booking or our texts, ${contact(shop)}.</p>
`,
  );
}

/**
 * Serves /privacy.html and /terms.html: plain pages carriers and texting providers can
 * read without running the app, with the shop's details from VITE_* settings.
 */
export function legalPages(env: Record<string, string | undefined>): Plugin {
  const pages: Record<string, () => string> = {
    "privacy.html": () => privacyPage(env),
    "terms.html": () => termsPage(env),
  };
  return {
    name: "legal-pages",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const render = pages[(req.url ?? "").split("?")[0].replace(/^\//, "")];
        if (!render) return next();
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end(render());
      });
    },
    generateBundle() {
      for (const [fileName, render] of Object.entries(pages)) {
        this.emitFile({ type: "asset", fileName, source: render() });
      }
    },
  };
}
