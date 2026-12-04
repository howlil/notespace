import { useEffect, useState } from "react";
import {
  getCachedMermaidSvg,
  normalizeMermaidSource,
  renderMermaidSvg,
  type MermaidTheme,
} from "./note-mermaid";

export type MermaidHookState =
  | { status: "idle" }
  | { status: "loading"; previousSvg?: string }
  | { status: "ready"; svg: string }
  | { status: "error"; error: string };

/** Renders Mermaid source asynchronously with cache fast-path, optional debounce, and stale-result cancellation. */
export function useMermaidSvg(
  source: string | null,
  options?: { theme?: MermaidTheme; debounceMs?: number },
): MermaidHookState {
  const theme = options?.theme ?? "neutral";
  const debounceMs = options?.debounceMs ?? 0;
  const normalized = source !== null ? normalizeMermaidSource(source) : null;

  const [asyncResult, setAsyncResult] = useState<{
    key: string;
    state: Exclude<MermaidHookState, { status: "idle" | "loading" }>;
  } | null>(null);

  const cachedSvg = normalized ? getCachedMermaidSvg(normalized, theme) : null;
  const activeKey = normalized !== null ? `${theme}:${normalized}` : null;

  useEffect(() => {
    if (!normalized) return undefined;
    if (getCachedMermaidSvg(normalized, theme)) return undefined;

    let cancelled = false;
    const key = `${theme}:${normalized}`;
    const execute = () => {
      void renderMermaidSvg(normalized, { theme }).then((res) => {
        if (cancelled) return;
        setAsyncResult({
          key,
          state: "svg" in res ? { status: "ready", svg: res.svg } : { status: "error", error: res.error },
        });
      });
    };

    if (debounceMs > 0) {
      const timer = window.setTimeout(execute, debounceMs);
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    }

    execute();
    return () => {
      cancelled = true;
    };
  }, [debounceMs, normalized, theme]);

  if (normalized === null || activeKey === null) {
    return { status: "idle" };
  }
  if (!normalized) {
    return { status: "error", error: "Empty Mermaid diagram." };
  }
  if (cachedSvg) {
    return { status: "ready", svg: cachedSvg };
  }
  if (asyncResult && asyncResult.key === activeKey) {
    return asyncResult.state;
  }
  return {
    status: "loading",
    previousSvg: asyncResult?.state.status === "ready" ? asyncResult.state.svg : undefined,
  };
}
