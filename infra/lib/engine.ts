import * as fs from "node:fs";
import * as path from "node:path";
import { gzipSync } from "node:zlib";

/**
 * MediaPipe's engine (apps/web/dist/mediapipe/<version>/*.wasm, ~15 MB) is over
 * CloudFront's 10 MB limit for compressing on the fly, so it would otherwise be served
 * uncompressed. This writes gzipped copies (about 4 MB) to `outDir`, keeping the same
 * relative paths, to upload with Content-Encoding: gzip.
 *
 * Returns false when the build has no engine files (nothing to deploy separately).
 */
export function compressEngine(webDist: string, outDir: string): boolean {
  const engineDir = path.join(webDist, "mediapipe");
  if (!fs.existsSync(engineDir)) return false;
  fs.rmSync(outDir, { recursive: true, force: true });
  let found = false;
  for (const entry of fs.readdirSync(engineDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".wasm")) continue;
    const source = path.join(entry.parentPath, entry.name);
    const target = path.join(outDir, path.relative(engineDir, source));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, gzipSync(fs.readFileSync(source), { level: 9 }));
    found = true;
  }
  return found;
}
