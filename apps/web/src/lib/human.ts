/**
 * The bot check (Cloudflare Turnstile). Before the first chat message, booking, booking
 * code, waitlist sign-up or photo read, the browser solves Turnstile, which is invisible
 * for almost everyone and shows a checkbox only when unsure, and trades the token at
 * POST /human for a 30-minute pass the API checks (services/agent/.../human.py).
 *
 * Off without VITE_TURNSTILE_SITE_KEY, and when the server says no pass is needed.
 */
import { config } from "@/config";

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
export const HUMAN_HEADER = "X-Human-Pass";
const FAILED = "Couldn't confirm you're a person. Reload the page and try again.";
const MARGIN_MS = 60_000; // trade for a new pass a minute before it runs out

interface Turnstile {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  remove(id: string): void;
}

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

export class HumanCheckError extends Error {}

let current: { value: string | null; expires: number } | null = null;
let pending: Promise<string | null> | null = null;
let loading: Promise<Turnstile> | null = null;

/** A pass for the protected endpoints, or null when no check is needed. `fresh` forgets the last one. */
export function humanPass(fresh = false): Promise<string | null> {
  if (!config.turnstileSiteKey) return Promise.resolve(null);
  if (fresh) current = null;
  if (current && current.expires - MARGIN_MS > Date.now()) return Promise.resolve(current.value);
  pending ??= obtain().finally(() => {
    pending = null;
  });
  return pending;
}

/** Forget any pass (tests, or after the server refuses one). */
export function resetHumanPass() {
  current = null;
  pending = null;
}

async function obtain(): Promise<string | null> {
  const token = await solve();
  let response: Response;
  try {
    response = await fetch(`${config.apiBaseUrl}/human`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
  } catch {
    throw new HumanCheckError("Couldn't reach the shop. Check your connection and try again.");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new HumanCheckError(typeof body.detail === "string" ? body.detail : FAILED);
  const seconds = typeof body.expires_in === "number" ? body.expires_in : 1800;
  current = { value: body.required ? body.pass : null, expires: Date.now() + seconds * 1000 };
  return current.value;
}

function load(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new HumanCheckError(FAILED)));
    script.onerror = () => {
      loading = null;
      reject(new HumanCheckError(FAILED));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/** Solve Turnstile once. The box sits above the page and only shows if Cloudflare asks to click. */
async function solve(): Promise<string> {
  const turnstile = await load();
  let box = document.getElementById("human-check");
  if (!box) {
    box = document.createElement("div");
    box.id = "human-check";
    box.style.cssText =
      "position:fixed;left:50%;bottom:calc(16px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:60";
    document.body.appendChild(box);
  }
  const el = box;
  return new Promise<string>((resolve, reject) => {
    const id = turnstile.render(el, {
      sitekey: config.turnstileSiteKey,
      appearance: "interaction-only",
      callback: (token: string) => {
        resolve(token);
        setTimeout(() => turnstile.remove(id), 0);
      },
      "error-callback": () => {
        reject(new HumanCheckError(FAILED));
        setTimeout(() => turnstile.remove(id), 0);
      },
    });
  });
}
