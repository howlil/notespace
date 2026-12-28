import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSourceText, normalizePageText, truncateOutlineTitleUtf8 } from "./pdf-source-text.ts";

describe("buildSourceText", () => {
  it("joins pages, collapses whitespace, drops soft hyphens and keeps 1-based page numbers", () => {
    const built = buildSourceText(["Hello\n  wor\u00adld", "  second   page "]);
    assert.deepEqual(built, {
      text: "Hello world\n\nsecond page",
      pages: [
        { page: 1, text: "Hello world" },
        { page: 2, text: "second page" },
      ],
      pagesIncluded: 2,
      truncated: false,
    });
  });

  it("counts blank (scanned) pages without shifting subsequent 1-based page numbers", () => {
    const built = buildSourceText(["", "   ", "text"]);
    assert.deepEqual(built, {
      text: "text",
      pages: [{ page: 3, text: "text" }],
      pagesIncluded: 3,
      truncated: false,
    });
  });

  it("stops at a page boundary when the byte limit would be exceeded", () => {
    const built = buildSourceText(["aaaa", "bbbb", "cccc"], 9);
    assert.equal(built.truncated, true);
    assert.equal(built.pagesIncluded, 1);
    assert.equal(built.text, "aaaa");
    assert.deepEqual(built.pages, [{ page: 1, text: "aaaa" }]);
  });

  it("measures bytes, not characters", () => {
    const built = buildSourceText(["日本語日本語"], 10);
    assert.equal(built.truncated, true);
    assert.equal(built.text, "");
    assert.deepEqual(built.pages, []);
    assert.equal(normalizePageText("a\u00a0 b"), "a b");
  });

  it("truncates outline titles by UTF-8 bytes without splitting multi-byte code points", () => {
    const encoder = new TextEncoder();
    const longCjk = "日本語タイトル".repeat(40);
    const truncated = truncateOutlineTitleUtf8(longCjk, 480);
    assert.ok(encoder.encode(truncated).length <= 480);
    assert.ok(truncated.length > 0);

    const emojiTitle = "📘".repeat(10); // 4 bytes each = 40 bytes
    assert.equal(truncateOutlineTitleUtf8(emojiTitle, 10), "📘📘");
  });
});
