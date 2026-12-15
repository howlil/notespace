import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { captureQuoteContext, verifyTextAnchor } from "./pdf-anchor.ts";
import type { NormalizedRect, PageTextSpanGeometry } from "./pdf-geometry.ts";

function line(text: string, y: number, hasEOL = true): PageTextSpanGeometry {
  return { text, rect: { x: 0.1, y, width: text.length * 0.01, height: 0.02 }, hasEOL };
}

const page: PageTextSpanGeometry[] = [
  line("The main claim holds under load.", 0.1),
  line("A repeated claim appears here.", 0.3),
  line("The main claim holds in theory.", 0.5),
];

// Rect of "claim" on the first line ("The main " = 9 chars).
const firstClaim: NormalizedRect[] = [{ x: 0.1 + 0.09, y: 0.1, width: 0.05, height: 0.02 }];
const thirdClaim: NormalizedRect[] = [{ x: 0.1 + 0.09, y: 0.5, width: 0.05, height: 0.02 }];

describe("captureQuoteContext", () => {
  it("captures context of the occurrence under the selection, not the first occurrence", () => {
    const ctx = captureQuoteContext(page, "claim", thirdClaim);
    assert.match(ctx.prefix, /The main $/);
    assert.match(ctx.suffix, /^ holds in theory/);
  });

  it("returns empty context without a text layer or when nothing matches the selection", () => {
    assert.deepEqual(captureQuoteContext([], "claim", firstClaim), { prefix: "", suffix: "" });
    assert.deepEqual(captureQuoteContext(page, "absent", firstClaim), { prefix: "", suffix: "" });
  });
});

describe("verifyTextAnchor", () => {
  it("verifies a quote at its stored geometry with context", () => {
    const ctx = captureQuoteContext(page, "claim", firstClaim);
    assert.equal(verifyTextAnchor({ quote: "claim", ...ctx, rects: firstClaim }, page), "verified");
  });

  it("verifies legacy anchors (no context) when the quote sits at the stored geometry", () => {
    assert.equal(verifyTextAnchor({ quote: "claim", rects: firstClaim }, page), "verified");
  });

  it("is unresolved when the text moved: never relocates to another occurrence", () => {
    const shifted: PageTextSpanGeometry[] = [line("Preface line.", 0.1), ...page.slice(1)];
    assert.equal(verifyTextAnchor({ quote: "claim", rects: firstClaim }, shifted), "unresolved");
  });

  it("is unresolved when the context disagrees at the same geometry", () => {
    assert.equal(
      verifyTextAnchor({ quote: "claim", prefix: "a completely different", suffix: "", rects: firstClaim }, page),
      "unresolved",
    );
  });

  it("reports revision-changed before looking at text, even if text still matches", () => {
    assert.equal(
      verifyTextAnchor({ quote: "claim", rects: firstClaim, sourceRevision: "changed" }, page),
      "revision-changed",
    );
    assert.equal(verifyTextAnchor({ quote: "claim", rects: firstClaim, sourceRevision: "missing" }, page), "revision-changed");
  });

  it("stays unverified (not wrong) on pages without a text layer", () => {
    assert.equal(verifyTextAnchor({ quote: "claim", rects: firstClaim }, []), "unverified");
  });

  it("tolerates whitespace and case differences in quote and context", () => {
    const ctx = { prefix: "THE   MAIN", suffix: "holds  under" };
    assert.equal(verifyTextAnchor({ quote: "Claim", ...ctx, rects: firstClaim }, page), "verified");
  });
});

describe("anchorWarningMessage", () => {
  it("only warns for anchors that cannot be trusted", async () => {
    const { anchorWarningMessage } = await import("./pdf-anchor.ts");
    assert.match(anchorWarningMessage("revision-changed") ?? "", /source file changed/);
    assert.match(anchorWarningMessage("unresolved") ?? "", /not found/);
    assert.equal(anchorWarningMessage("verified"), null);
    assert.equal(anchorWarningMessage("unverified"), null);
  });
});
