import assert from "node:assert/strict";
import test from "node:test";
import { notePlainText, type NoteDocument } from "../../../../entities/note.ts";
import {
  extractDocHeadings,
  extractPrimaryMediaFromDoc,
  findBlockById,
  findBlockPreviewInDoc,
  joinCardDocTitleAndBody,
  restorePrimaryMediaInDoc,
  sanitizeExternalHtmlToDoc,
  searchDocMatches,
  splitCardDocTitleAndBody,
  stripPrimaryMediaFromDoc,
  toggleCollapseInDoc,
  toggleTaskInDoc,
  updateDocBlockById,
} from "./note-doc-helpers.ts";

function sampleDoc(): NoteDocument {
  return {
    type: "doc",
    version: 2,
    content: [
      { type: "heading", attrs: { blockId: "h1_main", level: 1 }, content: [{ type: "text", text: "Architecture Spec" }] },
      { type: "paragraph", attrs: { blockId: "p_intro" }, content: [{ type: "text", text: "Overview of Notespace v2." }] },
      {
        type: "toggle",
        attrs: { blockId: "tog_outer", open: false, headingLevel: 2 },
        content: [
          { type: "toggleSummary", content: [{ type: "text", text: "Storage Layer" }] },
          {
            type: "toggleContent",
            content: [
              { type: "heading", attrs: { blockId: "h3_inner", level: 3 }, content: [{ type: "text", text: "SQLite Schema" }] },
              { type: "codeBlock", attrs: { blockId: "code_1", language: "sql" }, content: [{ type: "text", text: "SELECT token FROM notes;" }] },
              { type: "mathBlock", attrs: { blockId: "math_1", latex: "\\alpha + token" } },
              { type: "mermaidBlock", attrs: { blockId: "merm_1", source: "graph LR\n  A[token] --> B", viewMode: "preview" } },
            ],
          },
        ],
      },
      {
        type: "taskList",
        attrs: { blockId: "tl_1" },
        content: [
          {
            type: "taskItem",
            attrs: { blockId: "ti_1", checked: false },
            content: [{ type: "paragraph", attrs: { blockId: "tp_1" }, content: [{ type: "text", text: "Write codec" }] }],
          },
          {
            type: "taskItem",
            attrs: { blockId: "ti_2", checked: true },
            content: [{ type: "paragraph", attrs: { blockId: "tp_2" }, content: [{ type: "text", text: "Write tests" }] }],
          },
        ],
      },
    ],
  };
}

test("extractDocHeadings extracts H1-H6 and toggle headings with ancestorToggleIds", () => {
  const headings = extractDocHeadings(sampleDoc());
  assert.deepEqual(headings, [
    { blockId: "h1_main", level: 1, text: "Architecture Spec", isToggleHeading: false, ancestorToggleIds: [] },
    { blockId: "tog_outer", level: 2, text: "Storage Layer", isToggleHeading: true, ancestorToggleIds: [] },
    { blockId: "h3_inner", level: 3, text: "SQLite Schema", isToggleHeading: false, ancestorToggleIds: ["tog_outer"] },
  ]);
});

test("findBlockById and findBlockPreviewInDoc locate nested blocks and report ancestorToggleIds", () => {
  const doc = sampleDoc();
  const found = findBlockById(doc, "code_1");
  assert.ok(found);
  assert.equal(found.node.type, "codeBlock");
  assert.deepEqual(found.ancestorToggleIds, ["tog_outer"]);
  assert.equal(findBlockPreviewInDoc(doc, "code_1"), "SELECT token FROM notes;");
  assert.equal(findBlockPreviewInDoc(doc, "missing_id"), null);
});

test("toggleTaskInDoc, toggleCollapseInDoc, and updateDocBlockById mutate immutably", () => {
  const doc = sampleDoc();

  // Toggle task by blockId
  const toggledById = toggleTaskInDoc(doc, { blockId: "ti_1" });
  const ti1 = findBlockById(toggledById, "ti_1")?.node;
  assert.equal(ti1?.type === "taskItem" && ti1.attrs.checked, true);
  // Original unchanged
  const origTi1 = findBlockById(doc, "ti_1")?.node;
  assert.equal(origTi1?.type === "taskItem" && origTi1.attrs.checked, false);

  // Toggle task by taskIndex
  const toggledByIndex = toggleTaskInDoc(toggledById, { taskIndex: 1 });
  const ti2 = findBlockById(toggledByIndex, "ti_2")?.node;
  assert.equal(ti2?.type === "taskItem" && ti2.attrs.checked, false);

  // Toggle collapse
  const opened = toggleCollapseInDoc(doc, "tog_outer");
  const tog = findBlockById(opened, "tog_outer")?.node;
  assert.equal(tog?.type === "toggle" && tog.attrs.open, true);

  // Update block by id & delete block by returning null
  const renamed = updateDocBlockById(doc, "p_intro", (node) => (
    node.type === "paragraph" ? { ...node, content: [{ type: "text", text: "Updated intro" }] } : node
  ));
  assert.equal(findBlockPreviewInDoc(renamed, "p_intro"), "Updated intro");

  const deleted = updateDocBlockById(doc, "p_intro", () => null);
  assert.equal(findBlockById(deleted, "p_intro"), null);
});

