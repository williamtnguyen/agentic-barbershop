import { describe, expect, it, vi } from "vitest";

import { hapticTick } from "./haptics";

describe("hapticTick", () => {
  it("vibrates briefly where the browser can", () => {
    const vibrate = vi.fn(() => true);
    const win = { navigator: { vibrate }, document } as unknown as Window;
    hapticTick(win);
    expect(vibrate).toHaveBeenCalledWith(10);
  });

  it("otherwise toggles a hidden native switch (iOS), and cleans up", () => {
    const win = { navigator: {}, document } as unknown as Window;
    const clicks: boolean[] = [];
    document.addEventListener("click", (e) => clicks.push((e.target as Element).tagName === "LABEL"), { once: true });
    hapticTick(win);
    expect(clicks).toEqual([true]);
    expect(document.querySelector("input[switch]")).toBeNull();
  });
});
