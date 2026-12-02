import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { hapticTick } from "@/lib/haptics";

import { PullSheet, settles } from "./pull-sheet";

vi.mock("@/lib/haptics", () => ({ hapticTick: vi.fn() }));

describe("settles", () => {
  it("opens past a third, and from open closes when pushed back a third", () => {
    expect(settles(false, 70, 240, 0)).toBe(false);
    expect(settles(false, 90, 240, 0)).toBe(true);
    expect(settles(true, 170, 240, 0)).toBe(true);
    expect(settles(true, 150, 240, 0)).toBe(false);
  });

  it("goes the way a flick was thrown, however far", () => {
    expect(settles(false, 20, 240, 0.8)).toBe(true);
    expect(settles(true, 230, 240, -0.8)).toBe(false);
  });
});

describe("PullSheet", () => {
  let clock = 0;
  beforeEach(() => {
    clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    vi.mocked(hapticTick).mockClear();
  });
  afterEach(() => vi.restoreAllMocks());

  function setup() {
    const onOpenChange = vi.fn();
    render(
      <PullSheet
        label="Shop info"
        drawer={<a href="#x">Directions</a>}
        grip={<p>How can we help?</p>}
        onOpenChange={onOpenChange}
      >
        <p>Chat</p>
      </PullSheet>,
    );
    return { onOpenChange, handle: screen.getByRole("button", { name: "Shop info" }) };
  }

  /** Drag the grip by `dy` over `ms` and let go. */
  function drag(dy: number, ms: number) {
    const grip = screen.getByText("How can we help?");
    fireEvent.pointerDown(grip, { clientY: 100, pointerId: 1, pointerType: "touch" });
    for (let i = 1; i <= 4; i++) {
      clock += ms / 4;
      fireEvent.pointerMove(grip, { clientY: 100 + (dy * i) / 4, pointerId: 1, pointerType: "touch" });
    }
    fireEvent.pointerUp(grip, { clientY: 100 + dy, pointerId: 1, pointerType: "touch" });
  }

  it("toggles from the grab bar, with a haptic tick", async () => {
    const { onOpenChange, handle } = setup();
    expect(handle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(handle);
    expect(handle).toHaveAttribute("aria-expanded", "true");
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    expect(hapticTick).toHaveBeenCalledTimes(1);
  });

  it("stays down after a long pull and springs back after a short one", () => {
    const { handle } = setup();
    drag(40, 400);
    expect(handle).toHaveAttribute("aria-expanded", "false");
    expect(hapticTick).not.toHaveBeenCalled();
    drag(150, 400);
    expect(handle).toHaveAttribute("aria-expanded", "true");
  });

  it("opens on a quick flick, even a short one", () => {
    const { handle } = setup();
    drag(40, 40);
    expect(handle).toHaveAttribute("aria-expanded", "true");
  });

  it("closes with Escape or a tap on the lowered sheet", async () => {
    const { handle } = setup();
    await userEvent.click(handle);
    await userEvent.keyboard("{Escape}");
    expect(handle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(handle);
    await userEvent.click(screen.getByRole("button", { name: "Close shop info" }));
    expect(handle).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps what's behind the sheet out of reach until it's open", async () => {
    const { handle } = setup();
    expect(screen.getByText("Directions").closest("[inert]")).not.toBeNull();
    await userEvent.click(handle);
    expect(screen.getByText("Directions").closest("[inert]")).toBeNull();
  });

  it("still closes on a tap after it was dragged open", async () => {
    const { handle } = setup();
    drag(150, 400); // no click follows this drag
    expect(handle).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(screen.getByRole("button", { name: "Close shop info" }));
    expect(handle).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps the grab bar above the lowered sheet's close area", async () => {
    const { handle } = setup();
    await userEvent.click(handle);
    const overlay = screen.getByRole("button", { name: "Close shop info" });
    const z = (el: Element) => Number(/\bz-(\d+)\b/.exec(el.className)?.[1] ?? 0);
    expect(z(handle)).toBeGreaterThan(z(overlay));
  });

  it("doesn't capture the pointer for a tap, so the tap reaches the grab bar", () => {
    const capture = vi.fn();
    const original = Element.prototype.setPointerCapture;
    Element.prototype.setPointerCapture = capture;
    onTestFinished(() => {
      Element.prototype.setPointerCapture = original;
    });
    const { handle } = setup();
    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1, pointerType: "touch" });
    fireEvent.pointerUp(handle, { clientY: 101, pointerId: 1, pointerType: "touch" });
    expect(capture).not.toHaveBeenCalled();
    drag(150, 400);
    expect(capture).toHaveBeenCalled();
  });
});
