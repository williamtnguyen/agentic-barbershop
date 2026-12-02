import { act, render } from "@testing-library/react";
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
});
