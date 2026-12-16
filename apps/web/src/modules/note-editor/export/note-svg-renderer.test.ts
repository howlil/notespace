import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { NoteDocument } from "../../../entities/note.ts";
import { clearMermaidCache, setCachedMermaidSvg } from "../lib/note-mermaid.ts";
import { renderNoteDocumentSvgBody } from "./note-svg-renderer.ts";

describe("note-svg-renderer", () => {
  beforeEach(() => {
    clearMermaidCache();
  });

  it("renders v2 NoteDocument headings, lists, todos, toggles, callouts, math, tables, bookmarks, and references", () => {
    const refDoc: NoteDocument = {
      type: "doc",
      version: 2,
      content: [
        { type: "heading", attrs: { blockId: "r_h1", level: 1 }, content: [{ type: "text", text: "Live Target Note" }] },
        { type: "paragraph", attrs: { blockId: "r_b1" }, content: [{ type: "text", text: "Quoted target block excerpt" }] },
      ],
    };

    const doc: NoteDocument = {
      type: "doc",
      version: 2,
      content: [
        { type: "heading", attrs: { blockId: "b_1", level: 1 }, content: [{ type: "text", text: "Architecture" }] },
        {
          type: "paragraph",
          attrs: { blockId: "b_2" },
          content: [
            { type: "text", text: "Cost is " },
            { type: "inlineMath", attrs: { latex: "O(n \\log n)" } },
            { type: "text", text: " per " },
            { type: "noteReference", attrs: { targetType: "note", targetId: "target-1", label: "Stale Name" } },
          ],
        },
        {
          type: "orderedList",
          attrs: { blockId: "b_3", start: 1, listStyle: "lower-alpha" },
          content: [
            { type: "listItem", attrs: { blockId: "b_3a" }, content: [{ type: "paragraph", attrs: { blockId: "b_3ap" }, content: [{ type: "text", text: "Alpha item" }] }] },
            { type: "listItem", attrs: { blockId: "b_3b" }, content: [{ type: "paragraph", attrs: { blockId: "b_3bp" }, content: [{ type: "text", text: "Beta item" }] }] },
          ],
        },
        {
          type: "taskList",
          attrs: { blockId: "b_4" },
          content: [
            { type: "taskItem", attrs: { blockId: "b_4a", checked: false }, content: [{ type: "paragraph", attrs: { blockId: "b_4ap" }, content: [{ type: "text", text: "Open task" }] }] },
            { type: "taskItem", attrs: { blockId: "b_4b", checked: true }, content: [{ type: "paragraph", attrs: { blockId: "b_4bp" }, content: [{ type: "text", text: "Done task" }] }] },
          ],
        },
        {
          type: "toggle",
          attrs: { blockId: "b_5", open: true, headingLevel: 2 },
          content: [
            { type: "toggleSummary", content: [{ type: "text", text: "Open Toggle Heading" }] },
            { type: "toggleContent", content: [{ type: "paragraph", attrs: { blockId: "b_5p" }, content: [{ type: "text", text: "Visible toggle body" }] }] },
          ],
        },
        {
          type: "toggle",
          attrs: { blockId: "b_6", open: false },
          content: [
            { type: "toggleSummary", content: [{ type: "text", text: "Collapsed Toggle" }] },
            { type: "toggleContent", content: [{ type: "paragraph", attrs: { blockId: "b_6p" }, content: [{ type: "text", text: "Hidden toggle body" }] }] },
          ],
        },
        {
          type: "blockquote",
          attrs: { blockId: "b_7", calloutTone: "warning" },
          content: [{ type: "paragraph", attrs: { blockId: "b_7p" }, content: [{ type: "text", text: "Watch lock contention" }] }],
        },
        { type: "mathBlock", attrs: { blockId: "b_8", latex: "E = mc^2" } },
        {
          type: "table",
          attrs: { blockId: "b_9" },
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [{ type: "paragraph", attrs: { blockId: "b_9h1" }, content: [{ type: "text", text: "Node" }] }] },
                { type: "tableHeader", content: [{ type: "paragraph", attrs: { blockId: "b_9h2" }, content: [{ type: "text", text: "Role" }] }] },
              ],
            },
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [{ type: "paragraph", attrs: { blockId: "b_9c1" }, content: [{ type: "text", text: "n1" }] }] },
                { type: "tableCell", content: [{ type: "paragraph", attrs: { blockId: "b_9c2" }, content: [{ type: "text", text: "Leader" }] }] },
              ],
            },
          ],
        },
        {
          type: "bookmarkBlock",
          attrs: {
            blockId: "b_10",
            url: "https://example.com/spec",
            title: "Design Spec",
            description: "Canonical v2 specification",
          },
        },
        {
          type: "embedBlock",
          attrs: { blockId: "b_11", targetType: "note", targetNoteId: "target-1", label: "Old Embed Title" },
        },
        {
          type: "embedBlock",
          attrs: { blockId: "b_12", targetType: "block", targetNoteId: "target-1", targetBlockId: "r_b1" },
        },
      ],
    };

    const body = renderNoteDocumentSvgBody({
      doc,
      compact: false,
      dark: false,
      cardY: 0,
      height: 1200,
      contentX: 14,
      contentWidth: 320,
      paddingY: 12,
      noteDocuments: { "target-1": refDoc },
      tags: ["design", { name: "release" }],
      properties: [{ name: "Status", value: "Ready" }],
    });

    assert.ok(body.includes("#design"));
    assert.ok(body.includes("#release"));
    assert.ok(body.includes("Status: Ready"));
    assert.ok(body.includes("Architecture"));
    assert.ok(body.includes("O(n \\log n)"));
    assert.ok(body.includes("Live Target Note"));
    assert.ok(body.includes("a. "));
    assert.ok(body.includes("Alpha item"));
    assert.ok(body.includes("b. "));
    assert.ok(body.includes("☐ "));
    assert.ok(body.includes("☑ "));
    assert.ok(body.includes("▾ "));
    assert.ok(body.includes("Open Toggle Heading"));
    assert.ok(body.includes("Visible toggle body"));
    assert.ok(body.includes("▸ "));
    assert.ok(body.includes("Collapsed Toggle"));
    assert.equal(body.includes("Hidden toggle body"), false);
    assert.ok(body.includes("Watch lock contention"));
    assert.ok(body.includes("E = mc^2"));
    assert.ok(body.includes("Node | Role"));
    assert.ok(body.includes("n1 | Leader"));
    assert.ok(body.includes("Design Spec"));
    assert.ok(body.includes("Canonical v2 specification"));
    assert.ok(body.includes("[Note: Live Target Note]"));
    assert.ok(body.includes("Quoted target block excerpt"));
  });

  it("embeds pre-fetched imageBlock data URLs as SVG <image> elements and falls back otherwise", () => {
    const assetSrc = "/api/workspaces/ws1/assets/img-1";
    const doc: NoteDocument = {
      type: "doc",
      version: 2,
      content: [{ type: "imageBlock", attrs: { blockId: "b_img", src: assetSrc, alt: "Diagram" } }],
    };
    const dataUrl = "data:image/png;base64,iVBORw0KGgo=";

    const withImage = renderNoteDocumentSvgBody({
      doc,
      compact: false,
      dark: false,
      cardY: 0,
      height: 300,
      contentX: 14,
      contentWidth: 280,
      paddingY: 12,
      imageDataUrls: { [assetSrc]: dataUrl },
    });
    assert.ok(withImage.includes("<image "));
    assert.ok(withImage.includes(dataUrl));
    assert.equal(withImage.includes("[Image: Diagram]"), false);

    const fallback = renderNoteDocumentSvgBody({
      doc,
      compact: false,
      dark: false,
      cardY: 0,
      height: 300,
      contentX: 14,
      contentWidth: 280,
      paddingY: 12,
    });
    assert.ok(fallback.includes("[Image: Diagram]"));
  });

  it("embeds Mermaid SVG snapshots for v2 mermaidBlock from options or LRU cache", () => {
    const code = "flowchart TD\n  A --> B";
    const doc: NoteDocument = {
      type: "doc",
      version: 2,
      content: [{ type: "mermaidBlock", attrs: { blockId: "b_m1", source: code, viewMode: "preview" } }],
    };
    const sampleSvg = '<svg viewBox="0 0 200 100"><rect width="200" height="100" /></svg>';

    setCachedMermaidSvg(code, "neutral", sampleSvg);
    const rendered = renderNoteDocumentSvgBody({
      doc,
      compact: false,
      dark: false,
      cardY: 0,
      height: 300,
      contentX: 14,
      contentWidth: 280,
      paddingY: 12,
    });
    assert.ok(rendered.includes("data:image/svg+xml;charset=utf-8,"));
    assert.ok(rendered.includes(encodeURIComponent('xmlns="http://www.w3.org/2000/svg"')));
  });

  it("normalizes legacy Markdown documents transparently via ensureNoteDocument", () => {
    const body = renderNoteDocumentSvgBody({
      doc: { type: "markdown", text: "# Legacy Title\n\nStill renders cleanly." },
      compact: false,
      dark: false,
      cardY: 0,
      height: 300,
      contentX: 14,
      contentWidth: 280,
      paddingY: 12,
    });
    assert.ok(body.includes("Legacy Title"));
    assert.ok(body.includes("Still renders cleanly."));
  });
});
