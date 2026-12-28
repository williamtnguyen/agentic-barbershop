/**
 * Serves face tracking's two models from our own site instead of Google's storage: the
 * same connection as the page, and cached for good (the file's hash is in its path).
 *
 * They're downloaded once into node_modules/.cache when the build (or the dev server)
 * starts. Where Google's storage can't be reached, the app loads them from there as
 * before, and the build says so.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

export const MODELS = {
  face: {
    file: "face_landmarker.task",
    url: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
  },
  hair: {
    file: "hair_segmenter.tflite",
    url: "https://storage.googleapis.com/mediapipe-models/image_segmenter/hair_segmenter/float32/latest/hair_segmenter.tflite",
  },
} as const;

type Kind = keyof typeof MODELS;

/** Smaller than this is an error page, not a model (both are hundreds of KB or more). */
const MIN_BYTES = 100_000;
// The app's folder: npm runs vite there.
const cacheDir = path.join(process.cwd(), "node_modules", ".cache", "face-models") + path.sep;

interface Local {
  bytes: Buffer;
  /** Served at, under the site's base. */
  path: string;
}

async function download(kind: Kind, fetchModel: typeof fetch, dir: string): Promise<Local> {
  const { file, url } = MODELS[kind];
  const cached = dir + file;
  let bytes: Buffer;
  if (existsSync(cached)) bytes = readFileSync(cached);
  else {
    const response = await fetchModel(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < MIN_BYTES) throw new Error(`${url}: only ${bytes.length} bytes`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(cached, bytes);
  }
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  return { bytes, path: `models/${hash}/${file}` };
}

/**
 * Both models, or null (with the reason logged) to load them from Google's storage. One
 * model alone isn't worth a mixed setup.
 */
export async function localModels(
  fetchModel: typeof fetch = fetch,
  dir = cacheDir,
): Promise<Record<Kind, Local> | null> {
  try {
    const [face, hair] = await Promise.all([download("face", fetchModel, dir), download("hair", fetchModel, dir)]);
    return { face, hair };
  } catch (error) {
    console.warn(`[face models] loading from Google's storage instead: ${(error as Error).message}`);
    return null;
  }
}

/** The models' addresses for the app (assets.ts), and the plugin that serves them. */
export function faceModels(local: Record<Kind, Local> | null, base = "/") {
  const urls = {
    __FACE_MODEL_URL__: JSON.stringify(local ? base + local.face.path : MODELS.face.url),
    __HAIR_MODEL_URL__: JSON.stringify(local ? base + local.hair.path : MODELS.hair.url),
  };
  const plugin: Plugin = {
    name: "face-models",
    configureServer(server) {
      if (!local) return;
      for (const model of Object.values(local)) {
        server.middlewares.use(`/${model.path}`, (_req, res) => {
          res.setHeader("content-type", "application/octet-stream");
          res.setHeader("cache-control", "public, max-age=31536000, immutable");
          res.end(model.bytes);
        });
      }
    },
    generateBundle() {
      for (const model of Object.values(local ?? {})) {
        this.emitFile({ type: "asset", fileName: model.path, source: model.bytes });
      }
    },
  };
  return { urls, plugin };
}
