import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SlotText } from "./slot-text";

describe("SlotText", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("spins from the old line through fillers to the new one, then settles", () => {
    const { container, rerender } = render(<SlotText text="First" fillers={() => ["Blur A", "Blur B"]} />);
    rerender(<SlotText text="Second" fillers={() => ["Blur A", "Blur B"]} />);
    const reel = container.querySelector(".slot-spin")!;
    expect([...reel.children].map((c) => c.textContent)).toEqual(["First", "Blur A", "Blur B", "Second"]);
    expect((reel as HTMLElement).style.getPropertyValue("--slot-to")).toBe("calc(-3 * var(--slot-line))");

    act(() => vi.advanceTimersByTime(1000));
    expect(container.querySelector(".slot-spin")).toBeNull();
    expect(screen.getAllByText("Second")).toHaveLength(2); // the visible line and the screen-reader copy
  });

  it("gives screen readers only the current text", () => {
    const { container, rerender } = render(<SlotText text="First" fillers={() => ["Blur"]} />);
    rerender(<SlotText text="Second" fillers={() => ["Blur"]} />);
    expect(container.querySelector(".sr-only")).toHaveTextContent("Second");
    expect(container.querySelector("[aria-hidden]")).toHaveTextContent("FirstBlurSecond");
  });
});
