import assert from "node:assert/strict";
import test from "node:test";
import { isNoteDocumentV2, isValidNoteBlockId, type NoteDocument } from "../../../../entities/note.ts";
import {
  blocksToMarkdown,
  ensureNoteDocument,
  MARKDOWN_EXPORT_POLICY,
  markdownToNoteDocument,
  noteDocumentToMarkdown,
} from "./note-markdown-codec.ts";

function deterministicGen() {
  let i = 0;
  return () => `id_${++i}`;
}

test("MARKDOWN_EXPORT_POLICY documents lossless and lossy-by-design conversions", () => {
  assert.equal(MARKDOWN_EXPORT_POLICY.version, 2);
  assert.ok(MARKDOWN_EXPORT_POLICY.losslessBlocks.includes("toggle"));
  assert.ok(MARKDOWN_EXPORT_POLICY.losslessMarks.includes("underline"));
  assert.ok(MARKDOWN_EXPORT_POLICY.lossyByDesign.table.includes("<<"));
});

test("markdownToNoteDocument parses headings H1-H6, paragraphs, inline marks, and ^blockId markers", () => {
  const md = [
    "# Main Title ^h_main",
    "",
    "### Subheading",
    "",
    "Hello **bold** *italic* ~~strike~~ `code` <u>under</u> <mark data-tone=\"green\">hi</mark> <span data-color=\"#ff5500\">hex</span> $E=mc^2$ ^p_1",
  ].join("\n");

  const doc = markdownToNoteDocument(md, { generateId: deterministicGen() });
  assert.equal(isNoteDocumentV2(doc), true);
  assert.equal(doc.content.length, 3);

  const h1 = doc.content[0];
  assert.equal(h1.type, "heading");
  assert.equal(h1.attrs.level, 1);
  assert.equal(h1.attrs.blockId, "h_main");
  assert.deepEqual(h1.content, [{ type: "text", text: "Main Title" }]);

  const h3 = doc.content[1];
  assert.equal(h3.type, "heading");
  assert.equal(h3.attrs.level, 3);

  const p = doc.content[2];
  assert.equal(p.type, "paragraph");
  assert.equal(p.attrs.blockId, "p_1");
  const inline = p.content ?? [];
  assert.ok(inline.some((n) => n.type === "text" && n.text === "bold" && n.marks?.some((m) => m.type === "bold")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "italic" && n.marks?.some((m) => m.type === "italic")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "strike" && n.marks?.some((m) => m.type === "strike")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "code" && n.marks?.some((m) => m.type === "code")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "under" && n.marks?.some((m) => m.type === "underline")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "hi" && n.marks?.some((m) => m.type === "highlight" && m.attrs.tone === "green")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "hex" && n.marks?.some((m) => m.type === "textColor" && m.attrs.color === "#ff5500")));
  assert.ok(inline.some((n) => n.type === "inlineMath" && n.attrs.latex === "E=mc^2"));

  // Round-trip back to Markdown
  const exported = noteDocumentToMarkdown(doc, { includeBlockIds: true });
  assert.ok(exported.includes("# Main Title ^h_main"));
  assert.ok(exported.includes("<u>under</u>"));
  assert.ok(exported.includes('<mark data-tone="green">hi</mark>'));
  assert.ok(exported.includes('<span data-color="#ff5500">hex</span>'));
  assert.ok(exported.includes("$E=mc^2$"));
  assert.ok(exported.includes("^p_1"));
});

