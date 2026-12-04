import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  clearMermaidCache,
  getCachedMermaidSvg,
  getMermaidCacheSize,
  mermaidCacheKey,
  normalizeMermaidSource,
  renderMermaidSvg,
  sanitizeMermaidSvg,
  setCachedMermaidSvg,
  uniqueMermaidId,
} from "./note-mermaid.ts";

describe("note-mermaid", () => {
  beforeEach(() => {
    clearMermaidCache();
  });

  it("normalizes and sanitizes Mermaid source text", () => {
    assert.equal(
      normalizeMermaidSource("\uFEFF\r\n  flowchart TD\r\n  A-->B\0  \r\n"),
      "flowchart TD\n  A-->B",
    );
    assert.equal(normalizeMermaidSource("   \n\t  "), "");
  });

  it("produces deterministic cache keys normalized by whitespace and theme", () => {
    const k1 = mermaidCacheKey("  flowchart TD\r\n  A-->B  ");
    const k2 = mermaidCacheKey("flowchart TD\n  A-->B", "neutral");
    const kDark = mermaidCacheKey("flowchart TD\n  A-->B", "dark");

    assert.equal(k1, k2);
    assert.notEqual(k1, kDark);
    assert.equal(kDark.startsWith("dark:"), true);
  });

  it("generates globally unique SVG IDs even for identical diagram source", () => {
    const src = "flowchart TD\n  A --> B";
    const id1 = uniqueMermaidId(src);
    const id2 = uniqueMermaidId(src);
    assert.notEqual(id1, id2);
    assert.match(id1, /^mmd-[a-z0-9]+-\d+$/);
    assert.match(id2, /^mmd-[a-z0-9]+-\d+$/);
  });

  it("sanitizes dangerous script tags, inline event handlers, and javascript hrefs from SVG output", () => {
    const dirty =
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><a href="javascript:evil()"><text onclick="x()">onclick=safe</text></a></svg>';
    const clean = sanitizeMermaidSvg(dirty);
    assert.equal(clean.includes("<script"), false);
    assert.equal(clean.includes("onload="), false);
    assert.equal(clean.includes("onclick=\"x()\""), false);
    assert.equal(clean.includes("javascript:"), false);
    assert.equal(clean.includes(">onclick=safe</text>"), true);
  });

  it("enforces bounded 100-entry LRU cache by (code, theme)", () => {
    for (let i = 0; i < 105; i += 1) {
      setCachedMermaidSvg(`graph TD; A${i}-->B${i}`, "neutral", `<svg>${i}</svg>`);
      if (i === 0) {
        // Touch entry 0 at step 1, so entry 1..5 become older when we exceed 100
      }
    }
    assert.equal(getMermaidCacheSize(), 100);
    // Earliest entries 0..4 should have been evicted
    assert.equal(getCachedMermaidSvg("graph TD; A0-->B0", "neutral"), null);
    assert.equal(getCachedMermaidSvg("graph TD; A4-->B4", "neutral"), null);
    assert.equal(getCachedMermaidSvg("graph TD; A5-->B5", "neutral"), "<svg>5</svg>");

    // Access A5 to refresh its LRU position, then insert one more -> A6 should evict instead of A5
    setCachedMermaidSvg("graph TD; A105-->B105", "neutral", "<svg>105</svg>");
    assert.equal(getCachedMermaidSvg("graph TD; A5-->B5", "neutral"), "<svg>5</svg>");
    assert.equal(getCachedMermaidSvg("graph TD; A6-->B6", "neutral"), null);
  });

  it("returns cached SVG from renderMermaidSvg and falls back cleanly in Node without DOM", async () => {
    const empty = await renderMermaidSvg("   ");
    assert.equal("error" in empty, true);

    const noDom = await renderMermaidSvg("flowchart TD\n  A --> B");
    assert.equal("error" in noDom, true);
    if ("error" in noDom) {
      assert.match(noDom.error, /browser DOM/i);
    }

    setCachedMermaidSvg("flowchart TD\n  A --> B", "neutral", "<svg><g /></svg>");
    const hit = await renderMermaidSvg("  flowchart TD\r\n  A --> B  ");
    assert.deepEqual(hit, { svg: "<svg><g /></svg>" });
  });
});
