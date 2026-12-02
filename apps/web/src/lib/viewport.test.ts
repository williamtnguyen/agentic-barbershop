import { afterEach, describe, expect, it } from "vitest";

import { trackVisualViewport } from "./viewport";

function fakeWindow(innerHeight: number) {
  const listeners: Record<string, () => void> = {};
  const vv = {
    height: innerHeight,
    offsetTop: 0,
    addEventListener: (type: string, fn: () => void) => (listeners[type] = fn),
    removeEventListener: (type: string) => delete listeners[type],
  };
  const win = { innerHeight, visualViewport: vv, document } as unknown as Window;
  return { win, vv, fire: (type: string) => listeners[type]?.(), listeners };
}

describe("trackVisualViewport", () => {
  const root = document.documentElement;
  afterEach(() => {
    root.removeAttribute("style");
    delete root.dataset.keyboard;
  });

  it("sizes the app to the visible area and notices the keyboard", () => {
    const { win, vv, fire } = fakeWindow(800);
    const stop = trackVisualViewport(win);
    expect(root.style.getPropertyValue("--app-height")).toBe("800px");
    expect(root.dataset.keyboard).toBeUndefined();

    // Keyboard opens: the visible area shrinks and Safari scrolls it down a little.
    Object.assign(vv, { height: 460, offsetTop: 40 });
    fire("resize");
    expect(root.style.getPropertyValue("--app-height")).toBe("460px");
    expect(root.style.getPropertyValue("--app-top")).toBe("40px");
    expect(root.dataset.keyboard).toBe("open");

    // A browser toolbar showing isn't a keyboard.
    Object.assign(vv, { height: 744, offsetTop: 0 });
    fire("scroll");
    expect(root.dataset.keyboard).toBeUndefined();
    stop();
  });

  it("stops listening when asked", () => {
    const { win, listeners } = fakeWindow(800);
    trackVisualViewport(win)();
    expect(listeners).toEqual({});
  });
});
