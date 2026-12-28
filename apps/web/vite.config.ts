import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { loadEnv, type Plugin } from "vite";

import { brandHtml } from "./brand-html.ts";
import { faceModels, localModels } from "./face-models.ts";
import { legalPages } from "./legal-pages.ts";
import { defineConfig } from "vitest/config";

const mediapipeDir = fileURLToPath(new URL("./node_modules/@mediapipe/tasks-vision/", import.meta.url));
const MEDIAPIPE_VERSION: string = existsSync(mediapipeDir + "package.json")
  ? JSON.parse(readFileSync(mediapipeDir + "package.json", "utf8")).version
  : "0";

/**
 * Serves MediaPipe's engine (WebAssembly) from our own site at /mediapipe/<version>/
 * instead of a third-party CDN: from node_modules in development (gzipped, which also
 * helps over Codespaces port forwarding), copied into the build otherwise. The version in
 * the path lets browsers cache it for good. Deployed, infra uploads a pre-compressed copy (see infra/lib/engine.ts).
 */
function mediapipeEngine(): Plugin {
  const dir = mediapipeDir + "wasm/";
  // The plain engine for the page's thread, the module one for face tracking's worker.
  const files = [
    "vision_wasm_internal.js",
    "vision_wasm_internal.wasm",
    "vision_wasm_module_internal.js",
    "vision_wasm_module_internal.wasm",
  ];
  const prefix = `/mediapipe/${MEDIAPIPE_VERSION}/`;
  const gzipped = new Map<string, Buffer>();
  return {
    name: "mediapipe-engine",
    configureServer(server) {
      server.middlewares.use(prefix, (req, res, next) => {
        const name = (req.url ?? "").split("?")[0].replace(/^\//, "");
        if (!files.includes(name) || !existsSync(dir + name)) return next();
        res.setHeader("content-type", name.endsWith(".wasm") ? "application/wasm" : "text/javascript");
        // The version in the path changes with every upgrade, so the browser can keep this
        // for good instead of fetching ~4 MB again on each visit (slow over Codespaces).
        res.setHeader("cache-control", "public, max-age=31536000, immutable");
        if (!/\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) return res.end(readFileSync(dir + name));
        if (!gzipped.has(name)) gzipped.set(name, gzipSync(readFileSync(dir + name)));
        res.setHeader("content-encoding", "gzip");
        res.end(gzipped.get(name));
      });
    },
    generateBundle() {
      for (const name of files) {
        this.emitFile({ type: "asset", fileName: prefix.slice(1) + name, source: readFileSync(dir + name) });
      }
    },
  };
}

export default defineConfig(async ({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  // Tests use Google's addresses and download nothing.
  const models = faceModels(process.env.VITEST ? null : await localModels());
  return {
    plugins: [react(), tailwindcss(), mediapipeEngine(), models.plugin, brandHtml(env), legalPages(env)],
    define: { __MEDIAPIPE_VERSION__: JSON.stringify(MEDIAPIPE_VERSION), ...models.urls },
    // Face tracking's worker is a module, in development too (workerAnalyzer.ts).
    worker: { format: "es" as const },
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    server: {
      port: 5173,
      // In Codespaces, listen on all interfaces so the port is detected and forwarded.
      host: process.env.CODESPACES === "true" ? "0.0.0.0" : "localhost",
      // Codespaces serves forwarded ports from *.app.github.dev.
      allowedHosts: [".app.github.dev"],
      proxy: {
        "/api": {
          target: "http://localhost:8000",
          changeOrigin: true,
          rewrite: (p: string) => p.replace(/^\/api/, ""),
        },
      },
    },
    test: {
      environment: "jsdom",
      setupFiles: ["./src/test-setup.ts"],
      css: false,
    },
  };
});
