import { describe, expect, it } from "vitest";

import { NOTES, pickNote } from "./notes";

describe("pickNote", () => {
  it("picks from the notes, never the one just shown", () => {
    for (const last of NOTES) {
      const next = pickNote(last, () => 0);
      expect(NOTES).toContain(next);
      expect(next).not.toBe(last);
    }
  });

  it("keeps every note short enough for one glance", () => {
    expect(NOTES.every((n) => n.length <= 50)).toBe(true);
  });
});
