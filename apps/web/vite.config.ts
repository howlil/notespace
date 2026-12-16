import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const PROSEMIRROR_SINGLETONS = [
  "prosemirror-view",
  "prosemirror-model",
  "prosemirror-state",
  "prosemirror-transform",
  "prosemirror-history",
  "prosemirror-inputrules",
  "prosemirror-schema-list",
  "prosemirror-tables",
  "prosemirror-keymap",
  "prosemirror-commands",
  "prosemirror-dropcursor",
  "prosemirror-gapcursor",
] as const;

function findPackageRoot(entryPath: string): string {
  let dir = dirname(entryPath);
  while (dir !== dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return dir;
    dir = dirname(dir);
  }
  return dir;
}

/**
 * Bun's isolated node_modules layout can hoist multiple versions of prosemirror-*
 * (e.g. prosemirror-view@1.42.9 alongside 1.44.0). Mixing DecorationSet instances
 * across two copies breaks ProseMirror's `instanceof DecorationSet` check and crashes
 * with `Cannot read properties of undefined (reading 'localsInner')`.
 * Pin every prosemirror-* import to the single canonical copy resolved via @tiptap/pm.
 */
function resolveProsemirrorAliases(): Array<{ find: string; replacement: string }> {
  const req = createRequire(import.meta.url);
  let pmRoot: string;
  try {
    pmRoot = findPackageRoot(req.resolve("@tiptap/pm/view"));
  } catch {
    return [];
  }
  const aliases: Array<{ find: string; replacement: string }> = [];
  for (const pkg of PROSEMIRROR_SINGLETONS) {
    try {
      const root = findPackageRoot(req.resolve(pkg, { paths: [pmRoot] }));
      aliases.push({ find: pkg, replacement: root });
    } catch {
      // Optional transitive package not present; skip safely.
    }
  }
  return aliases;
}

const prosemirrorAliases = resolveProsemirrorAliases();

const codeRunnerWorkerPath = "/code-runner-worker.js";
const codeRunnerWorkerCsp = "frame-ancestors 'none'; default-src 'none'; script-src 'unsafe-eval'; connect-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'";

function codeRunnerWorkerHeaders() {
  const applyHeaders = (server: { middlewares: { use: (handler: (request: { url?: string; headers: Record<string, string | string[] | undefined> }, response: { setHeader: (name: string, value: string) => void; statusCode: number; end: () => void }, next: () => void) => void) => void } }) => {
    server.middlewares.use((request, response, next) => {
      const pathname = request.url?.split("?", 1)[0];
      const destination = request.headers["sec-fetch-dest"];
      if (pathname === codeRunnerWorkerPath && destination && destination !== "worker") {
        response.statusCode = 404;
        response.end();
        return;
      }
      if (pathname === codeRunnerWorkerPath) {
        response.setHeader("Content-Security-Policy", codeRunnerWorkerCsp);
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Cache-Control", "no-store");
      }
      next();
    });
  };

  return {
    name: "notespace-code-runner-worker-headers",
    configureServer: applyHeaders,
    configurePreviewServer: applyHeaders,
  };
}

function devSsrStreamGuard() {
  let installed = false;
  return {
    name: "notespace-dev-ssr-stream-guard",
    configureServer() {
      if (installed) return;
      installed = true;
      // TanStack Start's Vite dev SSR adapter can leave an aborted stream behind
      // until its 120s watchdog fires an unhandled 'Stream lifetime exceeded' error
      // on the detached Node Readable stream, crashing `vite dev`. Keep dev alive
      // for that exact upstream error while still crashing on any real exception.
      process.on("uncaughtException", (error) => {
        if (
          error instanceof Error
          && error.message === "Stream lifetime exceeded"
          && typeof error.stack === "string"
          && error.stack.includes("transformStreamWithRouter")
        ) {
          console.warn("[dev-ssr] Ignored detached TanStack SSR stream watchdog timeout.");
          return;
        }
        throw error;
      });
    },
  };
}

export default defineConfig({
  resolve: {
    alias: prosemirrorAliases,
    dedupe: [...PROSEMIRROR_SINGLETONS],
  },
  plugins: [
    tailwindcss(),
    codeRunnerWorkerHeaders(),
    devSsrStreamGuard(),
    tanstackStart({
      spa: { enabled: true, prerender: { outputPath: "/index" } },
    }),
    react(),
  ],
  // Keep prerender's preview listener and fetch on the same loopback family in Docker.
  preview: { host: "127.0.0.1" },
  server: {
    strictPort: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:8080", changeOrigin: false },
    },
  },
});
