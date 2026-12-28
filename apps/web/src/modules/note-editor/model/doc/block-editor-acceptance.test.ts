import assert from "node:assert/strict";
import test from "node:test";
import type { Note } from "../../../../platform/api/note-api";
import {
  areNoteDocumentsEqual,
  cloneBlocksWithFreshIds,
  ensureUniqueBlockIds,
  isNoteDocumentV2,
  isValidNoteBlockId,
  noteInlineText,
  notePlainText,
  type NoteBlockNode,
  type NoteDocument,
  type NoteHeadingNode,
  type NoteInlineNode,
  type NoteParagraphNode,
  type NoteToggleNode,
} from "../../../../entities/note.ts";
import {
  extractDocHeadings,
  findBlockById,
  sanitizeExternalHtmlToDoc,
  searchDocMatches,
  toggleCollapseInDoc,
  updateDocBlockById,
} from "./note-doc-helpers.ts";
import {
  ensureNoteDocument,
  MARKDOWN_EXPORT_POLICY,
  markdownToNoteDocument,
  noteDocumentToMarkdown,
} from "./note-markdown-codec.ts";
import {
  createCanvasNoteStore,
  type CanvasNoteStoreDeps,
  type NoteExternalUpdateEvent,
} from "../note-store.ts";

function makeGen(prefix = "acc") {
  let seq = 0;
  return () => `${prefix}_${++seq}`;
}

function collectAllBlockIds(blocks: readonly NoteBlockNode[], out: string[] = []): string[] {
  for (const block of blocks) {
    out.push(block.attrs.blockId);
    switch (block.type) {
      case "bulletList":
      case "orderedList":
      case "taskList":
      case "listItem":
      case "taskItem":
      case "blockquote":
        collectAllBlockIds(block.content, out);
        break;
      case "toggle":
        collectAllBlockIds(block.content[1].content, out);
        break;
      case "table":
        for (const row of block.content) {
          for (const cell of row.content) {
            collectAllBlockIds(cell.content, out);
          }
        }
        break;
      default:
        break;
    }
  }
  return out;
}