test("markdownToNoteDocument parses bullet, decimal, lower-alpha, lower-roman, task, and nested lists", () => {
  const md = [
    "- Bullet one",
    "  - Nested bullet",
    "",
    "3. Third decimal",
    "4. Fourth decimal",
    "",
    "a. Alpha one",
    "b. Alpha two",
    "",
    "i. Roman one",
    "ii. Roman two",
    "iii. Roman three",
    "",
    "- [x] Done task ^task_1",
    "- [ ] Open task",
  ].join("\n");

  const doc = markdownToNoteDocument(md, { generateId: deterministicGen() });
  assert.equal(doc.content.length, 5);

  const bullet = doc.content[0];
  assert.equal(bullet.type, "bulletList");
  assert.equal(bullet.content[0].content.length, 2);
  assert.equal(bullet.content[0].content[1].type, "bulletList");

  const decimal = doc.content[1];
  assert.equal(decimal.type, "orderedList");
  assert.equal(decimal.attrs.start, 3);
  assert.equal(decimal.attrs.listStyle, "decimal");

  const alpha = doc.content[2];
  assert.equal(alpha.type, "orderedList");
  assert.equal(alpha.attrs.listStyle, "lower-alpha");
  assert.equal(alpha.content.length, 2);

  const roman = doc.content[3];
  assert.equal(roman.type, "orderedList");
  assert.equal(roman.attrs.listStyle, "lower-roman");
  assert.equal(roman.content.length, 3);

  const tasks = doc.content[4];
  assert.equal(tasks.type, "taskList");
  assert.equal(tasks.content[0].attrs.checked, true);
  assert.equal(tasks.content[0].attrs.blockId, "task_1");
  assert.equal(tasks.content[1].attrs.checked, false);

  const exported = noteDocumentToMarkdown(doc);
  assert.ok(exported.includes("3. Third decimal\n4. Fourth decimal"));
  assert.ok(exported.includes("a. Alpha one\nb. Alpha two"));
  assert.ok(exported.includes("i. Roman one\nii. Roman two\niii. Roman three"));
  assert.ok(exported.includes("- [x] Done task\n- [ ] Open task"));
});

test("markdownToNoteDocument parses toggles, toggle headings, blockquotes, callouts, hr, code, mermaid, and math blocks", () => {
  const md = [
    "<details open>",
    "<summary>## Expandable Section</summary>",
    "",
    "Inside toggle",
    "",
    "</details>",
    "",
    "^tog_1",
    "",
    "> [!warning]",
    "> Be careful",
    "",
    "> Plain quote",
    "",
    "---",
    "",
    "```ts",
    "const x = 42;",
    "```",
    "",
    "```mermaid",
    "graph TD",
    "  A --> B",
    "```",
    "",
    "$$",
    "\\sum_{i=1}^{n} i",
    "$$",
  ].join("\n");

  const doc = markdownToNoteDocument(md, { generateId: deterministicGen() });
  const types = doc.content.map((b) => b.type);
  assert.deepEqual(types, [
    "toggle",
    "blockquote",
    "blockquote",
    "horizontalRule",
    "codeBlock",
    "mermaidBlock",
    "mathBlock",
  ]);

  const toggle = doc.content[0];
  assert.equal(toggle.type, "toggle");
  assert.equal(toggle.attrs.blockId, "tog_1");
  assert.equal(toggle.attrs.open, true);
  assert.equal(toggle.attrs.headingLevel, 2);
  assert.deepEqual(toggle.content[0].content, [{ type: "text", text: "Expandable Section" }]);

  const callout = doc.content[1];
  assert.equal(callout.type, "blockquote");
  assert.equal(callout.attrs.calloutTone, "warning");

  const plainQuote = doc.content[2];
  assert.equal(plainQuote.type, "blockquote");
  assert.equal(plainQuote.attrs.calloutTone, undefined);

  const code = doc.content[4];
  assert.equal(code.type, "codeBlock");
  assert.equal(code.attrs.language, "ts");
  assert.deepEqual(code.content, [{ type: "text", text: "const x = 42;" }]);

  const mermaid = doc.content[5];
  assert.equal(mermaid.type, "mermaidBlock");
  assert.equal(mermaid.attrs.source, "graph TD\n  A --> B");
  assert.equal(mermaid.attrs.viewMode, "preview");

  const math = doc.content[6];
  assert.equal(math.type, "mathBlock");
  assert.equal(math.attrs.latex, "\\sum_{i=1}^{n} i");

  const exported = noteDocumentToMarkdown(doc);
  assert.ok(exported.includes("<details open>\n<summary>## Expandable Section</summary>"));
  assert.ok(exported.includes("> [!warning]\n> Be careful"));
  assert.ok(exported.includes("```mermaid\ngraph TD\n  A --> B\n```"));
  assert.ok(exported.includes("$$\n\\sum_{i=1}^{n} i\n$$"));
});

