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

  it("has plenty of notes, no repeats", () => {
    expect(NOTES.length).toBeGreaterThanOrEqual(100);
    expect(new Set(NOTES).size).toBe(NOTES.length);
  });

  it("keeps every note to two lines on a small phone", () => {
    expect(NOTES.filter((n) => n.length > 44)).toEqual([]);
  });
});
