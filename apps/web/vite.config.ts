import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Serves MediaPipe's engine (WebAssembly) from our own site at /mediapipe instead of a
 * third-party CDN: from node_modules in development, copied into the build otherwise.
 * Only the variant FilesetResolver loads by default is included.
 */
function mediapipeEngine(): Plugin {
  const dir = fileURLToPath(new URL("./node_modules/@mediapipe/tasks-vision/wasm/", import.meta.url));
  const files = ["vision_wasm_internal.js", "vision_wasm_internal.wasm"];
  return {
    name: "mediapipe-engine",
    configureServer(server) {
      server.middlewares.use("/mediapipe/", (req, res, next) => {
        const name = (req.url ?? "").split("?")[0].replace(/^\//, "");
        if (!files.includes(name) || !existsSync(dir + name)) return next();
        res.setHeader("content-type", name.endsWith(".wasm") ? "application/wasm" : "text/javascript");
        res.end(readFileSync(dir + name));
      });
    },
    generateBundle() {
      for (const name of files) {
        this.emitFile({ type: "asset", fileName: `mediapipe/${name}`, source: readFileSync(dir + name) });
      }
    },
  };
}

// In development, /api is proxied to the agent service on :8000 with the prefix removed.
// In production the same /api path is routed to the API by the hosting layer.
export default defineConfig({
  plugins: [react(), tailwindcss(), mediapipeEngine()],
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
        rewrite: (p) => p.replace(/^\/api/, ""),
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    css: false,
  },
});