test("searchDocMatches searches codeBlock, mathBlock, mermaidBlock, and collapsed toggles with ancestorToggleIds", () => {
  const doc = sampleDoc();
  const matches = searchDocMatches(doc, "TOKEN");
  assert.equal(matches.length, 3);
  assert.deepEqual(
    matches.map((m) => ({ blockId: m.blockId, field: m.field, ancestorToggleIds: m.ancestorToggleIds })),
    [
      { blockId: "code_1", field: "code", ancestorToggleIds: ["tog_outer"] },
      { blockId: "math_1", field: "latex", ancestorToggleIds: ["tog_outer"] },
      { blockId: "merm_1", field: "mermaid", ancestorToggleIds: ["tog_outer"] },
    ],
  );

  const sensitive = searchDocMatches(doc, "TOKEN", { caseSensitive: true });
  assert.equal(sensitive.length, 0);
});

test("splitCardDocTitleAndBody and joinCardDocTitleAndBody preserve H1 blockId cleanly", () => {
  const doc = sampleDoc();
  const split = splitCardDocTitleAndBody(doc);
  assert.equal(split.title, "Architecture Spec");
  assert.equal(split.titleBlockId, "h1_main");
  assert.equal(split.titleKind, "heading");
  assert.equal(split.editableTitle, true);
  assert.equal(split.bodyDoc.content[0].attrs.blockId, "p_intro");

  const rejoined = joinCardDocTitleAndBody("Architecture Spec v2", split.bodyDoc, {
    titleBlockId: split.titleBlockId,
    titleKind: split.titleKind,
  });
  assert.equal(rejoined.content[0].type, "heading");
  assert.equal(rejoined.content[0].attrs.blockId, "h1_main");
  assert.equal(findBlockPreviewInDoc(rejoined, "h1_main"), "Architecture Spec v2");
  assert.equal(rejoined.content[1].attrs.blockId, "p_intro");

  // Non-title leading block (e.g. codeBlock) is marked non-editableTitle
  const codeFirstDoc: NoteDocument = {
    type: "doc",
    version: 2,
    content: [{ type: "codeBlock", attrs: { blockId: "c1" }, content: [{ type: "text", text: "x()" }] }],
  };
  const nonEditable = splitCardDocTitleAndBody(codeFirstDoc);
  assert.equal(nonEditable.editableTitle, false);
  assert.equal(nonEditable.bodyDoc, codeFirstDoc);
});

test("extractPrimaryMediaFromDoc, stripPrimaryMediaFromDoc, and restorePrimaryMediaInDoc preserve NoteSourcePanel flow", () => {
  const sourceDoc: NoteDocument = {
    type: "doc",
    version: 2,
    content: [
      {
        type: "mediaBlock",
        attrs: {
          blockId: "m_pdf",
          mediaType: "pdf",
          src: "/api/workspaces/ws1/assets/doc_1#page=4",
          title: "Research Paper",
        },
      },
      { type: "paragraph", attrs: { blockId: "n_1" }, content: [{ type: "text", text: "My study notes" }] },
    ],
  };

  const primary = extractPrimaryMediaFromDoc(sourceDoc);
  assert.deepEqual(primary, {
    mediaType: "pdf",
    label: "Research Paper",
    src: "/api/workspaces/ws1/assets/doc_1#page=4",
    page: 4,
  });

  const { primaryMedia, notesDoc } = stripPrimaryMediaFromDoc(sourceDoc);
  assert.equal(primaryMedia?.attrs.blockId, "m_pdf");
  assert.equal(notesDoc.content.length, 1);
  assert.equal(notesDoc.content[0].attrs.blockId, "n_1");

  const editedNotes: NoteDocument = {
    type: "doc",
    version: 2,
    content: [{ type: "paragraph", attrs: { blockId: "n_1" }, content: [{ type: "text", text: "Updated notes" }] }],
  };
  const restored = restorePrimaryMediaInDoc(editedNotes, primaryMedia);
  assert.equal(restored.content.length, 2);
  assert.equal(restored.content[0].type, "mediaBlock");
  assert.equal(restored.content[0].attrs.blockId, "m_pdf");
  // Restoring again does not duplicate
  assert.equal(restorePrimaryMediaInDoc(restored, primaryMedia).content.length, 2);
});

