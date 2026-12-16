import assert from "node:assert/strict";
import test from "node:test";
import {
  areNoteDocumentsEqual,
  cloneBlocksWithFreshIds,
  collectKnownNoteInstanceIds,
  detectUnregisteredNoteCopies,
  duplicatedNoteInstanceIds,
  emptyNoteDocument,
  ensureUniqueBlockIds,
  generateBlockId,
  isEmptyNoteDocument,
  isNoteAssetSrc,
  isNoteDocumentV2,
  isSafeNoteLink,
  isValidNoteBlockId,
  NOTE_CARD_COLORS,
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  noteFirstLine,
  notePlainText,
  notePlacement,
  readCanvasNoteReference,
  withCanvasNoteReference,
  withoutCanvasNoteReference,
  type NoteBlockNode,
  type NoteDocument,
} from "./note.ts";

test("Dropping a Canvas Note reference keeps other metadata and never mutates the input", () => {
  const customData = withCanvasNoteReference({ source: "canvas" }, { noteId: "note-1", instanceId: "instance-1" });
  const stripped = withoutCanvasNoteReference(customData);
  assert.deepEqual(stripped, { source: "canvas" });
  assert.equal(readCanvasNoteReference({ customData: stripped }), null);
  assert.notEqual(readCanvasNoteReference({ customData }), null);
  assert.equal(withoutCanvasNoteReference(undefined), undefined);
});

test("Canvas Note starts with a valid empty v2 document", () => {
  const doc = emptyNoteDocument("p_init");
  assert.deepEqual(doc, {
    type: "doc",
    version: 2,
    content: [{ type: "paragraph", attrs: { blockId: "p_init" } }],
  });
  assert.equal(isNoteDocumentV2(doc), true);
  assert.equal(isEmptyNoteDocument(doc), true);
  assert.equal(noteFirstLine(doc), "");
  assert.equal(notePlainText(doc), "");

  const randomDoc = emptyNoteDocument();
  assert.equal(isNoteDocumentV2(randomDoc), true);
  assert.equal(isValidNoteBlockId(randomDoc.content[0]?.attrs.blockId), true);
});

test("generateBlockId always produces valid unique-ish identifiers", () => {
  const ids = new Set<string>();
  for (let i = 0; i < 64; i += 1) {
    const id = generateBlockId();
    assert.equal(isValidNoteBlockId(id), true);
    ids.add(id);
  }
  assert.equal(ids.size, 64);
});

test("Canvas Note keeps references without replacing other metadata", () => {
  const customData = withCanvasNoteReference({ source: "canvas" }, { noteId: "note-1", instanceId: "instance-1" });
  assert.equal(customData.source, "canvas");
  assert.deepEqual(readCanvasNoteReference({ customData }), { noteId: "note-1", instanceId: "instance-1" });
  const withModes = withCanvasNoteReference(customData, { noteId: "note-1", instanceId: "instance-1", compact: true, heightMode: "fixed" });
  assert.deepEqual(readCanvasNoteReference({ customData: withModes }), { noteId: "note-1", instanceId: "instance-1", compact: true, heightMode: "fixed" });
  assert.equal(readCanvasNoteReference({ customData, isDeleted: true }), null);
});

test("Canvas Note moves a new card to a free center slot", () => {
  const placement = notePlacement({
    viewportWidth: 800,
    viewportHeight: 600,
    zoom: 1,
    scrollX: 0,
    scrollY: 0,
    width: 320,
    height: 180,
    occupied: [{ x: 240, y: 210, width: 100, height: 60 }],
  });
  assert.notDeepEqual(placement, { x: 240, y: 210 });
});

test("Canvas Note label works on legacy Markdown documents, without syntax, trimmed and bounded", () => {
  const label = (text: string) => noteFirstLine({ type: "markdown", text });
  assert.equal(label(""), "");
  assert.equal(label("\n  \n## **Plan** A ^h1\nbody"), "Plan A");
  assert.equal(label("- [x] nested item"), "nested item");
  assert.equal(label("> [!tip]\n> remember [the spec](/workspaces/w?noteId=n)"), "remember the spec");
  assert.equal(label("```go\nx := 1\n```"), "x := 1");
  assert.equal(label("$$\nE=mc^2\n$$"), "E=mc^2");
  assert.equal(label("\\# literal hash"), "# literal hash");
  const long = label("x".repeat(300));
  assert.equal(long.length, 120);
  assert.ok(long.endsWith("…"));
});

