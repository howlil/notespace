export type MermaidTheme = "default" | "dark" | "neutral";

export type MermaidRenderOptions = {
  theme?: MermaidTheme;
};

export type MermaidRenderResult = { svg: string } | { error: string };

const MERMAID_CACHE_MAX = 100;
const svgCache = new Map<string, string>();
let idCounter = 0;

type MermaidApi = typeof import("mermaid")["default"];
let mermaidPromise: Promise<MermaidApi> | null = null;
let initializedTheme: MermaidTheme | null = null;
let renderQueue: Promise<unknown> = Promise.resolve();

const SCRIPT_TAG_RE = /<script\b[^>]*>[\s\S]*?<\/script\s*>|<script\b[^>]*\/\s*>/gi;
const EVENT_ATTR_RE = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const JS_HREF_RE = /\s+(?:xlink:)?href\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi;

/** Normalizes and sanitizes Mermaid source text (BOM/NUL stripping and LF line endings). */
export function normalizeMermaidSource(code: string): string {
  if (typeof code !== "string") return "";
  return code
    .replace(/^\uFEFF/, "")
    .replace(/\0/g, "")
    .replace(/\r\n?/g, "\n")
    .trim();
}

/** Deterministic FNV-1a 32-bit hash encoded in base36 for SVG diagram IDs. */
export function hashMermaidSource(source: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** Builds the canonical cache key for `(code, theme)`. */
export function mermaidCacheKey(code: string, theme: MermaidTheme = "neutral"): string {
  return `${theme}:${normalizeMermaidSource(code)}`;
}

/** Generates a globally unique DOM/SVG ID per Mermaid render so marker IDs never collide. */
export function uniqueMermaidId(code: string): string {
  idCounter += 1;
  const hash = hashMermaidSource(normalizeMermaidSource(code));
  return `mmd-${hash}-${idCounter}`;
}

/** Defense-in-depth sanitization of rendered Mermaid SVG markup. */
export function sanitizeMermaidSvg(svg: string): string {
  if (typeof svg !== "string") return "";
  return svg
    .replace(SCRIPT_TAG_RE, "")
    .replace(/<([a-zA-Z][a-zA-Z0-9:-]*)(\s[^>]*)?>/g, (_match, tag: string, attrs?: string) => {
      if (!attrs) return `<${tag}>`;
      const cleaned = attrs.replace(EVENT_ATTR_RE, "").replace(JS_HREF_RE, "");
      return `<${tag}${cleaned}>`;
    })
    .trim();
}

/** Reads a cached Mermaid SVG render and promotes its LRU recency. */
export function getCachedMermaidSvg(code: string, theme: MermaidTheme = "neutral"): string | null {
  const normalized = normalizeMermaidSource(code);
  if (!normalized) return null;
  const key = `${theme}:${normalized}`;
  const hit = svgCache.get(key);
  if (hit === undefined) return null;
  svgCache.delete(key);
  svgCache.set(key, hit);
  return hit;
}

/** Stores a rendered Mermaid SVG in the bounded LRU cache (max 100 entries). */
export function setCachedMermaidSvg(code: string, theme: MermaidTheme, svg: string): void {
  const normalized = normalizeMermaidSource(code);
  const cleanSvg = sanitizeMermaidSvg(svg);
  if (!normalized || !cleanSvg) return;
  const key = `${theme}:${normalized}`;
  if (svgCache.has(key)) {
    svgCache.delete(key);
  } else if (svgCache.size >= MERMAID_CACHE_MAX) {
    const oldestKey = svgCache.keys().next().value;
    if (oldestKey !== undefined) {
      svgCache.delete(oldestKey);
    }
  }
  svgCache.set(key, cleanSvg);
}

export function clearMermaidCache(): void {
  svgCache.clear();
}

export function getMermaidCacheSize(): number {
  return svgCache.size;
}

const MERMAID_SCRIPT_SRC = "/mermaid/mermaid.min.js";

function readGlobalMermaid(): MermaidApi | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as Window & { mermaid?: MermaidApi }).mermaid;
  return candidate && typeof candidate.render === "function" ? candidate : null;
}

