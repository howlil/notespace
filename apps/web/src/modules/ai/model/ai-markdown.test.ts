import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseMarkdownWithMath, splitInlineMath } from "./ai-markdown.ts";

describe("ai-markdown", () => {
  it("parses headings, lists, tables, fenced code blocks, and display math blocks", () => {
    const md = [
      "## Ringkasan Raft",
      "",
      "- Leader election",
      "- Log replication",
      "",
      "$$",
      "Q_1 \\cap Q_2 \\neq \\emptyset",
      "$$",
      "",
      "```go",
      "fmt.Println(\"ok\")",
      "```",
    ].join("\n");

    const segs = parseMarkdownWithMath(md);
    assert.equal(segs.length, 3);
    assert.equal(segs[0].kind, "markdown");
    assert.equal(segs[1].kind, "math_block");
    if (segs[1].kind === "math_block") {
      assert.equal(segs[1].latex, "Q_1 \\cap Q_2 \\neq \\emptyset");
    }
    assert.equal(segs[2].kind, "markdown");
  });

  it("does not treat $$ inside fenced code blocks as math", () => {
    const md = ["```bash", "echo $$", "```"].join("\n");
    const segs = parseMarkdownWithMath(md);
    assert.equal(segs.length, 1);
    assert.equal(segs[0].kind, "markdown");
  });

  it("splits inline math while preserving plain currency numbers", () => {
    assert.deepEqual(splitInlineMath("Kompleksitas $O(n \\log n)$ sangat cepat."), [
      { kind: "text", text: "Kompleksitas " },
      { kind: "math_inline", latex: "O(n \\log n)" },
      { kind: "text", text: " sangat cepat." },
    ]);
    assert.deepEqual(splitInlineMath("Harganya $50 saja"), [
      { kind: "text", text: "Harganya $50 saja" },
    ]);
  });
});