test("noteFirstLine, notePlainText, and isEmptyNoteDocument work across Canonical Doc JSON v2 block types", () => {
  const doc: NoteDocument = {
    type: "doc",
    version: 2,
    content: [
      { type: "paragraph", attrs: { blockId: "p0" } },
      {
        type: "heading",
        attrs: { blockId: "h1", level: 2 },
        content: [
          { type: "text", text: "Plan ", marks: [{ type: "bold" }] },
          { type: "inlineMath", attrs: { latex: "E=mc^2" } },
          { type: "text", text: " see " },
          { type: "noteReference", attrs: { targetType: "note", targetId: "n2", label: "Spec" } },
        ],
      },
      {
        type: "toggle",
        attrs: { blockId: "t1", open: false, headingLevel: 3 },
        content: [
          { type: "toggleSummary", content: [{ type: "text", text: "Details" }] },
          {
            type: "toggleContent",
            content: [{ type: "paragraph", attrs: { blockId: "tp1" }, content: [{ type: "text", text: "Hidden body" }] }],
          },
        ],
      },
      { type: "codeBlock", attrs: { blockId: "c1", language: "ts" }, content: [{ type: "text", text: "const x = 1;" }] },
    ],
  };

  assert.equal(noteFirstLine(doc), "Plan E=mc^2 see Spec");
  assert.equal(notePlainText(doc), "Plan E=mc^2 see Spec\nDetails\nHidden body\nconst x = 1;");
  assert.equal(isEmptyNoteDocument(doc), false);

  const imageOnlyDoc: NoteDocument = {
    type: "doc",
    version: 2,
    content: [{ type: "imageBlock", attrs: { blockId: "img1", src: "/api/workspaces/w/assets/a1", caption: "Diagram" } }],
  };
  assert.equal(isEmptyNoteDocument(imageOnlyDoc), false);
  assert.equal(noteFirstLine(imageOnlyDoc), "Diagram");

  const longDoc: NoteDocument = {
    type: "doc",
    version: 2,
    content: [{ type: "paragraph", attrs: { blockId: "p1" }, content: [{ type: "text", text: "a".repeat(200) }] }],
  };
  const truncated = noteFirstLine(longDoc);
  assert.equal(truncated.length, 120);
  assert.ok(truncated.endsWith("…"));
});

test("ensureUniqueBlockIds preserves valid unique ids and repairs duplicates/invalid ids immutably", () => {
  const input: NoteDocument = {
    type: "doc",
    version: 2,
    content: [
      { type: "paragraph", attrs: { blockId: "keep1" }, content: [{ type: "text", text: "First" }] },
      { type: "paragraph", attrs: { blockId: "keep1" }, content: [{ type: "text", text: "Dup" }] },
      {
        type: "toggle",
        attrs: { blockId: "bad id/!", open: true },
        content: [
          { type: "toggleSummary", content: [{ type: "text", text: "Sum" }] },
          {
            type: "toggleContent",
            content: [
              { type: "paragraph", attrs: { blockId: "keep1" }, content: [{ type: "text", text: "Nested dup" }] },
            ],
          },
        ],
      },
    ],
  };

  let seq = 0;
  const fixed = ensureUniqueBlockIds(input, () => `gen_${++seq}`);
  assert.equal(fixed.content[0].attrs.blockId, "keep1");
  assert.equal(fixed.content[1].attrs.blockId, "gen_1");
  assert.equal(fixed.content[2].attrs.blockId, "gen_2");
  assert.equal(fixed.content[2].type === "toggle" && fixed.content[2].content[1].content[0].attrs.blockId, "gen_3");
  // Input was not mutated
  assert.equal(input.content[1].attrs.blockId, "keep1");
  assert.equal(input.content[2].attrs.blockId, "bad id/!");
});

test("cloneBlocksWithFreshIds assigns brand-new ids to all blocks including table cells and nested lists", () => {
  const blocks: NoteBlockNode[] = [
    {
      type: "bulletList",
      attrs: { blockId: "ul1" },
      content: [
        {
          type: "listItem",
          attrs: { blockId: "li1" },
          content: [{ type: "paragraph", attrs: { blockId: "p1" }, content: [{ type: "text", text: "Item" }] }],
        },
      ],
    },
    {
      type: "table",
      attrs: { blockId: "tbl1" },
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              content: [{ type: "paragraph", attrs: { blockId: "thp1" }, content: [{ type: "text", text: "Col" }] }],
            },
          ],
        },
      ],
    },
  ];

  let seq = 0;
  const cloned = cloneBlocksWithFreshIds(blocks, () => `fresh_${++seq}`);
  assert.equal(cloned[0].attrs.blockId, "fresh_1");
  assert.equal(cloned[0].type === "bulletList" && cloned[0].content[0].attrs.blockId, "fresh_2");
  assert.equal(cloned[0].type === "bulletList" && cloned[0].content[0].content[0].attrs.blockId, "fresh_3");
  assert.equal(cloned[1].attrs.blockId, "fresh_4");
  assert.equal(cloned[1].type === "table" && cloned[1].content[0].content[0].content[0].attrs.blockId, "fresh_5");
  // Original untouched
  assert.equal(blocks[0].attrs.blockId, "ul1");
});

