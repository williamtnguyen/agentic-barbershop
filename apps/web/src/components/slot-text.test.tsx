import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SlotText } from "./slot-text";

/** jsdom has no Web Animations: a stand-in that records the roll and finishes on demand. */
function fakeAnimate() {
  const rolls: { keyframes: Keyframe[]; options: KeyframeAnimationOptions; finish: () => void; cancelled: boolean }[] =
    [];
  Element.prototype.animate = function (keyframes, options) {
    const roll = {
      keyframes: keyframes as Keyframe[],
      options: options as KeyframeAnimationOptions,
      cancelled: false,
      finish: () => {},
    };
    const animation = { onfinish: null as null | (() => void), cancel: () => (roll.cancelled = true) };
    roll.finish = () => animation.onfinish?.();
    rolls.push(roll);
    return animation as unknown as Animation;
  };
  return rolls;
}

describe("SlotText", () => {
  const original = Element.prototype.animate;
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ height: 48 } as DOMRect);
  });
  afterEach(() => {
    Element.prototype.animate = original;
    vi.restoreAllMocks();
  });

  const lines = (container: HTMLElement) =>
    [...container.querySelectorAll("[aria-hidden] > span")].map((s) => s.textContent);

  it("rolls from the old line past the fillers to the new one, then settles on it", () => {
    const rolls = fakeAnimate();
    const { container, rerender } = render(<SlotText text="First" fillers={() => ["Blur A", "Blur B"]} />);
    rerender(<SlotText text="Second" fillers={() => ["Blur A", "Blur B"]} />);

    expect(lines(container)).toEqual(["First", "Blur A", "Blur B", "Second"]);
    expect(rolls).toHaveLength(1);
    // Whole pixels, three lines up, eased with no overshoot.
    expect(rolls[0].keyframes.at(-1)).toEqual({ transform: "translate3d(0, -144px, 0)" });
    expect(rolls[0].options.easing).toBe("cubic-bezier(0.22, 1, 0.36, 1)");

    act(() => rolls[0].finish());
    expect(lines(container)).toEqual(["Second"]);
    expect(rolls[0].cancelled).toBe(true); // reset in the same commit as the swap
  });

  it("swaps without rolling when the browser can't animate", () => {
    Element.prototype.animate = undefined as unknown as typeof Element.prototype.animate;
    const { container, rerender } = render(<SlotText text="First" fillers={() => ["Blur"]} />);
    rerender(<SlotText text="Second" fillers={() => ["Blur"]} />);
    expect(lines(container)).toEqual(["Second"]);
  });

  it("gives screen readers only the current text", () => {
    fakeAnimate();
    const { container, rerender } = render(<SlotText text="First" fillers={() => ["Blur"]} />);
    rerender(<SlotText text="Second" fillers={() => ["Blur"]} />);
    expect(container.querySelector(".sr-only")).toHaveTextContent("Second");
    expect(container.querySelector("[aria-hidden]")).toHaveTextContent("FirstBlurSecond");
  });
});
