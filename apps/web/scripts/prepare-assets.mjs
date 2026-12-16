import { cp, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const require = createRequire(import.meta.url);

await mkdir(new URL("public/excalidraw-assets/", root), { recursive: true });
await cp(
  fileURLToPath(
    new URL("node_modules/@excalidraw/excalidraw/dist/prod/fonts", root),
  ),
  fileURLToPath(new URL("public/excalidraw-assets/fonts", root)),
  { recursive: true },
);

const pdfWorkerSrc = require.resolve("pdfjs-dist/build/pdf.worker.min.mjs");
await mkdir(new URL("public/pdfjs/", root), { recursive: true });
await cp(
  pdfWorkerSrc,
  fileURLToPath(new URL("public/pdfjs/pdf.worker.min.mjs", root)),
);

const mermaidBundleSrc = require.resolve("mermaid/dist/mermaid.min.js");
await mkdir(new URL("public/mermaid/", root), { recursive: true });
await cp(
  mermaidBundleSrc,
  fileURLToPath(new URL("public/mermaid/mermaid.min.js", root)),
);