test("areNoteDocumentsEqual compares v2 documents structurally and ignores explicit undefined optionals", () => {
  const a: NoteDocument = {
    type: "doc",
    version: 2,
    content: [{ type: "paragraph", attrs: { blockId: "p1" }, content: [{ type: "text", text: "Hello" }] }],
  };
  const b: NoteDocument = {
    type: "doc",
    version: 2,
    content: [{ type: "paragraph", attrs: { blockId: "p1", textAlign: undefined }, content: [{ type: "text", text: "Hello" }] }],
  };
  const c: NoteDocument = {
    type: "doc",
    version: 2,
    content: [{ type: "paragraph", attrs: { blockId: "p1" }, content: [{ type: "text", text: "World" }] }],
  };
  assert.equal(areNoteDocumentsEqual(a, b), true);
  assert.equal(areNoteDocumentsEqual(a, c), false);
  assert.equal(areNoteDocumentsEqual(a, undefined), false);
});

test("Block ids and asset sources accept only the shapes the server and renderer agree on", () => {
  assert.equal(isValidNoteBlockId("2f1c-uuid_9"), true);
  for (const bad of ["", "bad/id", " padded", "x".repeat(129), "has space", null]) assert.equal(isValidNoteBlockId(bad), false);
  assert.equal(isNoteAssetSrc("/api/workspaces/ws-1/assets/img-1"), true);
  for (const bad of ["https://example.com/a.png", "//evil/x", "/api/workspaces/ws-1/assets/", "/api/workspaces/ws-1/assets/a/b", "javascript:alert(1)"]) {
    assert.equal(isNoteAssetSrc(bad), false);
  }
});

test("Canvas Note placement never overlaps an occupied card, even when the center is crowded", () => {
  const card = (x: number, y: number) => ({ x, y, width: 320, height: 180 });
  const overlaps = (a: { x: number; y: number }, b: { x: number; y: number; width: number; height: number }) =>
    a.x < b.x + b.width && a.x + 320 > b.x && a.y < b.y + b.height && a.y + 180 > b.y;
  const base = { viewportWidth: 900, viewportHeight: 600, zoom: 1, scrollX: 0, scrollY: 0 };
  const center = notePlacement({ ...base, occupied: [] });
  const crowded = [card(center.x, center.y)];
  const placed = notePlacement({ ...base, occupied: crowded });
  assert.equal(crowded.some((item) => overlaps(placed, item)), false, "second Note must not stack on the first");
  const cluster: Array<{ x: number; y: number; width: number; height: number }> = [];
  for (let dx = -2; dx <= 2; dx += 1) for (let dy = -2; dy <= 2; dy += 1) cluster.push(card(center.x + dx * 330, center.y + dy * 190));
  const inCluster = notePlacement({ ...base, occupied: cluster });
  assert.equal(cluster.some((item) => overlaps(inCluster, item)), false, "crowded placement still avoids overlap");
});

test("native duplicates of a Note instance are found; the first live instance keeps its identity", () => {
  const ref = (instanceId: string, noteId = "n1") => ({ notespaceNote: { noteId, instanceId } });
  assert.deepEqual(duplicatedNoteInstanceIds([
    { id: "a", customData: ref("i1") },
    { id: "plain", customData: { other: true } },
    { id: "copy", customData: ref("i1") },
    { id: "b", customData: ref("i2", "n2") },
  ]), ["copy"]);
  assert.deepEqual(duplicatedNoteInstanceIds([
    { id: "gone", isDeleted: true, customData: ref("i1") },
    { id: "live", customData: ref("i1") },
  ]), [], "a deleted instance does not make the live one a copy");
  assert.deepEqual(duplicatedNoteInstanceIds([
    { id: "x", customData: ref("i1") },
    { id: "y", customData: ref("i1") },
    { id: "z", customData: ref("i1") },
  ]), ["y", "z"]);
  assert.deepEqual(duplicatedNoteInstanceIds([]), []);
});