function makeNote(id: string, revision: number, document: NoteDocument): Note {
  return {
    id,
    schemaVersion: 2,
    revision,
    document,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

function makeManualTimers() {
  const callbacks = new Map<number, () => void>();
  let nextId = 0;
  return {
    setTimer: (cb: () => void) => {
      nextId += 1;
      callbacks.set(nextId, cb);
      return nextId;
    },
    clearTimer: (handle: unknown) => {
      callbacks.delete(handle as number);
    },
    runAll: () => {
      const pending = [...callbacks.values()];
      callbacks.clear();
      for (const cb of pending) cb();
    },
    get size() {
      return callbacks.size;
    },
  };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

// ============================================================================
// AC02 / AC04 / AC05 — Block Identity, Duplication, Reordering & Transforms
// ============================================================================

test("AC02/AC04/AC05: block identity stays stable across edits & reordering, duplication issues fresh unique blockIds, and transforms preserve inline marks", () => {
  const richInline: NoteInlineNode[] = [
    { type: "text", text: "Critical ", marks: [{ type: "bold" }] },
    { type: "text", text: "invariant", marks: [{ type: "italic" }, { type: "highlight", attrs: { tone: "yellow" } }] },
    { type: "text", text: " with " },
    { type: "text", text: "code()", marks: [{ type: "code" }] },
    { type: "text", text: " and " },
    { type: "text", text: "spec", marks: [{ type: "link", attrs: { href: "https://example.com/spec" } }] },
  ];

  const doc: NoteDocument = {
    type: "doc",
    version: 2,
    content: [
      { type: "heading", attrs: { blockId: "blk_h1", level: 1 }, content: [{ type: "text", text: "Overview" }] },
      { type: "paragraph", attrs: { blockId: "blk_p1" }, content: richInline },
      {
        type: "bulletList",
        attrs: { blockId: "blk_ul1" },
        content: [
          {
            type: "listItem",
            attrs: { blockId: "blk_li1" },
            content: [{ type: "paragraph", attrs: { blockId: "blk_lip1" }, content: [{ type: "text", text: "Item A" }] }],
          },
        ],
      },
    ],
  };

  // AC02/AC04: Reordering top-level blocks preserves their original blockIds exactly.
  const reordered: NoteDocument = ensureUniqueBlockIds(
    { type: "doc", version: 2, content: [doc.content[2], doc.content[0], doc.content[1]] },
    makeGen("reorder"),
  );
  assert.deepEqual(
    reordered.content.map((b) => b.attrs.blockId),
    ["blk_ul1", "blk_h1", "blk_p1"],
  );

  // AC04: Duplicating blocks via cloneBlocksWithFreshIds assigns brand-new unique valid blockIds everywhere.
  const originalIds = new Set(collectAllBlockIds(doc.content));
  const duplicated = cloneBlocksWithFreshIds(doc.content, makeGen("dup"));
  const duplicateIds = collectAllBlockIds(duplicated);
  assert.equal(duplicateIds.length, originalIds.size);
  assert.equal(new Set(duplicateIds).size, duplicateIds.length, "All cloned blockIds must be unique");
  for (const id of duplicateIds) {
    assert.equal(isValidNoteBlockId(id), true);
    assert.equal(originalIds.has(id), false, `Cloned id ${id} must not collide with original`);
  }

  // AC04: Merging blocks containing duplicate or malformed blockIds repairs collisions while preserving first valid owner.
  const collided: NoteDocument = {
    type: "doc",
    version: 2,
    content: [
      doc.content[1],
      { type: "paragraph", attrs: { blockId: "blk_p1" }, content: [{ type: "text", text: "Duplicate owner" }] },
      { type: "paragraph", attrs: { blockId: "bad id with spaces!" }, content: [{ type: "text", text: "Malformed id" }] },
    ],
  };
  const repaired = ensureUniqueBlockIds(collided, makeGen("fix"));
  assert.equal(repaired.content[0].attrs.blockId, "blk_p1");
  assert.notEqual(repaired.content[1].attrs.blockId, "blk_p1");
  assert.equal(isValidNoteBlockId(repaired.content[1].attrs.blockId), true);
  assert.equal(isValidNoteBlockId(repaired.content[2].attrs.blockId), true);
  assert.equal(new Set(collectAllBlockIds(repaired.content)).size, 3);

  // AC05: Transforming paragraph -> heading -> toggle heading -> paragraph preserves blockId, text, and inline marks.
  const asHeading = updateDocBlockById(doc, "blk_p1", (node): NoteHeadingNode => {
    assert.equal(node.type, "paragraph");
    return { type: "heading", attrs: { blockId: node.attrs.blockId, level: 2 }, content: node.content };
  });
  const headingNode = findBlockById(asHeading, "blk_p1")?.node;
  assert.equal(headingNode?.type, "heading");
  assert.equal(headingNode.attrs.level, 2);
  assert.deepEqual(headingNode.content, richInline);

  const asToggleHeading = updateDocBlockById(asHeading, "blk_p1", (node): NoteToggleNode => {
    assert.equal(node.type, "heading");
    return {
      type: "toggle",
      attrs: { blockId: node.attrs.blockId, open: true, headingLevel: node.attrs.level },
      content: [
        { type: "toggleSummary", content: node.content },
        { type: "toggleContent", content: [{ type: "paragraph", attrs: { blockId: "blk_child" } }] },
      ],
    };
  });
  const toggleNode = findBlockById(asToggleHeading, "blk_p1")?.node;
  assert.equal(toggleNode?.type, "toggle");
  assert.deepEqual(toggleNode.content[0].content, richInline);

  const backToParagraph = updateDocBlockById(asToggleHeading, "blk_p1", (node): NoteParagraphNode => {
    assert.equal(node.type, "toggle");
    return { type: "paragraph", attrs: { blockId: node.attrs.blockId }, content: node.content[0].content };
  });
  const restoredPara = findBlockById(backToParagraph, "blk_p1")?.node;
  assert.equal(restoredPara?.type, "paragraph");
  assert.deepEqual(restoredPara.content, richInline);
  assert.equal(noteInlineText(restoredPara.content), "Critical invariant with code() and spec");
});

// ============================================================================
// AC06 / AC07 — Toggle Collapse Preservation & Search Inside Collapsed Toggles
// ============================================================================

test("AC06/AC07: collapsing and reopening toggles preserves nested children and search discovers collapsed matches with ancestorToggleIds", () => {
  const doc: NoteDocument = {
    type: "doc",
    version: 2,
    content: [
      {
        type: "toggle",
        attrs: { blockId: "tog_outer", open: true, headingLevel: 2 },
        content: [
          { type: "toggleSummary", content: [{ type: "text", text: "Distributed Systems" }] },
          {
            type: "toggleContent",
            content: [
              { type: "paragraph", attrs: { blockId: "p_raft" }, content: [{ type: "text", text: "Raft consensus needle" }] },
              {
                type: "toggle",
                attrs: { blockId: "tog_inner", open: true },
                content: [
                  { type: "toggleSummary", content: [{ type: "text", text: "Deep Details" }] },
                  {
                    type: "toggleContent",
                    content: [
                      { type: "heading", attrs: { blockId: "h3_deep", level: 3 }, content: [{ type: "text", text: "Leader Election" }] },
                      { type: "codeBlock", attrs: { blockId: "code_raft", language: "ts" }, content: [{ type: "text", text: "const needle = requestVote();" }] },
                      { type: "mathBlock", attrs: { blockId: "math_raft", latex: "Q_{needle} > N/2" } },
                      { type: "mermaidBlock", attrs: { blockId: "merm_raft", source: "sequenceDiagram\n  NodeA->>NodeB: needle" } },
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

  // AC06: Collapse outer and inner toggles, verify nested children remain intact.
  const collapsedInner = toggleCollapseInDoc(doc, "tog_inner", false);
  const collapsedBoth = toggleCollapseInDoc(collapsedInner, "tog_outer", false);
  const outerClosed = findBlockById(collapsedBoth, "tog_outer")?.node;
  const innerClosed = findBlockById(collapsedBoth, "tog_inner")?.node;
  assert.equal(outerClosed?.type === "toggle" && outerClosed.attrs.open, false);
  assert.equal(innerClosed?.type === "toggle" && innerClosed.attrs.open, false);
  assert.ok(findBlockById(collapsedBoth, "code_raft"), "Nested code block survives collapse");
  assert.ok(findBlockById(collapsedBoth, "merm_raft"), "Nested mermaid block survives collapse");

  // Reopen restores exact original document structure.
  const reopened = toggleCollapseInDoc(toggleCollapseInDoc(collapsedBoth, "tog_outer", true), "tog_inner", true);
  assert.equal(areNoteDocumentsEqual(reopened, doc), true);

  // AC07: Searching collapsed toggles discovers matches across text, code, math, and mermaid with full ancestorToggleIds.
  const matches = searchDocMatches(collapsedBoth, "needle");
  assert.deepEqual(
    matches.map((m) => ({ blockId: m.blockId, field: m.field, ancestorToggleIds: m.ancestorToggleIds })),
    [
      { blockId: "p_raft", field: "content", ancestorToggleIds: ["tog_outer"] },
      { blockId: "code_raft", field: "code", ancestorToggleIds: ["tog_outer", "tog_inner"] },
      { blockId: "math_raft", field: "latex", ancestorToggleIds: ["tog_outer", "tog_inner"] },
      { blockId: "merm_raft", field: "mermaid", ancestorToggleIds: ["tog_outer", "tog_inner"] },
    ],
  );

  // Outline extraction also retains ancestorToggleIds for collapsed headings so navigation can auto-expand.
  const headings = extractDocHeadings(collapsedBoth);
  assert.deepEqual(headings, [
    { blockId: "tog_outer", level: 2, text: "Distributed Systems", isToggleHeading: true, ancestorToggleIds: [] },
    { blockId: "h3_deep", level: 3, text: "Leader Election", isToggleHeading: false, ancestorToggleIds: ["tog_outer", "tog_inner"] },
  ]);
});

// ============================================================================
// AC09 — Table Structure Validity Across Markdown <-> v2 Round-Trips
// ============================================================================

test("AC09: tables preserve header rows, column alignment, colspan, and rich inline cells across Markdown <-> v2 round-trips", () => {
  const md = [
    "| Feature | Status | Reference |",
    "| :--- | :---: | ---: |",
    "| **Block Engine** | `v2` | [Docs](https://example.com/docs) |",
    "| Merged *Summary* with $x^2$ | << | <u>Verified</u> |",
  ].join("\n");

  const imported = markdownToNoteDocument(md, { generateId: makeGen("tbl") });
  assert.equal(imported.content.length, 1);
  const table = imported.content[0];
  assert.equal(table.type, "table");
  assert.equal(table.content.length, 3);

  // Header row has tableHeader cells with preserved alignment
  const headerRow = table.content[0];
  assert.deepEqual(headerRow.content.map((c) => c.type), ["tableHeader", "tableHeader", "tableHeader"]);
  assert.deepEqual(headerRow.content.map((c) => c.attrs?.textAlign), ["left", "center", "right"]);

  // Body row 1 preserves rich marks inside cell paragraphs
  const row1 = table.content[1];
  assert.equal(row1.content.length, 3);
  const cell0Para = row1.content[0].content[0];
  assert.equal(cell0Para.type, "paragraph");
  assert.ok(cell0Para.content?.some((n) => n.type === "text" && n.text === "Block Engine" && n.marks?.some((m) => m.type === "bold")));
  const cell1Para = row1.content[1].content[0];
  assert.equal(cell1Para.type, "paragraph");
  assert.ok(cell1Para.content?.some((n) => n.type === "text" && n.text === "v2" && n.marks?.some((m) => m.type === "code")));
  const cell2Para = row1.content[2].content[0];
  assert.equal(cell2Para.type, "paragraph");
  assert.ok(cell2Para.content?.some((n) => n.type === "text" && n.text === "Docs" && n.marks?.some((m) => m.type === "link" && m.attrs.href === "https://example.com/docs")));

  // Body row 2 preserves colspan=2 + italic + inlineMath + underline
  const row2 = table.content[2];
  assert.equal(row2.content.length, 2);
  assert.equal(row2.content[0].attrs?.colspan, 2);
  const mergedPara = row2.content[0].content[0];
  assert.equal(mergedPara.type, "paragraph");
  assert.ok(mergedPara.content?.some((n) => n.type === "text" && n.text === "Summary" && n.marks?.some((m) => m.type === "italic")));
  assert.ok(mergedPara.content?.some((n) => n.type === "inlineMath" && n.attrs.latex === "x^2"));
  const rightPara = row2.content[1].content[0];
  assert.equal(rightPara.type, "paragraph");
  assert.ok(rightPara.content?.some((n) => n.type === "text" && n.text === "Verified" && n.marks?.some((m) => m.type === "underline")));

  // Round-trip back to Markdown and re-import to verify structural stability
  const exported = noteDocumentToMarkdown(imported);
  assert.equal(exported, md);
  const reimported = markdownToNoteDocument(exported, { generateId: makeGen("tbl2") });
  assert.equal(noteDocumentToMarkdown(reimported), md);
});

// ============================================================================
// AC14 / AC15 / AC16 — CanvasNoteStore Rapid Switching, Failure Recovery & Multi-Surface Sync
// ============================================================================

test("AC14/AC15/AC16: CanvasNoteStore handles rapid note switching & flush, retains drafts on persistence failure with retry, and syncs multi-surface updates without loops", async () => {
  const timers = makeManualTimers();
  const serverDb = new Map<string, Note>([
    ["note_a", makeNote("note_a", 1, markdownToNoteDocument("Initial A", { generateId: makeGen("a") }))],
    ["note_b", makeNote("note_b", 1, markdownToNoteDocument("Initial B", { generateId: makeGen("b") }))],
  ]);

  let failNextUpdateFor: string | null = null;
  let updateCalls = 0;

  const deps: CanvasNoteStoreDeps = {
    getNote: async (id) => {
      const found = serverDb.get(id);
      if (!found) throw Object.assign(new Error("Not found"), { status: 404 });
      return found;
    },
    updateNote: async (id, document, expectedRevision) => {
      updateCalls += 1;
      if (failNextUpdateFor === id) {
        failNextUpdateFor = null;
        throw Object.assign(new Error("Transient 503"), { status: 503 });
      }
      const existing = serverDb.get(id);
      assert.ok(existing);
      assert.equal(existing.revision, expectedRevision, `Expected revision match for ${id}`);
      const updated = makeNote(id, expectedRevision + 1, document);
      serverDb.set(id, updated);
      return updated;
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  };

  const store = createCanvasNoteStore(deps);
  const externalEvents: NoteExternalUpdateEvent[] = [];
  store.onExternalUpdate((ev) => externalEvents.push(ev));

  store.ensure(["note_a", "note_b"]);
  await settle();

  // AC14: Rapid switching between note_a and note_b followed by flushAll persists latest drafts without data loss.
  const draftA1 = markdownToNoteDocument("Draft A step 1", { generateId: makeGen("a1") });
  const draftA2 = markdownToNoteDocument("Draft A final", { generateId: makeGen("a2") });
  const draftB1 = markdownToNoteDocument("Draft B final", { generateId: makeGen("b1") });
  store.queue("note_a", draftA1, { sourceId: "canvas-card-1" });
  store.queue("note_b", draftB1, { sourceId: "side-panel-1" });
  store.queue("note_a", draftA2, { sourceId: "canvas-card-1" });

  await store.flushAll();
  assert.equal(notePlainText(serverDb.get("note_a")?.document), "Draft A final");
  assert.equal(notePlainText(serverDb.get("note_b")?.document), "Draft B final");
  assert.equal(store.getSnapshot().save.state, "saved");

  // AC15: Simulated persistence failure retains recoverable local draft and retry persists it cleanly.
  const failedDraft = markdownToNoteDocument("Recoverable local draft", { generateId: makeGen("fail") });
  failNextUpdateFor = "note_a";
  store.queue("note_a", failedDraft, { sourceId: "canvas-card-1" });
  await assert.rejects(() => store.flush("note_a"), /Transient 503/);

  const errSnap = store.getSnapshot();
  assert.equal(errSnap.save.state, "error");
  assert.equal(errSnap.saves.note_a, "error");
  assert.equal(notePlainText(store.readDocument("note_a")), "Recoverable local draft", "Local draft retained in store after save error");
  assert.equal(notePlainText(serverDb.get("note_a")?.document), "Draft A final", "Server did not accept failed write");
  assert.equal(typeof errSnap.save.recover, "function", "Recover callback is exposed for Retry");

  await errSnap.save.recover!();
  assert.equal(store.getSnapshot().save.state, "saved");
  assert.equal(notePlainText(serverDb.get("note_a")?.document), "Recoverable local draft", "Retry persisted retained draft");

  // AC16: Multi-surface sync emits sourceId so peer surfaces apply updates while echoing identical doc causes zero loops.
  externalEvents.length = 0;
  const callsBeforeSync = updateCalls;
  const syncedDoc = markdownToNoteDocument("Edited in Side Panel", { generateId: makeGen("sync") });
  store.queue("note_b", syncedDoc, { sourceId: "side-panel-1" });

  assert.equal(externalEvents.length, 1);
  assert.equal(externalEvents[0].noteId, "note_b");
  assert.equal(externalEvents[0].sourceId, "side-panel-1");
  assert.equal(areNoteDocumentsEqual(externalEvents[0].document, syncedDoc), true);

  // Peer surface echoes identical normalized doc -> store deduplicates via areNoteDocumentsEqual (no extra event or save).
  const clonedSameDoc: NoteDocument = JSON.parse(JSON.stringify(syncedDoc));
  store.queue("note_b", clonedSameDoc, { sourceId: "canvas-card-2" });
  assert.equal(externalEvents.length, 1, "Identical echoed document must not re-emit external update loop");

  await store.flush("note_b");
  assert.equal(updateCalls, callsBeforeSync + 1, "Deduplicated echo must not trigger a second persistence write");
});

// ============================================================================
// AC17 / AC18 / AC19 / AC20 — HTML Sanitization, Markdown Import & Export Policy
// ============================================================================

test("AC17: sanitizeExternalHtmlToDoc strips script, onerror, iframe, and javascript: URLs while preserving valid formatting", () => {
  const maliciousHtml = `
    <article>
      <script>window.__pwned = true;</script>
      <iframe src="https://evil.example/embed"></iframe>
      <h1 onclick="alert(1)">Sanitized Title</h1>
      <p>
        Safe <strong>bold</strong>, <em>italic</em>, <u>underline</u>, <code>code</code>,
        <a href="https://notespace.app" onmouseover="evil()">Safe Link</a>,
        <a href="javascript:alert(1)">Stripped JS Link</a>,
        <a href="data:text/html,<script>alert(1)</script>">Stripped Data Link</a>.
      </p>
      <img src="x" onerror="window.__imgXss = 1" alt="broken" />
      <img src="javascript:alert(2)" alt="bad-js-img" />
      <img src="https://example.com/valid.png" alt="Valid Image" width="400" />
    </article>
  `;

  const doc = sanitizeExternalHtmlToDoc(maliciousHtml, { generateId: makeGen("html") });
  const serialized = JSON.stringify(doc);

  assert.equal(serialized.includes("__pwned"), false);
  assert.equal(serialized.includes("__imgXss"), false);
  assert.equal(serialized.includes("evil.example"), false);
  assert.equal(serialized.includes("javascript:"), false);
  assert.equal(serialized.includes("data:text/html"), false);
  assert.equal(serialized.includes("onerror"), false);

  assert.equal(doc.content[0].type, "heading");
  assert.equal(notePlainText(doc).includes("Sanitized Title"), true);

  const para = doc.content[1];
  assert.equal(para.type, "paragraph");
  const inline = para.content ?? [];
  assert.ok(inline.some((n) => n.type === "text" && n.text === "bold" && n.marks?.some((m) => m.type === "bold")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "italic" && n.marks?.some((m) => m.type === "italic")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "underline" && n.marks?.some((m) => m.type === "underline")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "code" && n.marks?.some((m) => m.type === "code")));
  assert.ok(inline.some((n) => n.type === "text" && n.text === "Safe Link" && n.marks?.some((m) => m.type === "link" && m.attrs.href === "https://notespace.app")));

  const strippedJs = inline.find((n) => n.type === "text" && n.text.includes("Stripped JS Link"));
  assert.ok(strippedJs && strippedJs.type === "text");
  assert.equal(strippedJs.marks?.some((m) => m.type === "link") ?? false, false);

  const images = doc.content.filter((b) => b.type === "imageBlock");
  assert.equal(images.length, 1);
  assert.equal(images[0].attrs.src, "https://example.com/valid.png");
  assert.equal(images[0].attrs.width, 400);
});

test("AC18/AC19/AC20: Markdown import reconstructs all block types and MARKDOWN_EXPORT_POLICY explicitly documents lossless and lossy conversions", () => {
  const fullMd = [
    "# Spec Heading ^h_spec",
    "",
    "- Bullet item",
    "",
    "1. Decimal one",
    "2. Decimal two",
    "",
    "a. Letter one",
    "b. Letter two",
    "",
    "i. Roman one",
    "ii. Roman two",
    "",
    "- [x] Completed task",
    "- [ ] Pending task",
    "",
    "<details>",
    "<summary>### Toggle Section</summary>",
    "",
    "Hidden body",
    "",
    "</details>",
    "",
    "| Key | Value |",
    "| --- | --- |",
    "| Engine | v2 |",
    "",
    "```ts",
    "export const ok = true;",
    "```",
    "",
    "$$",
    "\\int_0^1 x^2 dx",
    "$$",
    "",
    "```mermaid",
    "flowchart LR",
    "  Start --> End",
    "```",
    "",
    "Reference [Target Card](/cards/note_7) and [External](https://example.org)",
    "",
    "![Embedded Card](/cards/note_8?blockId=blk_ref)",
  ].join("\n");

  const doc = markdownToNoteDocument(fullMd, { generateId: makeGen("imp") });
  assert.equal(isNoteDocumentV2(doc), true);

  const types = doc.content.map((b) => b.type);
  assert.deepEqual(types, [
    "heading",
    "bulletList",
    "orderedList",
    "orderedList",
    "orderedList",
    "taskList",
    "toggle",
    "table",
    "codeBlock",
    "mathBlock",
    "mermaidBlock",
    "paragraph",
    "embedBlock",
  ]);

  assert.equal(doc.content[0].attrs.blockId, "h_spec");
  assert.equal(doc.content[2].type === "orderedList" && doc.content[2].attrs.listStyle, "decimal");
  assert.equal(doc.content[3].type === "orderedList" && doc.content[3].attrs.listStyle, "lower-alpha");
  assert.equal(doc.content[4].type === "orderedList" && doc.content[4].attrs.listStyle, "lower-roman");
  assert.equal(doc.content[5].type === "taskList" && doc.content[5].content[0].attrs.checked, true);
  assert.equal(doc.content[6].type === "toggle" && doc.content[6].attrs.headingLevel, 3);
  assert.equal(doc.content[8].type === "codeBlock" && doc.content[8].attrs.language, "ts");
  assert.equal(doc.content[9].type === "mathBlock" && doc.content[9].attrs.latex, "\\int_0^1 x^2 dx");
  assert.equal(doc.content[10].type === "mermaidBlock" && doc.content[10].attrs.source, "flowchart LR\n  Start --> End");
  assert.equal(doc.content[12].type === "embedBlock" && doc.content[12].attrs.targetBlockId, "blk_ref");

  const linkPara = doc.content[11];
  assert.equal(linkPara.type, "paragraph");
  assert.ok(linkPara.content?.some((n) => n.type === "noteReference" && n.attrs.targetId === "note_7"));
  assert.ok(linkPara.content?.some((n) => n.type === "text" && n.marks?.some((m) => m.type === "link" && m.attrs.href === "https://example.org")));

  // AC20: Export policy contract explicitly lists lossless & lossy-by-design rules.
  assert.equal(MARKDOWN_EXPORT_POLICY.version, 2);
  for (const requiredBlock of ["paragraph", "heading", "orderedList", "taskList", "toggle", "codeBlock", "mathBlock", "mermaidBlock", "embedBlock"] as const) {
    assert.ok((MARKDOWN_EXPORT_POLICY.losslessBlocks as readonly string[]).includes(requiredBlock), `Policy must list ${requiredBlock} as lossless`);
  }
  assert.ok(MARKDOWN_EXPORT_POLICY.lossyByDesign.table.length > 0);
  assert.ok(MARKDOWN_EXPORT_POLICY.lossyByDesign.blockStyling.length > 0);
  assert.ok(MARKDOWN_EXPORT_POLICY.lossyByDesign.mermaidViewMode.length > 0);
});

// ============================================================================
// AC21 — Invalid LaTeX & Mermaid Preserved Verbatim Without Destruction
// ============================================================================

test("AC21: invalid LaTeX and Mermaid syntax is preserved verbatim across normalization, Markdown round-trips, and store updates", async () => {
  const brokenInlineLatex = "\\sqrt{1 + \\frac{2";
  const brokenBlockLatex = "\\begin{align}\n  x &= \\frac{1\n\\end{broken}";
  const brokenMermaid = "graph TD\n  A ---> ??? ---> [unterminated";

  const doc: NoteDocument = {
    type: "doc",
    version: 2,
    content: [
      {
        type: "paragraph",
        attrs: { blockId: "p_math" },
        content: [
          { type: "text", text: "Broken inline: " },
          { type: "inlineMath", attrs: { latex: brokenInlineLatex } },
        ],
      },
      { type: "mathBlock", attrs: { blockId: "mb_bad", latex: brokenBlockLatex } },
      { type: "mermaidBlock", attrs: { blockId: "mm_bad", source: brokenMermaid, viewMode: "split" } },
    ],
  };

  // ensureNoteDocument never destroys or rewrites broken LaTeX/Mermaid payloads.
  const normalized = ensureNoteDocument(doc);
  assert.equal(areNoteDocumentsEqual(normalized, doc), true);

  // Markdown export -> import preserves broken block/inline LaTeX and Mermaid verbatim.
  const md = noteDocumentToMarkdown(doc, { includeBlockIds: true });
  const roundTripped = markdownToNoteDocument(md, { generateId: makeGen("err") });

  const rtPara = findBlockById(roundTripped, "p_math")?.node;
  assert.equal(rtPara?.type, "paragraph");
  const rtInlineMath = rtPara.content?.find((n) => n.type === "inlineMath");
  assert.equal(rtInlineMath?.type === "inlineMath" && rtInlineMath.attrs.latex, brokenInlineLatex);

  const rtMathBlock = findBlockById(roundTripped, "mb_bad")?.node;
  assert.equal(rtMathBlock?.type === "mathBlock" && rtMathBlock.attrs.latex, brokenBlockLatex);

  const rtMermaid = findBlockById(roundTripped, "mm_bad")?.node;
  assert.equal(rtMermaid?.type === "mermaidBlock" && rtMermaid.attrs.source, brokenMermaid);

  // CanvasNoteStore persists invalid LaTeX & Mermaid verbatim without throwing or stripping.
  let savedDoc: NoteDocument | null = null;
  const timers = makeManualTimers();
  const store = createCanvasNoteStore({
    getNote: async (id) => makeNote(id, 1, markdownToNoteDocument("", { generateId: makeGen("init") })),
    updateNote: async (id, document, expectedRevision) => {
      savedDoc = document;
      return makeNote(id, expectedRevision + 1, document);
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  store.ensure(["note_broken"]);
  await settle();
  store.queue("note_broken", doc);
  await store.flush("note_broken");

  assert.ok(savedDoc);
  assert.equal(areNoteDocumentsEqual(savedDoc, doc), true);
});