test("markdownToNoteDocument parses GFM tables including << colspan sentinel and alignment, and serializes colspan + rowspan safely", () => {
  const md = [
    "| Name | Score | Notes |",
    "| :--- | :---: | ---: |",
    "| Alice | << | Top |",
    "| Bob | 90 | Good |",
  ].join("\n");

  const doc = markdownToNoteDocument(md, { generateId: deterministicGen() });
  assert.equal(doc.content.length, 1);
  const table = doc.content[0];
  assert.equal(table.type, "table");
  assert.equal(table.content.length, 3);
  assert.equal(table.content[0].content[0].attrs?.textAlign, "left");
  assert.equal(table.content[0].content[1].attrs?.textAlign, "center");
  assert.equal(table.content[0].content[2].attrs?.textAlign, "right");

  // Row 1 merged Alice + << into colspan 2
  assert.equal(table.content[1].content.length, 2);
  assert.equal(table.content[1].content[0].attrs?.colspan, 2);

  const exported = noteDocumentToMarkdown(doc);
  assert.equal(
    exported,
    [
      "| Name | Score | Notes |",
      "| :--- | :---: | ---: |",
      "| Alice | << | Top |",
      "| Bob | 90 | Good |",
    ].join("\n"),
  );

  // Rowspan export never drops subsequent row cell text
  const rowspanDoc: NoteDocument = {
    type: "doc",
    version: 2,
    content: [
      {
        type: "table",
        attrs: { blockId: "t1" },
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [{ type: "paragraph", attrs: { blockId: "h1" }, content: [{ type: "text", text: "Group" }] }] },
              { type: "tableHeader", content: [{ type: "paragraph", attrs: { blockId: "h2" }, content: [{ type: "text", text: "Item" }] }] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", attrs: { rowspan: 2, backgroundColor: "#fef3c7" }, content: [{ type: "paragraph", attrs: { blockId: "c1" }, content: [{ type: "text", text: "A" }] }] },
              { type: "tableCell", content: [{ type: "paragraph", attrs: { blockId: "c2" }, content: [{ type: "text", text: "First" }] }] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [{ type: "paragraph", attrs: { blockId: "c3" }, content: [{ type: "text", text: "Second" }] }] },
            ],
          },
        ],
      },
    ],
  };
  const rowspanMd = noteDocumentToMarkdown(rowspanDoc);
  assert.ok(rowspanMd.includes("| A | First |"));
  assert.ok(rowspanMd.includes("|  | Second |"));
});

test("markdownToNoteDocument parses images, media links, internal references, embeds, and rejects unsafe links", () => {
  const md = [
    "![Diagram](/api/workspaces/ws1/assets/img_1#w=480 \"Architecture\")",
    "",
    "[video: Keynote](/api/workspaces/ws1/assets/vid_1#w=640)",
    "",
    "[audio: Podcast](/api/workspaces/ws1/assets/aud_1)",
    "",
    "[pdf-card: Spec PDF](/cards/pdf_note_1)",
    "",
    "[file: Data.csv](/api/workspaces/ws1/assets/file_1)",
    "",
    "[video: Talk](https://www.youtube.com/watch?v=dQw4w9WgXcQ)",
    "",
    "![Embedded Note](/cards/note_99?blockId=b_42)",
    "",
    "See [Card](/cards/note_2), [Block](/cards/note_2?blockId=b_7), [Space](/workspaces/ws_5), [Journal](/cards/j_1?journalDate=2026-04-01), [Safe](https://example.com), and [Evil](javascript:alert(1)).",
  ].join("\n");

  const doc = markdownToNoteDocument(md, { generateId: deterministicGen() });
  assert.equal(doc.content[0].type, "imageBlock");
  assert.equal(doc.content[0].attrs.src, "/api/workspaces/ws1/assets/img_1");
  assert.equal(doc.content[0].attrs.width, 480);
  assert.equal(doc.content[0].attrs.assetId, "img_1");
  assert.equal(doc.content[0].attrs.caption, "Architecture");

  assert.equal(doc.content[1].type, "mediaBlock");
  assert.equal(doc.content[1].attrs.mediaType, "video");
  assert.equal(doc.content[1].attrs.width, 640);

  assert.equal(doc.content[2].type, "mediaBlock");
  assert.equal(doc.content[2].attrs.mediaType, "audio");

  assert.equal(doc.content[3].type, "mediaBlock");
  assert.equal(doc.content[3].attrs.mediaType, "pdf");
  assert.equal(doc.content[3].attrs.noteId, "pdf_note_1");

  assert.equal(doc.content[4].type, "mediaBlock");
  assert.equal(doc.content[4].attrs.mediaType, "file");
  assert.equal(doc.content[4].attrs.assetId, "file_1");

  assert.equal(doc.content[5].type, "mediaBlock");
  assert.equal(doc.content[5].attrs.mediaType, "embed");

  assert.equal(doc.content[6].type, "embedBlock");
  assert.equal(doc.content[6].attrs.targetType, "block");
  assert.equal(doc.content[6].attrs.targetNoteId, "note_99");
  assert.equal(doc.content[6].attrs.targetBlockId, "b_42");

  const refPara = doc.content[7];
  assert.equal(refPara.type, "paragraph");
  const refs = (refPara.content ?? []).filter((n) => n.type === "noteReference");
  assert.equal(refs.length, 4);
  assert.equal(refs[0].attrs.targetType, "note");
  assert.equal(refs[1].attrs.targetType, "block");
  assert.equal(refs[1].attrs.targetBlockId, "b_7");
  assert.equal(refs[2].attrs.targetType, "workspace");
  assert.equal(refs[3].attrs.targetType, "date");
  assert.equal(refs[3].attrs.date, "2026-04-01");

  // Safe external link kept, unsafe javascript: link stripped to plain text
  const safeLink = (refPara.content ?? []).find((n) => n.type === "text" && n.text === "Safe");
  assert.ok(safeLink?.type === "text" && safeLink.marks?.some((m) => m.type === "link" && m.attrs.href === "https://example.com"));
  const evilText = (refPara.content ?? []).find((n) => n.type === "text" && n.text.includes("Evil"));
  assert.ok(evilText?.type === "text" && !evilText.marks?.some((m) => m.type === "link"));

  // Round-trip export checks
  const exported = noteDocumentToMarkdown(doc);
  assert.ok(exported.includes("![Embedded Note](/cards/note_99?blockId=b_42)"));
  assert.ok(exported.includes("[Card](/cards/note_2)"));
  assert.ok(exported.includes("[Block](/cards/note_2?blockId=b_7)"));
  assert.ok(exported.includes("[Space](/workspaces/ws_5)"));
  assert.ok(exported.includes("[Journal](/cards/j_1?journalDate=2026-04-01)"));
  assert.ok(exported.includes("[pdf-card: Spec PDF](/cards/pdf_note_1)"));
});

