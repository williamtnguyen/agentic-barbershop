import type { VisitsSession } from "@/lib/api";

const KEY = "visits-session";

/** The Visits sign-in on this device, kept 30 days. Storage can be missing or blocked. */
export function loadVisitsSession(): VisitsSession | null {
  try {
    const raw = localStorage.getItem(KEY);
    const session = raw ? (JSON.parse(raw) as VisitsSession) : null;
    return session && session.expiresAt * 1000 > Date.now() ? session : null;
  } catch {
    return null;
  }
}

export function saveVisitsSession(session: VisitsSession | null) {
  try {
    if (session) localStorage.setItem(KEY, JSON.stringify(session));
    else localStorage.removeItem(KEY);
  } catch {
    // Private mode or blocked storage: the sign-in just won't survive a reload.
  }
}

/**
 * A sign-in link from the shop (/visits#signin=<token>): the session it holds, saved, and the
 * token taken out of the address bar. The token is "<phone>.<expires>.<signature>".
 */
export function takeLinkSession(): VisitsSession | null {
  const { hash, pathname, search } = window.location;
  if (!hash.startsWith("#signin=")) return null;
  window.history.replaceState(window.history.state, "", pathname + search);
  const token = decodeURIComponent(hash.slice("#signin=".length));
  const [phone, expires] = token.split(".");
  const expiresAt = Number(expires);
  if (!phone || !expiresAt || expiresAt * 1000 <= Date.now()) return null;
  const session = { token, phone, expiresAt };
  saveVisitsSession(session);
  return session;
}
