import { describe, expect, it } from "vitest";

import { COLORS, drawFace, GUIDES } from "./overlay";
import { syntheticFace } from "./testFace";

/** A canvas context that records what was drawn. */
function recorder() {
  const calls: { op: string; style?: string }[] = [];
  const state = { strokeStyle: "", fillStyle: "" };
  const ctx = {
    canvas: { width: 1280, height: 960 },
    clearRect: () => calls.push({ op: "clear" }),
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    stroke: () => calls.push({ op: "stroke", style: state.strokeStyle }),
    fill: () => calls.push({ op: "fill", style: state.fillStyle }),
    save: () => {},
    restore: () => {},
    setLineDash: () => {},
    set strokeStyle(v: string) { state.strokeStyle = v; },
    set fillStyle(v: string) { state.fillStyle = v; },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const connections = { mesh: [{ start: 10, end: 152 }], contours: [{ start: 234, end: 454 }], irises: [] };

describe("drawFace", () => {
  it("only clears when there's no face", () => {
    const { ctx, calls } = recorder();
    drawFace(ctx, null, connections, { ok: false, progress: 0 });
    expect(calls).toEqual([{ op: "clear" }]);
  });

  it("draws contours and measured points amber while adjusting, green when good", () => {
    for (const [ok, color] of [[false, COLORS.adjusting], [true, COLORS.good]] as const) {
      const { ctx, calls } = recorder();
      drawFace(ctx, syntheticFace(), connections, { ok, progress: 0.5 });
      expect(calls.some((c) => c.op === "stroke" && c.style === `rgb(${color} / 0.95)`)).toBe(true);
      const dots = calls.filter((c) => c.op === "fill");
      expect(dots).toHaveLength(new Set(GUIDES.flat()).size);
      expect(dots.every((d) => d.style === `rgb(${color})`)).toBe(true);
    }
  });
});
