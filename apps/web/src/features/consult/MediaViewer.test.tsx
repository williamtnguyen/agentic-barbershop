import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { config } from "@/config";

import { CLOSE_MS, MediaViewer, TALLEST } from "./MediaViewer";

const MEDIA = [
  { kind: "photo" as const, url: "/a.jpg", poster: null },
  { kind: "photo" as const, url: "/b.jpg", poster: null },
];

function swipe(dx: number, dy: number) {
  const viewer = screen.getByRole("dialog");
  fireEvent.touchStart(viewer, { touches: [{ clientX: 100, clientY: 100 }] });
  fireEvent.touchMove(viewer, { touches: [{ clientX: 100 + dx / 2, clientY: 100 + dy / 2 }] });
  fireEvent.touchMove(viewer, { touches: [{ clientX: 100 + dx, clientY: 100 + dy }] });
  fireEvent.touchEnd(viewer, { touches: [] });
}

describe("MediaViewer", () => {
  it("closes on a swipe down, but not on a short one or a sideways one", () => {
    const onClose = vi.fn();
    render(<MediaViewer cut="Crew cut" media={MEDIA} start={0} onClose={onClose} />);
    expect(screen.getByText("1 of 2")).toBeInTheDocument();
    swipe(0, 40);
    swipe(200, 120);
    expect(onClose).not.toHaveBeenCalled();
    swipe(10, 160);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on a tap outside the picture, not on the picture", async () => {
    const onClose = vi.fn();
    render(<MediaViewer cut="Crew cut" media={MEDIA} start={0} onClose={onClose} />);
    fireEvent.click(screen.getByAltText("Crew cut at the shop, photo 1"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("dialog"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("zooms back out before closing, when motion is welcome", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    try {
      const onClose = vi.fn();
      render(<MediaViewer cut="Crew cut" media={MEDIA} start={0} onClose={onClose} />);
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      fireEvent.click(screen.getByRole("button", { name: "Close" })); // a second tap changes nothing
      expect(screen.getByRole("dialog")).toHaveClass("animate-out");
      expect(onClose).not.toHaveBeenCalled();
      vi.advanceTimersByTime(CLOSE_MS);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("crops a picture taller than 3:4 to 3:4, keeping the middle", () => {
    render(<MediaViewer cut="Quiff" media={MEDIA} start={0} onClose={() => {}} />);
    const [reel, post] = screen.getAllByRole("img");
    Object.defineProperties(reel, { naturalWidth: { value: 1080 }, naturalHeight: { value: 1920 } });
    Object.defineProperties(post, { naturalWidth: { value: 1080 }, naturalHeight: { value: 1440 } });
    fireEvent.load(reel);
    fireEvent.load(post);
    expect(TALLEST).toBe(4 / 3);
    expect(reel.style.aspectRatio).toBe("3 / 4");
    expect(reel).toHaveClass("object-cover"); // the middle, cropped top and bottom
    expect(post.style.aspectRatio).toBe(""); // 3:4 already: shown whole
  });

  it("shows the shop, the cut and which photo this is", () => {
    render(<MediaViewer cut="Crew cut" media={MEDIA} start={1} onClose={() => {}} />);
    const viewer = screen.getByRole("dialog");
    expect(viewer).toHaveTextContent(config.businessName);
    expect(screen.getByRole("heading", { name: "Crew cut" })).toBeInTheDocument();
    expect(screen.getByText("2 of 2")).toBeInTheDocument();
  });

  it("names the cut instead of counting when there's one", () => {
    render(<MediaViewer cut="Crew cut" media={MEDIA.slice(0, 1)} start={0} onClose={() => {}} />);
    expect(screen.getByRole("dialog")).toHaveTextContent("Crew cut");
    expect(screen.queryByText(/of 1/)).toBeNull();
  });
});