test("safe Note links allow internal workspace and card links, http/https, and mailto while rejecting unsafe schemes", () => {
  assert.equal(isSafeNoteLink("/workspaces/ws-1?noteId=note-2"), true);
  assert.equal(isSafeNoteLink("/cards/note-2"), true);
  assert.equal(isSafeNoteLink("/cards/note-2?blockId=b1"), true);
  assert.equal(isSafeNoteLink("/cards/"), false);
  assert.equal(isSafeNoteLink("/cards/note-2/extra"), false);
  assert.equal(isSafeNoteLink("https://example.com/docs"), true);
  assert.equal(isSafeNoteLink("http://example.com"), true);
  assert.equal(isSafeNoteLink("mailto:team@example.com"), true);
  assert.equal(isSafeNoteLink("javascript:alert(1)"), false);
  assert.equal(isSafeNoteLink("data:text/html,<script>alert(1)</script>"), false);
  assert.equal(isSafeNoteLink("//evil.example.com"), false);
  assert.equal(isSafeNoteLink("https://"), false);
  assert.equal(isSafeNoteLink("http://"), false);
  assert.equal(isSafeNoteLink("https://bad host.example"), false);
  assert.equal(isSafeNoteLink("/workspaces/"), false);
  assert.equal(isSafeNoteLink("/workspaces/ws-1/extra"), false);
});

test("Canvas Note reference validates expandedHeight and color", () => {
  assert.ok(NOTE_CARD_COLORS.includes("blue"));
  assert.ok(NOTE_CARD_COLORS.includes("teal"));
  assert.ok(NOTE_HIGHLIGHT_TONES.includes("yellow"));
  assert.ok(NOTE_TEXT_COLOR_TONES.includes("muted"));

  const valid = withCanvasNoteReference({}, {
    noteId: "n1",
    instanceId: "i1",
    compact: true,
    expandedHeight: 240,
    color: "green",
  });
  assert.deepEqual(readCanvasNoteReference({ customData: valid }), {
    noteId: "n1",
    instanceId: "i1",
    compact: true,
    expandedHeight: 240,
    color: "green",
  });

  const invalid = {
    notespaceNote: {
      noteId: "n1",
      instanceId: "i1",
      expandedHeight: 20,
      color: "neon",
    },
  };
  assert.deepEqual(readCanvasNoteReference({ customData: invalid }), {
    noteId: "n1",
    instanceId: "i1",
  });

  const overflow = {
    notespaceNote: {
      noteId: "n1",
      instanceId: "i1",
      expandedHeight: 20000,
    },
  };
  assert.deepEqual(readCanvasNoteReference({ customData: overflow }), {
    noteId: "n1",
    instanceId: "i1",
  });
});

test("Canvas Note reference keeps a valid card shape and drops unknown ones", () => {
  const square = withCanvasNoteReference({}, { noteId: "n1", instanceId: "i1", shape: "square" });
  assert.deepEqual(readCanvasNoteReference({ customData: square }), { noteId: "n1", instanceId: "i1", shape: "square" });
  const bogus = { notespaceNote: { noteId: "n1", instanceId: "i1", shape: "hexagon" } };
  assert.deepEqual(readCanvasNoteReference({ customData: bogus }), { noteId: "n1", instanceId: "i1" });
});

test("detectUnregisteredNoteCopies distinguishes cross-whiteboard pastes (link) from same-board duplicates (duplicate)", () => {
  const localOriginal = {
    id: "el-local",
    customData: withCanvasNoteReference({}, { noteId: "n1", instanceId: "inst-local", workspaceId: "ws-A" }),
  };
  const sameBoardDuplicate = {
    id: "el-dup",
    customData: withCanvasNoteReference({}, { noteId: "n1", instanceId: "inst-local", workspaceId: "ws-A" }),
  };
  const foreignByWorkspace = {
    id: "el-foreign-ws",
    customData: withCanvasNoteReference({}, { noteId: "n2", instanceId: "inst-foreign-1", workspaceId: "ws-B" }),
  };
  const foreignByUnknownInstance = {
    id: "el-foreign-unknown",
    customData: withCanvasNoteReference({}, { noteId: "n3", instanceId: "inst-from-legacy-board" }),
  };
  const deleted = {
    id: "el-deleted",
    isDeleted: true,
    customData: withCanvasNoteReference({}, { noteId: "n4", instanceId: "inst-deleted", workspaceId: "ws-B" }),
  };

  const known = collectKnownNoteInstanceIds([localOriginal, deleted]);
  assert.deepEqual(Array.from(known), ["inst-local"]);

  const pending = detectUnregisteredNoteCopies(
    [localOriginal, sameBoardDuplicate, foreignByWorkspace, foreignByUnknownInstance, deleted],
    { currentWorkspaceId: "ws-A", knownInstanceIds: known },
  );

  assert.deepEqual(pending, [
    { elementId: "el-dup", mode: "duplicate" },
    { elementId: "el-foreign-ws", mode: "link" },
    { elementId: "el-foreign-unknown", mode: "link" },
  ]);
});
