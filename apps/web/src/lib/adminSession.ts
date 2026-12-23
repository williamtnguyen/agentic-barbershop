import { useEffect, useState } from "react";

import type { AdminSession } from "@/lib/api";

const KEY = "admin-session";

/**
 * The owner's admin session on this device, so going to the shop and back to /admin keeps
 * them signed in, and the shop card can offer the way back. It's a short-lived token (30
 * minutes, admin_api.py), dropped once it runs out. Storage can be missing or blocked; then
 * it lasts as long as the page.
 */
export function loadSession(): AdminSession | null {
  try {
    const raw = localStorage.getItem(KEY);
    const session = raw ? (JSON.parse(raw) as AdminSession) : null;
    if (session && session.expiresAt * 1000 > Date.now()) return session;
    if (raw) localStorage.removeItem(KEY);
    return null;
  } catch {
    return null;
  }
}

export function saveSession(session: AdminSession | null) {
  try {
    if (session) localStorage.setItem(KEY, JSON.stringify(session));
    else localStorage.removeItem(KEY);
  } catch {
    // Private mode or blocked storage: the session just won't survive a reload.
  }
}

/** "1h 42m left", "12m left", "under a minute left". */
export function timeLeft(session: AdminSession, now = Date.now()) {
  const minutes = Math.floor((session.expiresAt * 1000 - now) / 60_000);
  if (minutes < 1) return "under a minute left";
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m left` : `${minutes}m left`;
}

/** The clock, ticking every `ms`, for countdowns. */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}
