import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NOTE_EVERY_MS, ShopCard } from "./ShopCard";

/** The current note, as screen readers get it (the reel may also hold the last one mid-spin). */
const shownNote = () => document.querySelector(".sr-only")?.textContent;

describe("ShopCard", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("rotates the note while open, and stops when closed", () => {
    const { rerender } = render(<ShopCard open={false} />);
    const first = shownNote();
    act(() => vi.advanceTimersByTime(NOTE_EVERY_MS * 2));
    expect(shownNote()).toBe(first); // closed: no rotation

    rerender(<ShopCard open />);
    act(() => vi.advanceTimersByTime(NOTE_EVERY_MS));
    const second = shownNote();
    expect(second).not.toBe(first);
    act(() => vi.advanceTimersByTime(NOTE_EVERY_MS));
    expect(shownNote()).not.toBe(second);

    rerender(<ShopCard open={false} />);
    const afterClose = shownNote();
    act(() => vi.advanceTimersByTime(NOTE_EVERY_MS * 2));
    expect(shownNote()).toBe(afterClose);
  });

  it("is light unless dark is chosen; a tap flips it and a swipe sets it", () => {
    document.head.insertAdjacentHTML("beforeend", '<meta name="theme-color" content="#f8f8f9">');
    const bar = () => document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content;
    render(<ShopCard open />);
    const root = document.documentElement;
    const toggle = screen.getByRole("switch", { name: "Dark mode" });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle); // a tap, whichever end
    expect(toggle).toBeChecked();
    expect(root.dataset.theme).toBe("dark");
    expect(localStorage.getItem("theme")).toBe("dark");
    expect(bar()).toBe("#09090b");
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(root.dataset.theme).toBeUndefined();

    const swipe = (from: number, to: number) => {
      fireEvent.pointerDown(toggle, { clientX: from });
      fireEvent.pointerUp(toggle, { clientX: to });
      fireEvent.click(toggle); // the click that follows a swipe doesn't flip it back
    };
    swipe(10, 60);
    expect(toggle).toBeChecked();
    swipe(10, 60); // already dark: stays dark
    expect(toggle).toBeChecked();
    swipe(60, 10);
    expect(toggle).not.toBeChecked();
    expect(localStorage.getItem("theme")).toBe("light");
    expect(bar()).toBe("#f8f8f9");
  });

  it("opens on dark when it was chosen before", () => {
    localStorage.setItem("theme", "dark");
    render(<ShopCard open={false} />);
    expect(screen.getByRole("switch", { name: "Dark mode" })).toBeChecked();
    localStorage.clear();
  });

  it("offers the owner, signed in on this device, the way back to the admin page, and signing out", () => {
    localStorage.setItem("admin-session", JSON.stringify({ token: "tok", expiresAt: Date.now() / 1000 + 90 * 60 }));
    render(<ShopCard open />);
    expect(screen.getByRole("link", { name: /Owner page/ })).toHaveAttribute("href", "/admin");
    expect(screen.getByText("· 1h 30m left")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.queryByRole("link", { name: /Owner page/ })).toBeNull();
    expect(localStorage.getItem("admin-session")).toBeNull();
  });

  it("shows clients nothing about the owner", () => {
    render(<ShopCard open />);
    expect(screen.queryByRole("link", { name: /Owner page/ })).toBeNull();
  });
});
