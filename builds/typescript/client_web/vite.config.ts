/// <reference types="vitest/config" />

import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";

import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { normalizePath, type Plugin } from "vite";

const gatewayProxyTarget =
  process.env.VITE_GATEWAY_PROXY_TARGET ?? "http://127.0.0.1:8787";

// Windows packaging can enter the checkout through a SUBST drive. Resolve the
// project and source alias from the same physical path.
const webRoot = realpathSync.native(fileURLToPath(new URL(".", import.meta.url)));

function requireSingleReactRuntime(): Plugin {
  const implementations = [
    ["React", /\/node_modules\/react\/cjs\/react\.(?:production|development)\.js$/i],
    ["React DOM", /\/node_modules\/react-dom\/cjs\/react-dom\.(?:production|development)\.js$/i],
    ["React DOM client", /\/node_modules\/react-dom\/cjs\/react-dom-client\.(?:production|development)\.js$/i],
  ] as const;

  return {
    name: "braindrive:single-react-runtime",
    apply: "build",
    generateBundle(_options, bundle) {
      const moduleIds = [...new Set(
        Object.values(bundle).flatMap((output) => output.type === "chunk" ? output.moduleIds : []),
      )];

      for (const [name, pattern] of implementations) {
        const matches = moduleIds.filter((id) => pattern.test(normalizePath(id)));
        if (matches.length !== 1) {
          this.error([
            `Expected one ${name} implementation in the web bundle, found ${matches.length}.`,
            ...matches,
          ].join("\n"));
        }
      }
    },
  };
}

export default defineConfig({
  root: webRoot,
  base: "./",
  plugins: [react(), tailwindcss(), requireSingleReactRuntime()],
  server: {
    host: "0.0.0.0",
    port: 5073,
    strictPort: true,
    proxy: {
      "/api": {
        target: gatewayProxyTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ""),
        headers: { "X-Forwarded-For": "127.0.0.1" },
      },
    },
  },
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@": join(webRoot, "src"),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/setupTests.ts",
    include: ["src/**/*.test.{ts,tsx}"]
  }
});