async function loadMermaid(): Promise<MermaidApi> {
  const existing = readGlobalMermaid();
  if (existing) return existing;

  if (!mermaidPromise) {
    mermaidPromise = new Promise<MermaidApi>((resolve, reject) => {
      if (typeof document === "undefined") {
        reject(new Error("Mermaid rendering requires a browser DOM environment."));
        return;
      }

      const resolveLoaded = () => {
        const api = readGlobalMermaid();
        if (api) {
          resolve(api);
        } else {
          reject(new Error("Mermaid runtime loaded without exposing the renderer."));
        }
      };

      const existingScript = document.querySelector<HTMLScriptElement>(
        `script[src="${MERMAID_SCRIPT_SRC}"]`,
      );
      if (existingScript) {
        if (readGlobalMermaid()) {
          resolveLoaded();
          return;
        }
        existingScript.addEventListener("load", resolveLoaded, { once: true });
        existingScript.addEventListener(
          "error",
          () => reject(new Error("Failed to load the Mermaid renderer.")),
          { once: true },
        );
        return;
      }

      const script = document.createElement("script");
      script.src = MERMAID_SCRIPT_SRC;
      script.async = true;
      script.addEventListener("load", resolveLoaded, { once: true });
      script.addEventListener(
        "error",
        () => {
          script.remove();
          reject(new Error("Failed to load the Mermaid renderer."));
        },
        { once: true },
      );
      document.head.appendChild(script);
    }).catch((error) => {
      mermaidPromise = null;
      throw error;
    });
  }
  return mermaidPromise;
}

function cleanupOrphanMermaidDom(diagramId: string): void {
  if (typeof document === "undefined") return;
  document.getElementById(diagramId)?.remove();
  document.getElementById(`d${diagramId}`)?.remove();
}

/**
 * Lazy-loads the official `mermaid` package once, serializes diagram initialization/rendering
 * with `securityLevel: "strict"`, caches successful SVGs in a bounded LRU, and returns a
 * clear `{ error }` fallback when syntax is invalid or DOM/SSR is unavailable.
 */
export async function renderMermaidSvg(
  code: string,
  options?: MermaidRenderOptions,
): Promise<MermaidRenderResult> {
  const normalized = normalizeMermaidSource(code);
  if (!normalized) {
    return { error: "Empty Mermaid diagram." };
  }

  const theme: MermaidTheme = options?.theme ?? "neutral";
  const cached = getCachedMermaidSvg(normalized, theme);
  if (cached) {
    return { svg: cached };
  }

  if (typeof document === "undefined" || typeof window === "undefined") {
    return { error: "Mermaid rendering requires a browser DOM environment." };
  }

  const run = async (): Promise<MermaidRenderResult> => {
    const cachedInsideQueue = getCachedMermaidSvg(normalized, theme);
    if (cachedInsideQueue) {
      return { svg: cachedInsideQueue };
    }

    const diagramId = uniqueMermaidId(normalized);
    try {
      const mermaid = await loadMermaid();
      if (initializedTheme !== theme) {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme,
        });
        initializedTheme = theme;
      }
      const { svg } = await mermaid.render(diagramId, normalized);
      const cleanSvg = sanitizeMermaidSvg(svg);
      if (!cleanSvg.includes("<svg")) {
        return { error: "Mermaid produced an empty SVG output." };
      }
      setCachedMermaidSvg(normalized, theme, cleanSvg);
      return { svg: cleanSvg };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { error: message.trim() || "Invalid Mermaid diagram syntax." };
    } finally {
      cleanupOrphanMermaidDom(diagramId);
    }
  };

  const next = renderQueue.then(run, run);
  renderQueue = next.catch(() => undefined);
  return next;
}
