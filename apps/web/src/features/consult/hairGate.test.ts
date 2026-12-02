import { describe, expect, it } from "vitest";

import { HAIR_SAMPLES, HAIR_WAIT_MS, hairDone } from "./hairGate";

describe("hairDone", () => {
  it("finishes once the hair model has given enough samples", () => {
    expect(hairDone("ready", HAIR_SAMPLES - 1, 0)).toBe(false);
    expect(hairDone("ready", HAIR_SAMPLES, 0)).toBe(true);
  });

  it("waits for a hair model that's still loading, but not for long", () => {
    expect(hairDone("loading", 0, HAIR_WAIT_MS - 1)).toBe(false);
    expect(hairDone("loading", 0, HAIR_WAIT_MS)).toBe(true);
  });

  it("doesn't wait when the hair model failed or gives no samples", () => {
    expect(hairDone("failed", 0, 0)).toBe(true);
    expect(hairDone("ready", 0, HAIR_WAIT_MS)).toBe(true);
  });
});
