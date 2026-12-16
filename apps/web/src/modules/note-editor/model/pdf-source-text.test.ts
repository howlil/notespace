import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSourceText, normalizePageText } from "./pdf-source-text.ts";

describe("buildSourceText", () => {
  it("joins pages, collapses whitespace and drops soft hyphens", () => {
    const built = buildSourceText(["Hello\n  wor\u00adld", "  second   page "]);
    assert.deepEqual(built, { text: "Hello world\n\nsecond page", pagesIncluded: 2, truncated: false });
  });

  it("counts blank (scanned) pages as included without adding separators", () => {
    const built = buildSourceText(["", "   ", "text"]);
    assert.deepEqual(built, { text: "text", pagesIncluded: 3, truncated: false });
  });

  it("stops at a page boundary when the byte limit would be exceeded", () => {
    const built = buildSourceText(["aaaa", "bbbb", "cccc"], 9);
    assert.equal(built.truncated, true);
    assert.equal(built.pagesIncluded, 1);
    assert.equal(built.text, "aaaa");
  });

  it("measures bytes, not characters", () => {
    const built = buildSourceText(["日本語日本語"], 10);
    assert.equal(built.truncated, true);
    assert.equal(built.text, "");
    assert.equal(normalizePageText("a\u00a0 b"), "a b");
  });
});
