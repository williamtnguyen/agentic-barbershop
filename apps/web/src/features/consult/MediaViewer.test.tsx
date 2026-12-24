import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MediaViewer } from "./MediaViewer";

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

  it("names the cut instead of counting when there's one", () => {
    render(<MediaViewer cut="Crew cut" media={MEDIA.slice(0, 1)} start={0} onClose={() => {}} />);
    expect(screen.getByRole("dialog")).toHaveTextContent("Crew cut");
    expect(screen.queryByText(/of 1/)).toBeNull();
  });
});
