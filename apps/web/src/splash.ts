/**
 * Lifts the splash (inline in index.html) once the app has drawn its first frame, then
 * removes it.
 *
 * On the first visit in a browser session it stays until the name has finished drawing
 * in (about 0.9 s from page start), so a fast load doesn't just flash it. Later loads in
 * the same session lift it as soon as the app is ready.
 */

const FIRST_VISIT_MS = 900;
const FALLBACK_MS = 1200; // in case transitionend never fires (hidden tab, reduced motion)
const SEEN = "splash-seen";

function firstVisitInSession(): boolean {
  try {
    if (sessionStorage.getItem(SEEN)) return false;
    sessionStorage.setItem(SEEN, "1");
  } catch {
    // Storage blocked: treat every load as a repeat, so nothing waits on it.
    return false;
  }
  return true;
}

export function dismissSplash(
  doc: Document = document,
  minVisibleMs: number = firstVisitInSession() ? FIRST_VISIT_MS : 0,
) {
  const splash = doc.getElementById("splash");
  if (!splash) return;
  const remove = () => splash.remove();
  const lift = () => {
    splash.classList.add("done");
    splash.addEventListener("transitionend", (e) => e.propertyName === "opacity" && remove());
    setTimeout(remove, FALLBACK_MS);
  };
  // Two frames: the first lets React's DOM land, the second has it painted underneath.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => setTimeout(lift, Math.max(0, minVisibleMs - performance.now()))),
  );
}
