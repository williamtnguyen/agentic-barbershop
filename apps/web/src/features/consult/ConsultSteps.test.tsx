import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ConsultSteps } from "./ConsultSteps";

const bar = () => screen.getByRole("navigation", { name: "Consult steps" });

describe("ConsultSteps", () => {
  it("marks the step you're on, and lets you go to any step you've reached", async () => {
    const onGo = vi.fn();
    render(<ConsultSteps view="face" reached="styles" onGo={onGo} />);
    const here = within(bar()).getByText("Your face").closest("[aria-current]");
    expect(here).toHaveAttribute("aria-current", "step");
    expect(here).toHaveClass("bg-foreground"); // the filled pill
    // Scan (behind) and Styles (ahead, reached earlier) are both green and tappable.
    const scan = within(bar()).getByRole("button", { name: "Scan" });
    const styles = within(bar()).getByRole("button", { name: "Styles" });
    expect(scan.querySelector("[aria-hidden]")).toHaveClass("bg-success");
    expect(styles.querySelector("[aria-hidden]")).toHaveClass("bg-success");
    await userEvent.click(scan);
    expect(onGo).toHaveBeenCalledWith("scan");
  });

  it("leaves steps not reached yet faint and untappable", () => {
    render(<ConsultSteps view="scan" reached="scan" onGo={() => {}} />);
    expect(within(bar()).queryAllByRole("button")).toHaveLength(0);
    expect(within(bar()).getByText("Styles")).toHaveClass("text-muted-foreground");
  });

  it("turns the line green between steps already reached", () => {
    const { container } = render(<ConsultSteps view="face" reached="face" onGo={() => {}} />);
    const lines = Array.from(container.querySelectorAll("li[aria-hidden]"));
    expect(lines.map((l) => l.classList.contains("bg-success"))).toEqual([true, false]);
  });

  it("keeps you on the scan while the camera is on", () => {
    render(<ConsultSteps view="scan" reached="styles" locked onGo={() => {}} />);
    expect(within(bar()).queryAllByRole("button")).toHaveLength(0);
  });
});
