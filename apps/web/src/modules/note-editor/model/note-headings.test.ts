import assert from "node:assert/strict";
import test from "node:test";
import { isValidNoteBlockId, type NoteDocument } from "../../../entities/note.ts";
import { extractDocHeadings } from "./note-doc-helpers.ts";
import { extractMarkdownHeadings, extractNoteHeadings } from "./note-headings.ts";

test("extractDocHeadings and extractNoteHeadings extract H1-H6 headings, toggle headings, blockId, and ancestorToggleIds", () => {
  const doc: NoteDocument = {
    type: "doc",
    version: 2,
    content: [
      { type: "heading", attrs: { blockId: "h1-top", level: 1 }, content: [{ type: "text", text: "Transport Layer" }] },
      { type: "paragraph", attrs: { blockId: "p-body" }, content: [{ type: "text", text: "Body text" }] },
      { type: "heading", attrs: { blockId: "h2-tcp", level: 2 }, content: [{ type: "text", text: "TCP Handshake" }] },
      {
        type: "toggle",
        attrs: { blockId: "tog-h3", open: false, headingLevel: 3 },
        content: [
          { type: "toggleSummary", content: [{ type: "text", text: "SYN-ACK Details" }] },
          {
            type: "toggleContent",
            content: [
              { type: "heading", attrs: { blockId: "h4-deep", level: 4 }, content: [{ type: "text", text: "Sequence Numbers" }] },
              {
                type: "toggle",
                attrs: { blockId: "tog-plain", open: false, headingLevel: 0 },
                content: [
                  { type: "toggleSummary", content: [{ type: "text", text: "Plain toggle (not a heading)" }] },
                  {
                    type: "toggleContent",
                    content: [
                      { type: "heading", attrs: { blockId: "h5-nested", level: 5 }, content: [{ type: "text", text: "Window Scaling" }] },
                      {
                        type: "toggle",
                        attrs: { blockId: "tog-h6", open: true, headingLevel: 6 },
                        content: [
                          { type: "toggleSummary", content: [{ type: "text", text: "MSS Option" }] },
                          { type: "toggleContent", content: [{ type: "paragraph", attrs: { blockId: "p-leaf" } }] },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  assert.deepEqual(extractDocHeadings(doc), [
    { blockId: "h1-top", level: 1, text: "Transport Layer", isToggleHeading: false, ancestorToggleIds: [] },
    { blockId: "h2-tcp", level: 2, text: "TCP Handshake", isToggleHeading: false, ancestorToggleIds: [] },
    { blockId: "tog-h3", level: 3, text: "SYN-ACK Details", isToggleHeading: true, ancestorToggleIds: [] },
    { blockId: "h4-deep", level: 4, text: "Sequence Numbers", isToggleHeading: false, ancestorToggleIds: ["tog-h3"] },
    { blockId: "h5-nested", level: 5, text: "Window Scaling", isToggleHeading: false, ancestorToggleIds: ["tog-h3", "tog-plain"] },
    { blockId: "tog-h6", level: 6, text: "MSS Option", isToggleHeading: true, ancestorToggleIds: ["tog-h3", "tog-plain"] },
  ]);

  assert.deepEqual(extractNoteHeadings(doc), [
    { depth: 1, level: 1, text: "Transport Layer", blockId: "h1-top", isToggleHeading: false, ancestorToggleIds: [] },
    { depth: 2, level: 2, text: "TCP Handshake", blockId: "h2-tcp", isToggleHeading: false, ancestorToggleIds: [] },
    { depth: 3, level: 3, text: "SYN-ACK Details", blockId: "tog-h3", isToggleHeading: true, ancestorToggleIds: [] },
    { depth: 4, level: 4, text: "Sequence Numbers", blockId: "h4-deep", isToggleHeading: false, ancestorToggleIds: ["tog-h3"] },
    { depth: 5, level: 5, text: "Window Scaling", blockId: "h5-nested", isToggleHeading: false, ancestorToggleIds: ["tog-h3", "tog-plain"] },
    { depth: 6, level: 6, text: "MSS Option", blockId: "tog-h6", isToggleHeading: true, ancestorToggleIds: ["tog-h3", "tog-plain"] },
  ]);
});

test("extractMarkdownHeadings supports legacy Markdown and raw strings including H1-H6, explicit blockIds, and toggle headings", () => {
  const md = [
    "# Transport Layer ^h-top",
    "",
    "Body text",
    "",
    "<details>",
    "<summary>## Expandable Section</summary>",
    "",
    "#### Deep detail ^h-deep",
    "",
    "</details>",
    "",
    "^tog-sec",
    "",
    "###### Leaf Heading",
  ].join("\n");

  const headings = extractMarkdownHeadings({ type: "markdown", text: md });
  assert.equal(headings.length, 4);

  assert.deepEqual(headings[0], {
    depth: 1,
    level: 1,
    text: "Transport Layer",
    blockId: "h-top",
    isToggleHeading: false,
    ancestorToggleIds: [],
  });
  assert.deepEqual(headings[1], {
    depth: 2,
    level: 2,
    text: "Expandable Section",
    blockId: "tog-sec",
    isToggleHeading: true,
    ancestorToggleIds: [],
  });
  assert.deepEqual(headings[2], {
    depth: 4,
    level: 4,
    text: "Deep detail",
    blockId: "h-deep",
    isToggleHeading: false,
    ancestorToggleIds: ["tog-sec"],
  });
  assert.equal(headings[3].depth, 6);
  assert.equal(headings[3].level, 6);
  assert.equal(headings[3].text, "Leaf Heading");
  assert.equal(headings[3].isToggleHeading, false);
  assert.deepEqual(headings[3].ancestorToggleIds, []);
  assert.equal(isValidNoteBlockId(headings[3].blockId), true);
});

test("extractMarkdownHeadings and extractDocHeadings return empty array for empty documents", () => {
  assert.deepEqual(extractMarkdownHeadings({ type: "markdown", text: "   " }), []);
  assert.deepEqual(extractMarkdownHeadings("   "), []);
  assert.deepEqual(extractMarkdownHeadings(null), []);
  assert.deepEqual(extractMarkdownHeadings(undefined), []);
  assert.deepEqual(extractDocHeadings(null), []);
  assert.deepEqual(extractDocHeadings({ type: "doc", version: 2, content: [{ type: "paragraph", attrs: { blockId: "p1" } }] }), []);
});
