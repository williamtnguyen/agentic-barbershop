import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LoopVideo } from "./loop-video";

let seen: (visible: boolean) => void = () => {};

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        seen = (visible) => callback([{ isIntersecting: visible } as IntersectionObserverEntry], this as never);
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const video = (c: HTMLElement) => c.querySelector("video")!;

describe("LoopVideo", () => {
  it("carries the muted attribute, not just the property, so iOS lets it start by itself", () => {
    const { container } = render(<LoopVideo src="/v.mp4" poster="/v.jpg" />);
    expect(video(container)).toHaveAttribute("muted");
    expect(video(container).muted).toBe(true);
    expect(video(container)).toHaveAttribute("playsinline");
  });

  it("asks for the first frame when there's no poster, so the phone shows a picture", () => {
    const { container } = render(<LoopVideo src="/v.mov" play="never" />);
    expect(video(container)).toHaveAttribute("src", "/v.mov#t=0.001");
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("keeps the address as it is when there's a poster", () => {
    const { container } = render(<LoopVideo src="/v.mp4" poster="/v.jpg" play="never" />);
    expect(video(container)).toHaveAttribute("src", "/v.mp4");
    expect(video(container)).toHaveAttribute("poster", "/v.jpg");
  });

  it("plays while on screen and pauses off it", () => {
    render(<LoopVideo src="/v.mp4" poster="/v.jpg" />);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    act(() => seen(true));
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    act(() => seen(false));
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  });

  it("plays at once when asked, and says so when the phone won't", async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValue(new Error("NotAllowedError"));
    const blocked = vi.fn();
    render(<LoopVideo src="/v.mp4" poster="/v.jpg" play="now" loop={false} onBlocked={blocked} />);
    await act(async () => {});
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    expect(blocked).toHaveBeenCalled();
  });
});
