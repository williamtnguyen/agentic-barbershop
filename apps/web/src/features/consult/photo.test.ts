import { describe, expect, it } from "vitest";

import { fitWithin } from "./photo";

describe("fitWithin", () => {
  it("scales the longer side down to the limit, keeping the shape", () => {
    expect(fitWithin(1280, 960)).toEqual({ width: 768, height: 576 });
    expect(fitWithin(720, 1280)).toEqual({ width: 432, height: 768 });
  });

  it("never scales up", () => {
    expect(fitWithin(640, 480)).toEqual({ width: 640, height: 480 });
  });
});
