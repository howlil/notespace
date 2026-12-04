import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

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
