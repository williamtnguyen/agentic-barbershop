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

  it("is light unless dark is chosen, and keeps the choice on this device", () => {
    document.head.insertAdjacentHTML("beforeend", '<meta name="theme-color" content="#f8f8f9">');
    const bar = () => document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content;
    render(<ShopCard open />);
    const root = document.documentElement;
    expect(screen.getAllByRole("radio").map((r) => r.textContent)).toEqual(["", ""]); // icons only
    expect(screen.getByRole("radio", { name: "Light" })).toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(root.dataset.theme).toBe("dark");
    expect(localStorage.getItem("theme")).toBe("dark");
    expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
    expect(bar()).toBe("#09090b");

    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(root.dataset.theme).toBeUndefined();
    expect(localStorage.getItem("theme")).toBe("light");
    expect(bar()).toBe("#f8f8f9");
  });

  it("opens on dark when it was chosen before", () => {
    localStorage.setItem("theme", "dark");
    render(<ShopCard open={false} />);
    expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
    localStorage.clear();
  });
});
