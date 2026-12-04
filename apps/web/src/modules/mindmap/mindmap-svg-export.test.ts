import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderMindmapsToSvgMarkup, renderSingleMindmapSvg } from "./mindmap-svg-export.ts";
import { addChildNode, attachCardToNode, createMindmap, toggleCollapseNode } from "./model/mindmap-ops.ts";

describe("mindmap SVG export", () => {
  it("exports XML-escaped SVG with edges, hierarchy nodes, linked card preview, and collapsed badge", () => {
    let mm = createMindmap({
      x: 50,
      y: 80,
      rootText: "A & B <Core>",
      id: "mm-svg-1",
      rootId: "r",
    });
    mm = addChildNode(mm, "r", { text: 'Branch "1"', id: "b1", branchColor: "green" }).mindmap;
    mm = addChildNode(mm, "b1", { text: "Hidden Child", id: "h1" }).mindmap;
    mm = toggleCollapseNode(mm, "b1", true);
    mm = attachCardToNode(mm, "r", {
      noteId: "note-9",
      text: "Fallback",
      highlightColor: "yellow",
      id: "card-1",
    }).mindmap;

    const svg = renderSingleMindmapSvg(mm, {
      backgroundColor: "#f7f7f8",
      resolveCardPreview: (noteId) =>
        noteId === "note-9"
          ? {
              noteId,
              title: "PDF Quote <1>",
              excerpt: "Important finding & evidence",
              highlightColor: "yellow",
              sourceLocationLabel: "p. 4",
            }
          : null,
    });

    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(svg.endsWith("</svg>"));
    assert.ok(svg.includes("A &amp; B &lt;Core&gt;"));
    assert.ok(svg.includes("Branch &quot;1&quot;"));
    assert.ok(svg.includes("PDF Quote &lt;1&gt;"));
    assert.ok(svg.includes("Important finding &amp;"));
    assert.ok(svg.includes("evidence"));
    assert.ok(svg.includes("p. 4"));
    assert.ok(svg.includes("+1")); // collapsed badge count
    assert.ok(!svg.includes("Hidden Child"));
  });

  it("handles empty mindmaps array gracefully", () => {
    const res = renderMindmapsToSvgMarkup([]);
    assert.equal(res.bounds.width, 0);
    assert.equal(res.markup, '<g data-notespace-mindmaps="true"></g>');
  });
});
