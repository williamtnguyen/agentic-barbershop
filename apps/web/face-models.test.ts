import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { faceModels, localModels, MODELS } from "./face-models.ts";

const MODEL = new Uint8Array(200_000).fill(7);
const cache = () => mkdtempSync(path.join(tmpdir(), "face-models-")) + "/";

describe("face models", () => {
  it("downloads both once, and serves them under their hash, for good", async () => {
    const dir = cache();
    const fetchModel = vi.fn(async () => new Response(MODEL));
    const local = await localModels(fetchModel as typeof fetch, dir);
    expect(local!.face.path).toMatch(/^models\/[0-9a-f]{12}\/face_landmarker\.task$/);
    expect(readFileSync(dir + MODELS.hair.file).length).toBe(MODEL.length);

    await localModels(fetchModel as typeof fetch, dir); // from the cache
    expect(fetchModel).toHaveBeenCalledTimes(2);
    expect(faceModels(local).urls.__FACE_MODEL_URL__).toBe(JSON.stringify(`/${local!.face.path}`));
  });

  it("falls back to Google's storage when a model can't be fetched", async () => {
    const fetchModel = vi.fn(async (url: string) =>
      url.includes("hair") ? new Response("denied", { status: 403 }) : new Response(MODEL),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const local = await localModels(fetchModel as unknown as typeof fetch, cache());
    expect(local).toBeNull();
    expect(faceModels(local).urls).toEqual({
      __FACE_MODEL_URL__: JSON.stringify(MODELS.face.url),
      __HAIR_MODEL_URL__: JSON.stringify(MODELS.hair.url),
    });
  });

  it("doesn't take an error page for a model", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchModel = async () => new Response("<html>not here</html>");
    expect(await localModels(fetchModel as typeof fetch, cache())).toBeNull();
  });
});
