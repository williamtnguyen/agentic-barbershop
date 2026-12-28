import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { note, record, reportLoadTimes, resetLoadTimes } from "./loadTimes";

describe("reportLoadTimes", () => {
  const beacon = vi.fn(() => true);

  beforeEach(() => {
    resetLoadTimes();
    beacon.mockClear();
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: beacon });
  });
  afterEach(() => {
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: undefined });
  });

  it("sends the setup times and where tracking ran, once per page", async () => {
    record("engine", 412.4);
    record("face model", 1180.6);
    note("tracking", "worker");
    note("face", "GPU");
    reportLoadTimes(950.2);
    reportLoadTimes(10);

    expect(beacon).toHaveBeenCalledTimes(1);
    const [url, body] = beacon.mock.calls[0] as unknown as [string, Blob];
    expect(url).toMatch(/\/consult\/setup-times$/);
    expect(body.type).toBe("text/plain"); // no CORS preflight
    expect(JSON.parse(await body.text())).toEqual({
      steps: [
        { label: "engine", ms: 412 },
        { label: "face model", ms: 1181 },
      ],
      tracking: "worker",
      face: "GPU",
      waited_ms: 950,
    });
  });

  it("sends nothing before face tracking was set up", () => {
    reportLoadTimes();
    expect(beacon).not.toHaveBeenCalled();
  });
});