test("blocksToMarkdown exports bookmarkBlock and honors referencedBlockIds selectively", () => {
  const blocks: NoteDocument["content"] = [
    { type: "paragraph", attrs: { blockId: "keep_ref" }, content: [{ type: "text", text: "Referenced" }] },
    { type: "paragraph", attrs: { blockId: "unreferenced" }, content: [{ type: "text", text: "Normal" }] },
    {
      type: "bookmarkBlock",
      attrs: {
        blockId: "bm_1",
        url: "https://notespace.app",
        title: "Notespace",
        description: "Local-first canvas workspace",
      },
    },
  ];
  const md = blocksToMarkdown(blocks, { referencedBlockIds: new Set(["keep_ref"]) });
  assert.equal(
    md,
    "Referenced ^keep_ref\n\nNormal\n\n[Notespace](https://notespace.app)\nLocal-first canvas workspace",
  );
});

test("ensureNoteDocument normalizes v2 docs, legacy markdown docs, raw strings, and invalid values", () => {
  const fromLegacy = ensureNoteDocument({ type: "markdown", text: "# Legacy Title\n\nBody" });
  assert.equal(isNoteDocumentV2(fromLegacy), true);
  assert.equal(fromLegacy.content[0].type, "heading");

  const fromString = ensureNoteDocument("Hello **world**");
  assert.equal(isNoteDocumentV2(fromString), true);
  assert.equal(fromString.content[0].type, "paragraph");

  const dupV2: NoteDocument = {
    type: "doc",
    version: 2,
    content: [
      { type: "paragraph", attrs: { blockId: "dup" }, content: [{ type: "text", text: "1" }] },
      { type: "paragraph", attrs: { blockId: "dup" }, content: [{ type: "text", text: "2" }] },
    ],
  };
  const normalized = ensureNoteDocument(dupV2);
  assert.equal(normalized.content[0].attrs.blockId, "dup");
  assert.notEqual(normalized.content[1].attrs.blockId, "dup");
  assert.equal(isValidNoteBlockId(normalized.content[1].attrs.blockId), true);

  const fromInvalid = ensureNoteDocument(null);
  assert.equal(isNoteDocumentV2(fromInvalid), true);
  assert.equal(fromInvalid.content.length, 1);
});
