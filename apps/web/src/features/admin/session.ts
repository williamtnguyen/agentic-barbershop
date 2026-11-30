import type { AdminSession } from "@/lib/api";

const KEY = "admin-session";

/** The admin session for this tab only. Storage can be missing or blocked; then it's in memory. */
export function loadSession(): AdminSession | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    const session = raw ? (JSON.parse(raw) as AdminSession) : null;
    return session && session.expiresAt * 1000 > Date.now() ? session : null;
  } catch {
    return null;
  }
}

export function saveSession(session: AdminSession | null) {
  try {
    if (session) sessionStorage.setItem(KEY, JSON.stringify(session));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Private mode or blocked storage: the session just won't survive a reload.
  }
}
