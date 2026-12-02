/**
 * Keeps the app the size of what's actually visible. On phones, the on-screen keyboard
 * covers the page without resizing it (iOS Safari), so the browser scrolls the page to
 * show the text box and the header slides away. Sizing the app to the visual viewport
 * keeps the header and text box in place above the keyboard.
 *
 * Sets on <html>: --app-height and --app-top (the visible area), and data-keyboard="open"
 * while a keyboard takes up the bottom of the screen.
 */

/** Anything taller than this missing from the bottom is a keyboard, not browser chrome. */
const KEYBOARD_MIN_PX = 150;

export function trackVisualViewport(win: Window = window): () => void {
  const vv = win.visualViewport;
  if (!vv) return () => {};
  const root = win.document.documentElement;

  const update = () => {
    root.style.setProperty("--app-height", `${vv.height}px`);
    root.style.setProperty("--app-top", `${vv.offsetTop}px`);
    const keyboard = win.innerHeight - vv.height > KEYBOARD_MIN_PX;
    if (keyboard) root.dataset.keyboard = "open";
    else delete root.dataset.keyboard;
  };
  update();
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  return () => {
    vv.removeEventListener("resize", update);
    vv.removeEventListener("scroll", update);
  };
}