test("sanitizeExternalHtmlToDoc strips XSS vectors while preserving rich formatting, lists, tables, blockquotes, and code", () => {
  const dirtyHtml = `
    <html>
      <head><title>Secret</title><style>body { display: none; }</style></head>
      <body>
        <script>alert("xss")</script>
        <iframe src="https://evil.example/frame"></iframe>
        <h2 onclick="steal()">Safe Heading</h2>
        <p onmouseover="bad()">
          Hello <strong>bold</strong>, <em>italic</em>, <u>under</u>, <del>strike</del>, <code>fn()</code>,
          <a href="https://example.com" onclick="evil()">Good Link</a>,
          <a href="javascript:alert(1)">Bad JS</a>,
          <a href="vbscript:msgbox(1)">Bad VBS</a>,
          <a href="data:text/html,<script>alert(1)</script>">Bad Data</a>.
        </p>
        <blockquote><p>Quoted wisdom</p></blockquote>
        <ul>
          <li>First item</li>
          <li>Second item<ul><li>Nested item</li></ul></li>
        </ul>
        <pre><code class="language-python">def hi():\n    return 1</code></pre>
        <table>
          <thead><tr><th align="left">Col A</th><th align="right">Col B</th></tr></thead>
          <tbody><tr><td colspan="2">Merged cell</td></tr></tbody>
        </table>
        <img src="javascript:alert(1)" alt="bad" />
        <img src="https://example.com/pic.png" alt="Good Pic" width="320" />
      </body>
    </html>
  `;

  let seq = 0;
  const doc = sanitizeExternalHtmlToDoc(dirtyHtml, { generateId: () => `s_${++seq}` });
  const plain = notePlainText(doc);

  // Zero script/style/iframe/title leakage
  assert.equal(plain.includes("alert"), false);
  assert.equal(plain.includes("display: none"), false);
  assert.equal(plain.includes("Secret"), false);

  const types = doc.content.map((b) => b.type);
  assert.deepEqual(types, ["heading", "paragraph", "blockquote", "bulletList", "codeBlock", "table", "imageBlock"]);

  // Verify heading
  assert.equal(doc.content[0].type === "heading" && doc.content[0].attrs.level, 2);

  // Verify marks & link sanitization
  const para = doc.content[1];
  assert.equal(para.type, "paragraph");
  const inline = para.content ?? [];
  assert.ok(inline.some((n) => n.type === "text" && n.text === "bold" && n.marks?.some((m) => m.type === "bold")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "italic" && n.marks?.some((m) => m.type === "italic")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "under" && n.marks?.some((m) => m.type === "underline")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "strike" && n.marks?.some((m) => m.type === "strike")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "fn()" && n.marks?.some((m) => m.type === "code")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "Good Link" && n.marks?.some((m) => m.type === "link" && m.attrs.href === "https://example.com")));
  for (const dangerous of ["Bad JS", "Bad VBS", "Bad Data"]) {
    const node = inline.find((n) => n.type === "text" && n.text.includes(dangerous));
    assert.ok(node && node.type === "text", `kept safe text for ${dangerous}`);
    assert.equal(node.marks?.some((m) => m.type === "link") ?? false, false, `stripped unsafe href for ${dangerous}`);
  }

  // Verify codeBlock language
  const code = doc.content[4];
  assert.equal(code.type, "codeBlock");
  assert.equal(code.attrs.language, "python");
  assert.equal(code.content?.[0]?.text, "def hi():\n    return 1");

  // Verify table colspan & align
  const table = doc.content[5];
  assert.equal(table.type, "table");
  assert.equal(table.content[0].content[0].attrs?.textAlign, "left");
  assert.equal(table.content[0].content[1].attrs?.textAlign, "right");
  assert.equal(table.content[1].content[0].attrs?.colspan, 2);

  // Verify only safe image survived
  const img = doc.content[6];
  assert.equal(img.type, "imageBlock");
  assert.equal(img.attrs.src, "https://example.com/pic.png");
  assert.equal(img.attrs.width, 320);
});

test("sanitizeExternalHtmlToDoc preserves Level 2 rich text formatting (sup, sub, font-size, font-family, heading align)", () => {
  const html = `
    <h2 style="text-align: center">Centered Title</h2>
    <p>H<sub>2</sub>O and x<sup>2</sup> with <span style="font-size: 20px; font-family: Georgia, serif">Editorial</span></p>
  `;
  const doc = sanitizeExternalHtmlToDoc(html);
  assert.equal(doc.content.length, 2);
  const heading = doc.content[0];
  assert.equal(heading.type, "heading");
  assert.equal(heading.attrs.textAlign, "center");

  const para = doc.content[1];
  assert.equal(para.type, "paragraph");
  const inline = para.content ?? [];
  assert.ok(inline.some((n) => n.type === "text" && n.text === "2" && n.marks?.some((m) => m.type === "subscript")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "2" && n.marks?.some((m) => m.type === "superscript")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "Editorial" && n.marks?.some((m) => m.type === "fontSize" && m.attrs.size === "20px")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "Editorial" && n.marks?.some((m) => m.type === "fontFamily" && m.attrs.family === "serif")));
});
