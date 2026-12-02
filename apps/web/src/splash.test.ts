import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dismissSplash } from "./splash";

describe("dismissSplash", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16));
    document.body.innerHTML = '<div id="splash"></div><div id="root"></div>';
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("lifts the splash after the app's first frame, then removes it", () => {
    dismissSplash(document, 0);
    const splash = document.getElementById("splash")!;
    expect(splash.classList.contains("done")).toBe(false);
    vi.advanceTimersByTime(40);
    expect(splash.classList.contains("done")).toBe(true);
    splash.dispatchEvent(Object.assign(new Event("transitionend"), { propertyName: "opacity" }));
    expect(document.getElementById("splash")).toBeNull();
  });

  it("removes it anyway if the transition never ends", () => {
    dismissSplash(document, 0);
    vi.advanceTimersByTime(2000);
    expect(document.getElementById("splash")).toBeNull();
  });

  it("holds it until the name has drawn in on the first visit of a session", () => {
    vi.spyOn(performance, "now").mockReturnValue(300);
    dismissSplash(document, 900);
    vi.advanceTimersByTime(500);
    expect(document.getElementById("splash")!.classList.contains("done")).toBe(false);
    vi.advanceTimersByTime(200);
    expect(document.getElementById("splash")!.classList.contains("done")).toBe(true);
  });

  it("does nothing without a splash", () => {
    document.body.innerHTML = "";
    expect(() => dismissSplash()).not.toThrow();
  });
});
