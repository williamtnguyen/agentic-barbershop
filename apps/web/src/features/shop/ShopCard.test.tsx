import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NOTES } from "./notes";
import { NOTE_EVERY_MS, ShopCard } from "./ShopCard";

const shownNote = () => NOTES.find((n) => screen.queryByText(n));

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
