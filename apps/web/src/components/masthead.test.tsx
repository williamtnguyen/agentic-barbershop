import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Masthead } from "./masthead";

describe("Masthead status", () => {
  it("lets the details after the first dot fold away with the pull", () => {
    render(<Masthead title="Fade Studio" status="Open · 10–7" />);
    expect(screen.getByText("Open")).not.toHaveClass("pull-collapse");
    expect(screen.getByText("· 10–7")).toHaveClass("pull-collapse");
    expect(screen.getByText("· 10–7").textContent).toBe("\u00a0·\u00a010–7");
  });

  it("keeps a status without a dot whole", () => {
    const { container } = render(<Masthead title="Fade Studio" status="Owner" />);
    expect(screen.getByText("Owner")).toBeInTheDocument();
    expect(container.querySelector(".pull-collapse")).toBeNull();
  });
});
