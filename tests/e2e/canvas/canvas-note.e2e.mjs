/* Canvas-native Note creation, editing, persistence, and linked identity. */
import { after, before, test } from "node:test";
import {
  api, apiResponse, ariaLabel, assert, cleanupWorkspace, clearFault, click, clickAt, count, createWorkspace, doubleClick, drag, execute,
  containsText, expectFocused, expectCount, fill, injectFault, movePointer, openWorkspace, placeholder, press, role, sleep, start, stop, textOf, visible,
  requestLog, typeText, waitFor, waitSaved as harnessWaitSaved, waitUrl,
} from "../support/harness.mjs";

/**
 * Waits for the workspace save status to read "Saved". On timeout it records what the Note
 * layer and the request log saw, so a flaky run leaves evidence instead of a bare timeout.
 */
async function waitSaved() {
  try {
    await harnessWaitSaved();
  } catch (error) {
    const snapshot = await execute(() => ({
      status: document.querySelector('[aria-label="Workspace save status"]')?.textContent,
      noteDots: [...document.querySelectorAll("[data-note-save]")].map((node) => node.getAttribute("data-note-save")),
      cards: [...document.querySelectorAll("[data-note-element]")].map((node) => node.getAttribute("data-note-state")),
    }));
    const recent = (await requestLog()).slice(-10).map((entry) => `${entry.method} ${entry.path}`);
    console.log("WAITSAVED_TIMEOUT", JSON.stringify({ snapshot, recent }));
    throw error;
  }
}

function findBlocksByType(blocks, type) {
  const out = [];
  for (const block of blocks ?? []) {
    if (block?.type === type) out.push(block);
    if (Array.isArray(block?.content)) out.push(...findBlocksByType(block.content, type));
  }
  return out;
}

before(start);
after(stop);

test("critical: blank Canvas Note stays blank after exiting edit", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const noteTool = '[role="toolbar"][aria-label="Canvas tools"] button[aria-label="Note"]';
    await visible(noteTool);
    await click(noteTool);

    const card = "[data-note-element]";
    const editor = `${card} .ProseMirror`;
    await visible(card);
    await visible(editor);
    await expectFocused(editor);
    await press("Escape");
    await expectCount(editor, 0);
    assert.equal((await textOf(card)).trim(), "", "A new blank Note must not gain placeholder body text after editing exits");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("critical: Note creates one focused pure card and survives reload", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const noteTool = '[role="toolbar"][aria-label="Canvas tools"] button[aria-label="Note"]';
    await visible(noteTool);
    await click(noteTool);

    const card = "[data-note-element]";
    const editor = `${card} .ProseMirror`;
    await visible(card);
    await visible(editor);
    await expectFocused(editor);
    const heading = "Canvas-native Markdown";
    await typeText(`# ${heading}`);
    await visible(`${editor} h1`);
    await press("Enter");
    await press("Enter");
    await typeText("- [x] Source survives reload");
    await waitSaved();

    const stored = await api(`/api/workspaces/${workspace.id}`);
    const noteElement = (stored.canvas.data.elements ?? []).find((candidate) => !candidate.isDeleted && candidate.customData?.notespaceNote);
    assert.ok(noteElement, "Canvas stores exactly one live Note reference");
    const noteId = noteElement.customData.notespaceNote.noteId;
    const current = await api(`/api/notes/${noteId}`);
    assert.equal(current.document.type, "doc");
    assert.equal(current.document.version, 2);
    assert.match(JSON.stringify(current.document), new RegExp(heading));
    assert.ok(
      findBlocksByType(current.document.content, "taskItem").some((item) => item.attrs?.checked === true),
      "Checked task item is persisted in Canonical Doc JSON v2",
    );

    await press("Escape");
    await expectCount(editor, 0);
    await doubleClick(card);
    await visible(editor);
    await press("Escape");
    await expectCount(editor, 0);

    await openWorkspace(workspace.id);
    await visible(card);
    await containsText(`${card} h1`, heading);
    await visible(`${card} [data-type="taskItem"][data-checked="true"]`);
    const preview = await api(`/api/notes/${noteId}`);
    assert.deepEqual(preview.document, current.document);
    const cardBounds = await visualBox(card);
    assert.ok(cardBounds.width >= 160 && cardBounds.height >= 48, "Note remains a valid visible Canvas instance");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

/** On-screen bounds: Note cards are zoom-scaled with a CSS transform, which WebDriver's rect omits. */
async function visualBox(selector) {
  await visible(selector);
  return execute((cssSelector) => {
    const { x, y, width, height } = document.querySelector(cssSelector).getBoundingClientRect();
    return { x, y, width, height };
  }, selector);
}

async function zoomInCanvas(steps = 2) {
  await execute((countSteps) => {
    const canvas = document.querySelector(".excalidraw__canvas.interactive");
    const rect = canvas.getBoundingClientRect();
    for (let i = 0; i < countSteps; i += 1) {
      canvas.dispatchEvent(new WheelEvent("wheel", {
        bubbles: true, cancelable: true, ctrlKey: true, deltaY: -12, deltaMode: 0,
        clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
      }));
    }
  }, steps);
}

async function openNoteMenu(selector = "[data-note-element]") {
  await waitFor(async () => (await count(selector)) > 0, `Note element exists: ${selector}`);
  const rect = await execute((cssSelector) => {
    const { x, y, width, height } = document.querySelector(cssSelector).getBoundingClientRect();
    return { x, y, width, height };
  }, selector);
  await clickAt(rect.x + rect.width / 2, rect.y + 20, { button: 2 });
  const menu = role("menu", "Object context menu");
  await visible(menu);
  return menu;
}

async function createNoteOnCanvas(workspaceId) {
  const noteTool = '[role="toolbar"][aria-label="Canvas tools"] button[aria-label="Note"]';
  await visible(noteTool);
  await click(noteTool);
  await visible('[data-note-editing="true"] .ProseMirror');
  await waitSaved();
  const elementId = await execute(() => document.querySelector('[data-note-editing="true"]').getAttribute("data-note-element"));
  const stored = await api(`/api/workspaces/${workspaceId}`);
  const element = (stored.canvas.data.elements ?? []).find((candidate) => candidate.id === elementId && !candidate.isDeleted);
  assert.ok(element?.customData?.notespaceNote, "Canvas stores the created Note reference");
  return element.customData.notespaceNote.noteId;
}

test("critical: failed Note save keeps the draft and the retry persists it", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  let fault;
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    const editor = "[data-note-element] .ProseMirror";
    const draft = "draft kept through a failed save";
    fault = await injectFault({ method: "PUT", path: `/api/notes/${noteId}`, times: 1,
      respond: () => ({ status: 503, body: JSON.stringify({ error: "Note save failure" }) }) });
    await fill(editor, draft);
    await waitFor(async () => (await count(role("button", "Retry save"))) > 0, "Failed Note save exposes Retry save");
    assert.match(await textOf(editor), /draft kept through a failed save/, "Local draft stays visible after a failed save");
    assert.doesNotMatch(JSON.stringify((await api(`/api/notes/${noteId}`)).document), /draft kept/, "Server did not accept the failed write");
    await clearFault(fault);
    fault = null;
    await click(role("button", "Retry save"));
    await waitSaved();
    assert.match(JSON.stringify((await api(`/api/notes/${noteId}`)).document), /draft kept through a failed save/, "Retry persists the draft");
  } finally {
    if (fault) await clearFault(fault);
    await cleanupWorkspace(workspace.id);
  }
});

test("critical: undo removes a just-created Note instance and keeps no orphan reference", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    await press("Escape");
    await expectCount("[data-note-element] .ProseMirror", 0);
    await press("Control+z");
    await expectCount("[data-note-element]", 0);
    await waitSaved();
    const stored = await api(`/api/workspaces/${workspace.id}`);
    const live = (stored.canvas.data.elements ?? []).filter((candidate) => !candidate.isDeleted && candidate.customData?.notespaceNote);
    assert.equal(live.length, 0, "Undo leaves no live Note reference on the Canvas");
    await click(role("link", "Notespace home", { exact: true }));
    await waitUrl(/\/$/);
    await waitFor(async () => (await apiResponse(`/api/notes/${noteId}`)).status === 404, "undone empty Note is removed after leaving the workspace");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("critical: undo reverts a typed Note edit and the saved Note follows", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    const editor = "[data-note-element] .ProseMirror";
    await expectFocused(editor);
    const typed = "undo target text";
    await fill(editor, typed);
    await waitSaved();
    assert.match(JSON.stringify((await api(`/api/notes/${noteId}`)).document), new RegExp(typed), "typed text is saved before undo");
    await expectFocused(editor);
    await press("Control+z");
    await waitFor(async () => !JSON.stringify((await api(`/api/notes/${noteId}`)).document).includes(typed), "Undo removes the typed text from the saved Note");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("critical: checklist state persists after reload", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    const card = "[data-note-element]";
    const editor = `${card} .ProseMirror`;
    await expectFocused(editor);
    await typeText("- [ ] buy milk");
    await waitSaved();
    await press("Escape");
    await expectCount(editor, 0);
    await click(`${card} [data-note-read-view] ul[data-type="taskList"] input[type="checkbox"]`);
    await waitSaved();

    await openWorkspace(workspace.id);
    await visible(card);
    await expectCount(`${card} [data-type="taskItem"][data-checked="true"]`, 1);
    const savedDoc = (await api(`/api/notes/${noteId}`)).document;
    assert.equal(savedDoc.type, "doc");
    assert.equal(savedDoc.version, 2);
    const tasks = findBlocksByType(savedDoc.content, "taskItem");
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].attrs?.checked, true, "checked state is saved in the Canonical Doc JSON v2 document");
    assert.match(JSON.stringify(tasks[0]), /buy milk/);
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("critical: Note edits flush before leaving the Canvas", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    const editor = "[data-note-element] .ProseMirror";
    const typed = "typed right before leaving the canvas";
    await fill(editor, typed);
    await click(role("link", "Notespace home", { exact: true }));
    await waitUrl(/\/$/);
    assert.match(JSON.stringify((await api(`/api/notes/${noteId}`)).document), new RegExp(typed), "Note content saved before navigation");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("critical: Note 409 conflict surfaces Recover and rebases the local draft on explicit recovery", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  let fault;
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    const editor = "[data-note-element] .ProseMirror";
    const draft = "draft that hit a revision conflict";
    fault = await injectFault({ method: "PUT", path: `/api/notes/${noteId}`, times: 1,
      respond: () => ({ status: 409, body: JSON.stringify({ error: "Note revision conflict" }) }) });
    await fill(editor, draft);
    await waitFor(async () => (await count(role("button", "Recover Note"))) > 0, "Conflicting Note write exposes Recover Note");
    assert.match(await textOf(editor), /draft that hit a revision conflict/, "Local draft survives the conflict");
    await clearFault(fault);
    fault = null;
    await click(role("button", "Recover Note"));
    await waitFor(async () => JSON.stringify((await api(`/api/notes/${noteId}`)).document).includes("draft that hit a revision conflict"), "Explicit recovery persists the draft");
  } finally {
    if (fault) await clearFault(fault);
    await cleanupWorkspace(workspace.id);
  }
});

test("critical: Note rate-limited save (429) is a recoverable failure with Retry save", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  let fault;
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    const editor = "[data-note-element] .ProseMirror";
    fault = await injectFault({ method: "PUT", path: `/api/notes/${noteId}`, times: 1,
      respond: () => ({ status: 429, body: JSON.stringify({ error: "Too many Note writes" }) }) });
    await fill(editor, "rate limited draft");
    await waitFor(async () => (await count(role("button", "Retry save"))) > 0, "Rate-limited Note save exposes Retry save");
    await clearFault(fault);
    fault = null;
    await click(role("button", "Retry save"));
    await waitSaved();
    assert.match(JSON.stringify((await api(`/api/notes/${noteId}`)).document), /rate limited draft/, "Retry persists the rate-limited draft");
  } finally {
    if (fault) await clearFault(fault);
    await cleanupWorkspace(workspace.id);
  }
});

test("critical: Note moves and resizes at a non-default zoom and keeps its content", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    const card = "[data-note-element]";
    const text = "zoomed note keeps its text";
    await fill(`${card} .ProseMirror`, text);
    await waitSaved();
    await press("Escape");
    await expectCount(`${card} .ProseMirror`, 0);
    await zoomInCanvas(2);
    const storedGeometry = async () => {
      const stored = await api(`/api/workspaces/${workspace.id}`);
      const element = (stored.canvas.data.elements ?? []).find((candidate) => !candidate.isDeleted && candidate.customData?.notespaceNote);
      return { x: element.x, y: element.y, width: element.width, height: element.height };
    };
    const before = await storedGeometry();
    const cardBox = await visualBox(card);
    await drag({ x: cardBox.x + cardBox.width / 2, y: cardBox.y + cardBox.height / 2 },
      { x: cardBox.x + cardBox.width / 2 + 120, y: cardBox.y + cardBox.height / 2 + 60 });
    await waitFor(async () => (await storedGeometry()).x !== before.x, "Dragging moves the Note instance");
    await waitSaved();
    const moved = await storedGeometry();
    assert.ok(Math.abs(moved.width - before.width) < 1 && Math.abs(moved.height - before.height) < 1, "Move must not change size");

    const movedBox = await visualBox(card);
    await drag({ x: movedBox.x + movedBox.width, y: movedBox.y + movedBox.height },
      { x: movedBox.x + movedBox.width + 60, y: movedBox.y + movedBox.height + 30 });
    await waitFor(async () => (await storedGeometry()).width > moved.width + 10, "Corner drag resizes the Note instance");
    await waitSaved();
    const resized = await storedGeometry();
    assert.ok(resized.width > moved.width, "Resize grows the width");
    const stored = await api(`/api/notes/${noteId}`);
    assert.match(JSON.stringify(stored.document), new RegExp(text), "Geometry changes never touch note content");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

async function canvasNoteIds(workspaceId) {
  const stored = await api(`/api/workspaces/${workspaceId}`);
  return (stored.canvas.data.elements ?? [])
    .filter((candidate) => !candidate.isDeleted && candidate.customData?.notespaceNote)
    .map((candidate) => candidate.customData.notespaceNote.noteId);
}

test("critical: multi-selected Notes stay intact and removing instances keeps canonical Notes", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const editor = "[data-note-element] .ProseMirror";
    const texts = ["first multi-select note", "second multi-select note"];
    const noteTool = '[role="toolbar"][aria-label="Canvas tools"] button[aria-label="Note"]';
    for (const text of texts) {
      await visible(noteTool);
      await click(noteTool);
      await visible(editor);
      await fill(editor, text);
      await waitSaved();
      await press("Escape");
      await expectCount(editor, 0);
    }
    const ids = await canvasNoteIds(workspace.id);
    assert.equal(ids.length, 2, "Two live Note instances exist before selection");

    const boxes = await execute(() => [...document.querySelectorAll("[data-note-element]")].map((node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }));
    assert.equal(boxes.length, 2, "Both Note cards are rendered");
    const left = Math.min(...boxes.map((b) => b.x)) - 30;
    const top = Math.min(...boxes.map((b) => b.y)) - 30;
    const right = Math.max(...boxes.map((b) => b.x + b.width)) + 30;
    const bottom = Math.max(...boxes.map((b) => b.y + b.height)) + 30;
    await drag({ x: left, y: top }, { x: right, y: bottom });

    await press("Delete");
    await waitFor(async () => (await canvasNoteIds(workspace.id)).length === 0, "Removing the selected instances clears the Canvas references");
    for (const id of ids) {
      const note = await api(`/api/notes/${id}`);
      assert.ok(note.document, "Canonical Note survives instance removal");
    }
    const kept = await Promise.all(ids.map(async (id) => JSON.stringify((await api(`/api/notes/${id}`)).document)));
    assert.ok(kept.some((document) => document.includes(texts[0])) && kept.some((document) => document.includes(texts[1])), "Both Note texts survive multi-select removal");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("Note read view renders Markdown semantics and scales as one surface with zoom", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    const card = "[data-note-element]";
    await press("Escape");
    await expectCount(`${card} .ProseMirror`, 0);
    const stored = await api(`/api/workspaces/${workspace.id}`);
    const carrier = (stored.canvas.data.elements ?? []).find((candidate) => !candidate.isDeleted && candidate.customData?.notespaceNote);
    assert.equal(carrier.opacity, 0, "The scene carrier is invisible; the card surface is drawn with theme tokens");

    const current = await api(`/api/notes/${noteId}`);
    const richDoc = {
      type: "doc",
      version: 2,
      content: [
        { type: "heading", attrs: { blockId: "h-rich", level: 2 }, content: [{ type: "text", text: "Rich heading" }] },
        {
          type: "bulletList",
          attrs: { blockId: "ul-rich" },
          content: [
            { type: "listItem", attrs: { blockId: "li-1" }, content: [{ type: "paragraph", attrs: { blockId: "p-li1" }, content: [{ type: "text", text: "first item" }] }] },
            { type: "listItem", attrs: { blockId: "li-2" }, content: [{ type: "paragraph", attrs: { blockId: "p-li2" }, content: [{ type: "text", text: "second item" }] }] },
          ],
        },
        {
          type: "paragraph",
          attrs: { blockId: "p-rich" },
          content: [
            { type: "text", text: "bold", marks: [{ type: "bold" }] },
            { type: "text", text: " " },
            { type: "text", text: "external", marks: [{ type: "link", attrs: { href: "https://example.com/docs" } }] },
          ],
        },
      ],
    };
    await api(`/api/notes/${noteId}`, { method: "PUT", body: { document: richDoc, expectedRevision: current.revision } });

    await openWorkspace(workspace.id);
    await visible(`${card} [data-note-read-view] h2`);
    await containsText(`${card} h2`, "Rich heading");
    await expectCount(`${card} ul li`, 2);
    await expectCount(`${card} strong`, 1);
    await expectCount(`${card} a[href="https://example.com/docs"][target="_blank"][rel~="noopener"]`, 1);
    await expectCount(`${card} .ProseMirror`, 0);

    const proportions = () => execute((selector) => {
      const surface = document.querySelector(selector);
      const heading = surface?.querySelector("h2");
      if (!surface || !heading) return null;
      return { cardWidth: surface.getBoundingClientRect().width, headingRatio: heading.getBoundingClientRect().height / surface.getBoundingClientRect().width };
    }, card);
    const before = await proportions();
    await zoomInCanvas(2);
    await waitFor(async () => (await proportions()).cardWidth > before.cardWidth * 1.1, "Zooming in enlarges the card");
    const after = await proportions();
    assert.ok(Math.abs(after.headingRatio - before.headingRatio) / before.headingRatio < 0.03, `Content scales with the card (${before.headingRatio} vs ${after.headingRatio})`);
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("critical: typed block document survives save and reload intact", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    const card = "[data-note-element]";
    const editor = `${card} .ProseMirror`;
    await expectFocused(editor);
    await typeText("## Plan");
    await press("Enter");
    await typeText("- first");
    await press("Enter");
    await typeText("second");
    await press("Enter");
    await press("Enter");
    await typeText("closing paragraph");
    await press("Enter");
    await typeText("```js ");
    await typeText("const small = 1 < 2;");
    await waitSaved();
    const saved = await api(`/api/notes/${noteId}`);
    assert.equal(saved.document.type, "doc");
    assert.equal(saved.document.version, 2);
    assert.match(JSON.stringify(saved.document), /const small = 1 < 2;/);

    await press("Escape");
    await openWorkspace(workspace.id);
    await visible(`${card} [data-note-read-view] h2`);
    await expectCount(`${card} ul li`, 2);
    await containsText(`${card} pre code`, "const small = 1 < 2;");
    assert.deepEqual((await api(`/api/notes/${noteId}`)).document, saved.document, "Reload does not rewrite the Canonical Doc JSON v2 document");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("critical: duplicating a Note creates a new Note with the same content", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const sourceId = await createNoteOnCanvas(workspace.id);
    const text = "duplicate source keeps its text";
    await fill("[data-note-element] .ProseMirror", text);
    await waitSaved();
    await press("Escape");
    await expectCount("[data-note-element] .ProseMirror", 0);
    await press("Enter");
    await visible("[data-note-element] .ProseMirror");
    await expectCount(role("menu", "Object context menu"), 0);
    await press("Escape");
    await expectCount("[data-note-element] .ProseMirror", 0);
    const menu = await openNoteMenu();
    await expectCount(role("button", "AI writing"), 0);
    await expectCount(role("button", "Import .md"), 0);
    await click(role("menuitem", /Duplicate/, { scope: menu }));
    await waitFor(async () => (await canvasNoteIds(workspace.id)).length === 2, "Duplicate adds a second Canvas instance");
    const ids = await canvasNoteIds(workspace.id);
    assert.ok(ids.includes(sourceId), "The source Note keeps its identity");
    const copyId = ids.find((id) => id !== sourceId);
    assert.ok(copyId, "The duplicate references a different Note");
    await waitFor(async () => JSON.stringify((await api(`/api/notes/${copyId}`)).document).includes(text), "The new Note carries the copied content");
    const source = await api(`/api/notes/${sourceId}`);
    assert.match(JSON.stringify(source.document), new RegExp(text), "Editing the copy later must not change the source; the source still has its text");

    await click(role("menuitem", /Remove instance/, { scope: await openNoteMenu('[data-note-selected="true"]') }));
    await waitFor(async () => (await canvasNoteIds(workspace.id)).length === 1, "Remove instance removes the selected card from Canvas");
    await containsText('[aria-label="Notifications"]', "Note removed from Canvas. The Note itself remains.");
    await click(role("button", "Undo", { scope: role("region", "Notifications") }));
    await waitFor(async () => (await canvasNoteIds(workspace.id)).length === 2, "Undo restores the removed Note instance");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("critical: native Ctrl+D copy of a Note card gets its own Note and never shares an instance", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const sourceId = await createNoteOnCanvas(workspace.id);
    const text = "native copy keeps the same text";
    await fill("[data-note-element] .ProseMirror", text);
    await waitSaved();
    await press("Escape");
    await expectCount("[data-note-element] .ProseMirror", 0);
    const point = await execute(() => {
      const rect = document.querySelector("[data-note-element]").getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await drag(point, point);
    await press("Control+d");
    await waitFor(async () => (await canvasNoteRefs(workspace.id)).length === 2, "Native duplicate adds a second live instance");
    await waitSaved();
    const refs = await canvasNoteRefs(workspace.id);
    assert.equal(new Set(refs.map((ref) => ref.instanceId)).size, 2, "Copies never share an instance identity");
    assert.equal(new Set(refs.map((ref) => ref.noteId)).size, 2, "The copy gets its own Note, not the source's");
    assert.ok(refs.some((ref) => ref.noteId === sourceId), "The original keeps its Note");
    const copy = refs.find((ref) => ref.noteId !== sourceId);
    await waitFor(async () => JSON.stringify((await api(`/api/notes/${copy.noteId}`)).document).includes(text), "The copy carries the source content");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("cross-workspace linked Note instances share canonical content and keep instance removal isolated", { timeout: 180_000 }, async () => {
  const token = `Linked${Date.now()}`;
  const workspaceA = await createWorkspace(`Note Link A ${token}`);
  const workspaceB = await createWorkspace(`Note Link B ${token}`);
  try {
    await openWorkspace(workspaceA.id);
    const noteId = await createNoteOnCanvas(workspaceA.id);
    const editor = "[data-note-element] .ProseMirror";
    const initialHeadline = `${token} alpha headline`;
    await fill(editor, initialHeadline);
    await waitSaved();
    await press("Escape");
    await expectCount(editor, 0);

    await openWorkspace(workspaceB.id);
    await expectCount("[data-note-element]", 0);
    await click(role("button", "Search Notespace", { exact: true }));
    await fill(placeholder("Search workspaces or cards…"), initialHeadline);
    const dialog = role("dialog", "Quick Open");
    await visible(role("button", new RegExp(initialHeadline), { scope: dialog }));
    await click(role("button", "Place", { scope: dialog, exact: true }));
    await visible("[data-note-element]");
    await containsText("[data-note-element]", initialHeadline);
    await waitFor(async () => (await canvasNoteIds(workspaceB.id)).includes(noteId), "Workspace B persists the linked Note instance");

    await openWorkspace(workspaceA.id);
    await doubleClick("[data-note-element]");
    await visible(editor);
    const updatedHeadline = `${token} synced revision`;
    await fill(editor, updatedHeadline);
    await waitSaved();

    await openWorkspace(workspaceB.id);
    await containsText("[data-note-element]", updatedHeadline);

    await doubleClick("[data-note-element]");
    await visible(editor);
    await press("Escape");
    await expectCount(editor, 0);
    await click(role("menuitem", /Remove instance/, { scope: await openNoteMenu('[data-note-selected="true"]') }));
    await waitFor(async () => (await canvasNoteIds(workspaceB.id)).length === 0, "Workspace B removes only its linked instance");

    const note = await api(`/api/notes/${noteId}`);
    assert.match(JSON.stringify(note.document), new RegExp(updatedHeadline), "Canonical Note survives linked instance removal");
    assert.deepEqual(await canvasNoteIds(workspaceA.id), [noteId], "Workspace A still holds its linked Note instance");
  } finally {
    await cleanupWorkspace(workspaceA.id);
    await cleanupWorkspace(workspaceB.id);
  }
});

test("embedded Note opens its target through SPA navigation and renders missing targets", { timeout: 180_000 }, async () => {
  const token = `Embed${Date.now()}`;
  const workspaceA = await createWorkspace(`Embed Target ${token}`);
  const workspaceB = await createWorkspace(`Embed Host ${token}`);
  const editor = "[data-note-element] .ProseMirror";
  const putHost = async (hostId, targetNoteId, label) => {
    const current = await api(`/api/notes/${hostId}`);
    await api(`/api/notes/${hostId}`, {
      method: "PUT",
      body: {
        document: {
          type: "doc",
          version: 2,
          content: [
            { type: "paragraph", attrs: { blockId: "p-host" }, content: [{ type: "text", text: "Host note" }] },
            { type: "embedBlock", attrs: { blockId: "emb-1", targetType: "note", targetNoteId, label } },
          ],
        },
        expectedRevision: current.revision,
      },
    });
  };
  try {
    await openWorkspace(workspaceA.id);
    const targetId = await createNoteOnCanvas(workspaceA.id);
    const targetTitle = `${token} target architecture`;
    await fill(editor, targetTitle);
    await waitSaved();
    await press("Escape");
    await expectCount(editor, 0);

    await openWorkspace(workspaceB.id);
    const hostId = await createNoteOnCanvas(workspaceB.id);
    await fill(editor, "Host note");
    await waitSaved();
    await press("Escape");
    await expectCount(editor, 0);
    await putHost(hostId, targetId, "Embedded");

    await openWorkspace(workspaceB.id);
    const embedLink = `[data-note-element] [data-note-read-view] [data-note-embed="${targetId}"] a`;
    await visible(embedLink);
    await containsText(`[data-note-embed="${targetId}"]`, targetTitle);
    await click(embedLink);
    await waitUrl(new RegExp(`/cards/${targetId}$`));
    await containsText("main", targetTitle);

    const missingId = `missing-note-${Date.now()}`;
    await putHost(hostId, missingId, "Missing reference");
    await openWorkspace(workspaceB.id);
    await containsText(`[data-note-embed="${missingId}"][data-unresolved-reference="true"]`, "Unresolved reference — target card not found.");
  } finally {
    await cleanupWorkspace(workspaceA.id);
    await cleanupWorkspace(workspaceB.id);
  }
});

test("advanced block editor supports image paste, math validation recovery, tables, and callouts", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note Rich ${Date.now()}`);
  const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    const card = "[data-note-element]";
    const editor = `${card} .ProseMirror`;
    const readView = `${card} [data-note-read-view]`;
    await expectFocused(editor);

    await execute((selector, base64) => {
      const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], "diagram.png", { type: "image/png" }));
      document.querySelector(selector).dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, editor, tinyPng.toString("base64"));
    await waitFor(
      async () => findBlocksByType((await api(`/api/notes/${noteId}`)).document.content, "imageBlock")
        .some((block) => (block.attrs?.src ?? "").match(/\/api\/workspaces\/[^/]+\/assets\/.+/)),
      "Pasted image is stored as an imageBlock in Canonical Doc JSON v2",
    );
    const pastedImageBlock = findBlocksByType((await api(`/api/notes/${noteId}`)).document.content, "imageBlock")[0];

    const withInvalidMath = await api(`/api/notes/${noteId}`);
    await api(`/api/notes/${noteId}`, {
      method: "PUT",
      body: {
        document: {
          type: "doc",
          version: 2,
          content: [
            pastedImageBlock,
            { type: "mathBlock", attrs: { blockId: "math-bad", latex: "\\frac{1" } },
          ],
        },
        expectedRevision: withInvalidMath.revision,
      },
    });
    await openWorkspace(workspace.id);
    await visible(`${readView} [data-math-error="true"]`);
    assert.ok(
      findBlocksByType((await api(`/api/notes/${noteId}`)).document.content, "mathBlock")
        .some((block) => block.attrs?.latex === "\\frac{1"),
      "An invalid formula is shown as an error and never discarded",
    );

    const current = await api(`/api/notes/${noteId}`);
    const richDoc = {
      type: "doc",
      version: 2,
      content: [
        pastedImageBlock,
        { type: "mathBlock", attrs: { blockId: "math-ok", latex: "a^2 + b^2 = c^2" } },
        {
          type: "table",
          attrs: { blockId: "tbl-1" },
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [{ type: "paragraph", attrs: { blockId: "th-1" }, content: [{ type: "text", text: "Header 1" }] }] },
                { type: "tableHeader", content: [{ type: "paragraph", attrs: { blockId: "th-2" }, content: [{ type: "text", text: "Header 2" }] }] },
              ],
            },
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [{ type: "paragraph", attrs: { blockId: "td-1" }, content: [{ type: "text", text: "a" }] }] },
                { type: "tableCell", content: [{ type: "paragraph", attrs: { blockId: "td-2" }, content: [{ type: "text", text: "b" }] }] },
              ],
            },
          ],
        },
        {
          type: "blockquote",
          attrs: { blockId: "callout-1", calloutTone: "note" },
          content: [{ type: "paragraph", attrs: { blockId: "p-callout" }, content: [{ type: "text", text: "Important callout reminder" }] }],
        },
      ],
    };
    await api(`/api/notes/${noteId}`, { method: "PUT", body: { document: richDoc, expectedRevision: current.revision } });

    await openWorkspace(workspace.id);
    await visible(`${readView} img[src*="/assets/"]`);
    await visible(`${readView} .notespace-note-math[data-latex="a^2 + b^2 = c^2"] .katex`);
    await containsText(`${readView} table`, "Header 1");
    await containsText(`${readView} [data-note-callout="note"]`, "Important callout reminder");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

async function canvasNoteRefs(workspaceId) {
  const stored = await api(`/api/workspaces/${workspaceId}`);
  return (stored.canvas.data.elements ?? [])
    .filter((candidate) => !candidate.isDeleted && candidate.customData?.notespaceNote)
    .map((candidate) => candidate.customData.notespaceNote);
}

test("critical: Note spawns a connected blank Note and supports manual graph arrows", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note Connector ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const sourceNoteId = await createNoteOnCanvas(workspace.id);
    const card = "[data-note-element]";
    const editor = `${card} .ProseMirror`;
    await fill(editor, "Root note");
    await waitSaved();
    await press("Escape");
    await expectCount(editor, 0);

    // Note is selected after exiting edit; hover the right edge to verify the '+' connector handle, then spawn with Alt+Shift+ArrowRight.
    const sourceBounds = await visualBox(card);
    await movePointer(sourceBounds.x + sourceBounds.width - 4, sourceBounds.y + sourceBounds.height / 2);
    await sleep(80);
    await visible(role("button", "Add connected shape right"));
    await press("Alt+Shift+ArrowRight");

    // Spawning creates a second blank Note card, immediately focused for writing, connected by a visible arrow.
    await waitFor(async () => (await count(card)) === 2, "Spawning adds a connected Note card");
    await visible(editor);
    await expectFocused(editor);
    await typeText("Child note");
    await waitSaved();

    const afterSpawn = await api(`/api/workspaces/${workspace.id}`);
    const live = (afterSpawn.canvas.data.elements ?? []).filter((candidate) => !candidate.isDeleted);
    const noteElements = live.filter((candidate) => candidate.customData?.notespaceNote);
    const arrows = live.filter((candidate) => candidate.type === "arrow");
    assert.equal(noteElements.length, 2, "Spawning creates a distinct second Note host");
    assert.equal(arrows.length, 1, "Spawning creates one connecting arrow");
    const childElement = noteElements.find((candidate) => candidate.customData.notespaceNote.noteId !== sourceNoteId);
    const sourceElement = noteElements.find((candidate) => candidate.customData.notespaceNote.noteId === sourceNoteId);
    assert.ok(childElement && sourceElement, "Both source and spawned Note have distinct Note identities");
    assert.equal(arrows[0].opacity, 100, "Connector arrow is visible even though Note hosts have opacity 0");
    assert.equal(arrows[0].startBinding?.elementId, sourceElement.id, "Connector starts bound to source Note");
    assert.equal(arrows[0].endBinding?.elementId, childElement.id, "Connector ends bound to spawned Note");
    assert.match(JSON.stringify((await api(`/api/notes/${childElement.customData.notespaceNote.noteId}`)).document), /Child note/);

    // Deleting the spawned Note removes its connected arrow with it and leaves the source Note alone.
    await press("Escape");
    await expectCount(editor, 0);
    await press("Delete");
    await waitFor(async () => (await canvasNoteRefs(workspace.id)).length === 1, "Deleting the spawned Note removes only its host");
    await waitSaved();
    const afterDelete = await api(`/api/workspaces/${workspace.id}`);
    const survivingArrows = (afterDelete.canvas.data.elements ?? []).filter((candidate) => !candidate.isDeleted && candidate.type === "arrow");
    assert.equal(survivingArrows.length, 0, "Deleting a Note removes its connected arrow");

    // Manual arrow drawing from a Rectangle to the Note binds into the Note host.
    const currentSourceBounds = await visualBox(card);
    const toolbar = role("toolbar", "Canvas tools");
    await click(role("button", "Rectangle", { exact: true, scope: toolbar }));
    const shapeLeft = currentSourceBounds.x + currentSourceBounds.width + 80;
    const shapeTop = currentSourceBounds.y;
    await drag({ x: shapeLeft, y: shapeTop }, { x: shapeLeft + 100, y: shapeTop + 60 });
    await click(role("button", "Arrow", { exact: true, scope: toolbar }));
    await drag(
      { x: shapeLeft + 8, y: shapeTop + 30 },
      { x: currentSourceBounds.x + currentSourceBounds.width - 8, y: currentSourceBounds.y + currentSourceBounds.height / 2 },
    );
    await waitSaved();
    const afterManual = await api(`/api/workspaces/${workspace.id}`);
    const manualLive = (afterManual.canvas.data.elements ?? []).filter((candidate) => !candidate.isDeleted);
    const rect = manualLive.find((candidate) => candidate.type === "rectangle" && !candidate.customData?.notespaceNote);
    assert.ok(rect, "Manual shape created on Canvas");
    const boundArrows = manualLive.filter((candidate) => candidate.type === "arrow");
    assert.ok(
      boundArrows.some(
        (candidate) =>
          candidate.startBinding?.elementId === rect.id
          && candidate.endBinding?.elementId === sourceElement.id,
      ),
      `Manually drawn arrow binds between the Rectangle (${rect.id}) and the Note host (${sourceElement.id}); got: ${JSON.stringify(boundArrows.map((arrow) => ({ id: arrow.id, start: arrow.startBinding?.elementId, end: arrow.endBinding?.elementId })))}`,
    );
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("Note fold geometry, card colors, and Alt+DoubleClick placement persist across reload", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note Fold ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    await createNoteOnCanvas(workspace.id);
    const card = "[data-note-element]";
    const editor = `${card} .ProseMirror`;
    await fill(editor, "Foldable headline\nSecond body line\nThird body line");
    await waitSaved();
    await press("Escape");
    await expectCount(editor, 0);

    const unfoldedBox = await visualBox(card);
    assert.ok(unfoldedBox.height >= 170, `Unfolded height starts at normal card height (got ${unfoldedBox.height})`);

    await click(role("menuitem", "Fold", { exact: true, scope: await openNoteMenu(card) }));
    await visible(`${card}[data-note-compact="true"]`);
    await waitFor(async () => Math.abs((await visualBox(card)).height - 48) < 4, "Folded card collapses to 48px");
    await waitSaved();

    const storedFolded = await api(`/api/workspaces/${workspace.id}`);
    const foldedEl = (storedFolded.canvas.data.elements ?? []).find((candidate) => !candidate.isDeleted && candidate.customData?.notespaceNote);
    assert.equal(foldedEl?.customData?.notespaceNote?.compact, true);
    assert.equal(Math.round(foldedEl?.height ?? 0), 48);

    const foldedMenu = await openNoteMenu(card);
    await visible(role("menuitem", "Unfold", { exact: true, scope: foldedMenu }));
    await click(role("menuitem", "Unfold", { exact: true, scope: foldedMenu }));
    await visible(`${card}:not([data-note-compact="true"])`);
    await waitFor(async () => (await visualBox(card)).height >= 170, "Unfolding restores original card height");

    const currentBox = await visualBox(card);
    await clickAt(currentBox.x + currentBox.width / 2, currentBox.y + currentBox.height / 2);
    await press("Control+Alt+Enter");
    await visible(`${card}[data-note-compact="true"]`);
    await press("Control+Alt+Enter");
    await visible(`${card}:not([data-note-compact="true"])`);

    const styleMenu = await openNoteMenu(card);
    await click(role("button", "Card color blue", { scope: styleMenu }));
    await visible(`${card}[data-note-color="blue"]`);
    await click(role("button", "Card shape square", { scope: styleMenu }));
    await visible(`${card}[data-note-shape="square"]`);
    await press("Escape");
    await waitSaved();

    await openWorkspace(workspace.id);
    await visible(`${card}[data-note-color="blue"]`);
    await visible(`${card}[data-note-shape="square"]`);

    const placedBox = await visualBox(card);
    const emptyPoint = await execute((box) => {
      const rect = document.querySelector(".excalidraw__canvas").getBoundingClientRect();
      return {
        x: Math.min(rect.right - 80, Math.max(rect.left + 80, box.x + box.width + 180)),
        y: Math.min(rect.bottom - 80, Math.max(rect.top + 80, box.y + 80)),
      };
    }, placedBox);
    await execute((x, y) => {
      const canvas = document.querySelector(".excalidraw__canvas");
      canvas.dispatchEvent(new MouseEvent("dblclick", {
        bubbles: true,
        cancelable: true,
        altKey: true,
        clientX: x,
        clientY: y,
      }));
    }, emptyPoint.x, emptyPoint.y);

    await expectCount(card, 2);
    await visible(editor);
    await expectFocused(editor);
    await typeText("Placed via Alt double click");
    await waitSaved();
    assert.equal((await canvasNoteIds(workspace.id)).length, 2, "Alt+DoubleClick creates and persists a second Note");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("read-mode checklist and toggle stay interactive without editing and Delete restores via Undo", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note Read Interactive ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    const card = "[data-note-element]";
    const editor = `${card} .ProseMirror`;
    await press("Escape");
    await expectCount(editor, 0);

    const current = await api(`/api/notes/${noteId}`);
    await api(`/api/notes/${noteId}`, {
      method: "PUT",
      body: {
        document: {
          type: "doc",
          version: 2,
          content: [
            {
              type: "taskList",
              attrs: { blockId: "tl-read" },
              content: [
                {
                  type: "taskItem",
                  attrs: { blockId: "ti-read", checked: false },
                  content: [{ type: "paragraph", attrs: { blockId: "p-read-task" }, content: [{ type: "text", text: "Read-mode task" }] }],
                },
              ],
            },
            {
              type: "toggle",
              attrs: { blockId: "tog-read", open: true },
              content: [
                { type: "toggleSummary", content: [{ type: "text", text: "Toggle summary" }] },
                {
                  type: "toggleContent",
                  content: [{ type: "paragraph", attrs: { blockId: "p-tog-body" }, content: [{ type: "text", text: "Toggle hidden body" }] }],
                },
              ],
            },
          ],
        },
        expectedRevision: current.revision,
      },
    });
    await openWorkspace(workspace.id);

    await visible(`${card} [data-note-read-view] div[data-note-toggle][data-open="true"]`);
    await containsText(card, "Toggle hidden body");

    await click(`${card} [data-note-read-view] input[type="checkbox"]`);
    await visible(`${card} [data-type="taskItem"][data-checked="true"]`);
    await expectCount(editor, 0);

    await click(`${card} [data-note-read-view] .notespace-note-toggle-trigger`);
    await visible(`${card} [data-note-read-view] div[data-note-toggle][data-open="false"]`);
    await expectCount(editor, 0);
    await waitSaved();

    await openWorkspace(workspace.id);
    await visible(`${card} [data-type="taskItem"][data-checked="true"]`);
    await visible(`${card} [data-note-read-view] div[data-note-toggle][data-open="false"]`);
    const savedDoc = (await api(`/api/notes/${noteId}`)).document;
    assert.equal(savedDoc.type, "doc");
    assert.equal(savedDoc.version, 2);
    const savedTask = findBlocksByType(savedDoc.content, "taskItem")[0];
    assert.equal(savedTask?.attrs?.checked, true);
    const savedToggle = findBlocksByType(savedDoc.content, "toggle")[0];
    assert.equal(savedToggle?.attrs?.open, false);

    const cardBox = await visualBox(card);
    await clickAt(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
    await press("Delete");
    await expectCount(card, 0);
    await containsText('[aria-label="Notifications"]', "Note removed from Canvas. The Note itself remains.");
    await click(role("button", "Undo", { scope: role("region", "Notifications") }));
    await expectCount(card, 1);
    await containsText(card, "Read-mode task");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("Note supports Side Panel editing, Info & backlinks, and Cards library placement via Right Dock", { timeout: 180_000 }, async () => {
  const token = `Slice23${Date.now()}`;
  const workspaceA = await createWorkspace(`Note Dock A ${token}`);
  const workspaceB = await createWorkspace(`Note Dock B ${token}`);
  try {
    await openWorkspace(workspaceA.id);
    const sourceNoteId = await createNoteOnCanvas(workspaceA.id);
    const card = "[data-note-element]";
    const editor = `${card} .ProseMirror`;
    const primaryHeading = `Primary heading ${token}`;
    await expectFocused(editor);
    await fill(editor, primaryHeading);
    await waitSaved();
    await press("Escape");
    await expectCount(editor, 0);

    const linkedNoteId = await createNoteOnCanvas(workspaceA.id);
    await fill(editor, `Linked target ${token}`);
    await waitSaved();
    await press("Escape");
    await expectCount(editor, 0);
    const source = await api(`/api/notes/${sourceNoteId}`);
    await api(`/api/notes/${sourceNoteId}`, {
      method: "PUT",
      body: {
        document: {
          type: "doc",
          version: 2,
          content: [
            { type: "paragraph", attrs: { blockId: "p-primary" }, content: [{ type: "text", text: primaryHeading }] },
            {
              type: "paragraph",
              attrs: { blockId: "p-link" },
              content: [{ type: "noteReference", attrs: { targetType: "note", targetId: linkedNoteId, label: "Linked" } }],
            },
          ],
        },
        expectedRevision: source.revision,
      },
    });
    await openWorkspace(workspaceA.id);
    await expectCount(card, 2);
    const elements = (await api(`/api/workspaces/${workspaceA.id}`)).canvas.data.elements.filter((candidate) => !candidate.isDeleted && candidate.customData?.notespaceNote);
    const sourceEl = elements.find((candidate) => candidate.customData.notespaceNote.noteId === sourceNoteId);
    const linkedEl = elements.find((candidate) => candidate.customData.notespaceNote.noteId === linkedNoteId);

    await click(role("menuitem", /Open in Side Panel/, { scope: await openNoteMenu(`[data-note-element="${sourceEl.id}"]`) }));
    const sideCardsDrawer = "[data-notespace-right-drawer='sidecards']";
    await visible(sideCardsDrawer);
    await click(`${sideCardsDrawer} button[aria-label="Edit card"]`);
    await visible(`${sideCardsDrawer} .ProseMirror`);
    await expectCount(`${card} .ProseMirror`, 0);

    await click(`${sideCardsDrawer} .ProseMirror`);
    await press("Control+End");
    await typeText(" side-panel-edit");
    await waitSaved();
    await click(`${sideCardsDrawer} button[aria-label="Finish editing"]`);
    await expectCount(`${sideCardsDrawer} .ProseMirror`, 0);
    await containsText(`[data-note-element="${sourceEl.id}"]`, "side-panel-edit");

    await click(role("menuitem", "Info & backlinks", { exact: true, scope: await openNoteMenu(`[data-note-element="${linkedEl.id}"]`) }));
    const infoDrawer = "[data-notespace-right-drawer='info']";
    await visible(infoDrawer);
    await containsText(infoDrawer, workspaceA.title);
    await containsText(infoDrawer, primaryHeading);
    await click(role("button", "Close right drawer", { exact: true }));
    await expectCount("[data-notespace-right-drawer]", 0);

    await openWorkspace(workspaceB.id);
    await expectCount(card, 0);
    await click(role("button", "Toggle side panel", { exact: true }));
    await visible("[data-notespace-right-rail]");
    await click('[data-right-rail-mode="library"]');
    const libDrawer = "[data-notespace-right-drawer='library']";
    await visible(libDrawer);
    await click(role("tab", "All", { exact: true }));
    await fill(ariaLabel("Search cards"), primaryHeading);
    const drawerCard = `${libDrawer} [data-note-card-id="${sourceNoteId}"]`;
    await visible(drawerCard);
    await click(drawerCard);
    await visible(sideCardsDrawer);
    await click(role("button", `Place ${primaryHeading}`, { exact: true, scope: sideCardsDrawer }));
    await expectCount(card, 1);
    await waitFor(async () => (await canvasNoteIds(workspaceB.id)).includes(sourceNoteId), "Placed existing Note persists on Workspace B");
    await waitSaved();
  } finally {
    await cleanupWorkspace(workspaceA.id);
    await cleanupWorkspace(workspaceB.id);
  }
});

test("Note renders safe inline marks and shows script-like text literally without execution", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Note Inline HTML ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const noteId = await createNoteOnCanvas(workspace.id);
    const card = "[data-note-element]";
    await press("Escape");
    await expectCount(`${card} .ProseMirror`, 0);
    const current = await api(`/api/notes/${noteId}`);
    const safeDoc = {
      type: "doc",
      version: 2,
      content: [
        {
          type: "paragraph",
          attrs: { blockId: "p-marks" },
          content: [
            { type: "text", text: "Marked", marks: [{ type: "highlight", attrs: { tone: "yellow" } }] },
            { type: "text", text: " " },
            { type: "text", text: "Colored", marks: [{ type: "textColor", attrs: { color: "blue" } }] },
            { type: "text", text: " " },
            { type: "text", text: "Underlined", marks: [{ type: "underline" }] },
          ],
        },
        {
          type: "paragraph",
          attrs: { blockId: "p-script" },
          content: [{ type: "text", text: "<script>window.__noteXss = 1</script>" }],
        },
        {
          type: "paragraph",
          attrs: { blockId: "p-img" },
          content: [{ type: "text", text: 'Inline <img src=x onerror="window.__noteXss = 2"> and [bad](javascript:window.__noteXss=3)' }],
        },
      ],
    };
    await api(`/api/notes/${noteId}`, { method: "PUT", body: { document: safeDoc, expectedRevision: current.revision } });

    await openWorkspace(workspace.id);
    const readView = `${card} [data-note-read-view]`;
    await visible(`${readView} mark[data-note-highlight="yellow"]`);
    await visible(`${readView} span[data-note-text-color="blue"]`);
    await visible(`${readView} u`);
    await containsText(readView, "<script>window.__noteXss = 1</script>");
    await expectCount(`${readView} script, ${readView} img[onerror], ${readView} a[href^="javascript:"]`, 0);
    assert.equal(await execute(() => window.__noteXss ?? null), null, "No authored HTML or link ran script");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

async function liveElements(workspaceId) {
  const stored = await api(`/api/workspaces/${workspaceId}`);
  return (stored.canvas.data.elements ?? []).filter((candidate) => !candidate.isDeleted);
}

/** Distance from a connection endpoint to the box it is bound to; zero when inside it. */
function endpointGap(elements, arrow, end) {
  const target = elements.find((candidate) => candidate.id === arrow[end].elementId);
  const point = arrow.points[end === "startBinding" ? 0 : arrow.points.length - 1];
  const x = arrow.x + point[0];
  const y = arrow.y + point[1];
  return Math.hypot(Math.max(target.x - x, 0, x - target.x - target.width), Math.max(target.y - y, 0, y - target.y - target.height));
}

async function drawShape(origin, x, y) {
  await click(role("button", "Rectangle", { exact: true, scope: role("toolbar", "Canvas tools") }));
  await drag({ x: origin.x + x, y: origin.y + y }, { x: origin.x + x + 120, y: origin.y + y + 80 });
  await press("Escape");
}

async function drawConnection(origin, from, to) {
  await press("c");
  await drag({ x: origin.x + from[0], y: origin.y + from[1] }, { x: origin.x + to[0], y: origin.y + to[1] }, 20);
}

async function labelSelectedConnection(text) {
  const input = 'input[placeholder="Label..."]';
  await press("Enter");
  await visible(input);
  if (text) await typeText(text);
  await press("Enter");
  await expectCount(input, 0);
}

test("critical: connections follow a folded Note and keep label history and removal clean", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Connection ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    await createNoteOnCanvas(workspace.id);
    const card = "[data-note-element]";
    await fill(`${card} .ProseMirror`, "Headline\nA\nB\nC\nD\nE\nF\nG");
    await waitSaved();
    await press("Escape");
    await expectCount(`${card} .ProseMirror`, 0);
    await press("Escape");
    const cardBox = await visualBox(card);
    const origin = { x: cardBox.x + cardBox.width + 140, y: cardBox.y + cardBox.height + 20 };
    await drawShape(origin, 0, 0);
    await drawConnection(origin, [10, 20], [-140 - cardBox.width / 2, -32]);

    const connection = async () => {
      const elements = await liveElements(workspace.id);
      return { elements, arrow: elements.find((candidate) => candidate.type === "arrow") };
    };
    const attached = async (message) => waitFor(async () => {
      const { elements, arrow } = await connection();
      return Boolean(arrow?.startBinding && arrow.endBinding)
        && endpointGap(elements, arrow, "startBinding") < 12
        && endpointGap(elements, arrow, "endBinding") < 12;
    }, message);
    await attached("The drawn connection is bound at both ends");
    const drawn = (await connection()).arrow;

    await labelSelectedConnection("depends on");
    await labelSelectedConnection("");
    await press("Control+z");
    await waitFor(async () => !(await connection()).arrow.customData?.notespaceConnectionLabel, "One undo removes the label: confirming it unchanged added no step");
    await press("Control+Shift+z");

    await press("Escape");
    const placed = await visualBox(card);
    await clickAt(placed.x + 30, placed.y + 30);
    await press("Control+Alt+Enter");
    await visible(`${card}[data-note-compact="true"]`);
    await waitFor(async () => (await connection()).arrow.points.at(-1)[1] < drawn.points.at(-1)[1] - 100, "The endpoint rises with the folded card edge");
    await attached("The connection stays attached to the folded Note");

    await press("Control+z");
    await visible(`${card}:not([data-note-compact="true"])`);
    await attached("Undoing the fold re-routes the connection");
    await waitFor(async () => Math.abs((await connection()).arrow.points.at(-1)[1] - drawn.points.at(-1)[1]) < 1, "The original route returns");
    assert.equal((await connection()).arrow.customData.notespaceConnectionLabel, "depends on");

    await openWorkspace(workspace.id);
    await attached("The route survives reload");
    await press("Escape");

    const clickConnection = async () => {
      const { elements, arrow } = await connection();
      const note = elements.find((candidate) => candidate.customData?.notespaceNote);
      const view = await visualBox(card);
      const zoom = view.width / note.width;
      // A point well along the longest segment is on the drawn line, clear of the label at its middle.
      const segments = arrow.points.slice(1).map((point, index) => [arrow.points[index], point]);
      const [from, to] = segments.sort((a, b) => Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1]) - Math.hypot(a[1][0] - a[0][0], a[1][1] - a[0][1]))[0];
      await clickAt(
        view.x + (arrow.x + from[0] + (to[0] - from[0]) * 0.8 - note.x) * zoom,
        view.y + (arrow.y + from[1] + (to[1] - from[1]) * 0.8 - note.y) * zoom,
      );
    };
    const routedAsElbow = async (message) => {
      await attached(message);
      await waitFor(async () => {
        const { arrow } = await connection();
        const xs = arrow.points.map((point) => point[0]);
        const ys = arrow.points.map((point) => point[1]);
        const orthogonal = arrow.points.slice(1).every((point, index) => Math.abs(point[0] - arrow.points[index][0]) < 0.5 || Math.abs(point[1] - arrow.points[index][1]) < 0.5);
        // Selection and zoom-to-fit read width and height: every bend has to be inside them.
        return arrow.elbowed && orthogonal
          && arrow.width >= Math.max(...xs) - Math.min(...xs) - 0.5
          && arrow.height >= Math.max(...ys) - Math.min(...ys) - 0.5;
      }, `${message}: orthogonal and fully bounded`);
    };

    await clickConnection();
    const toolbar = role("toolbar", "Connection actions");
    await click('[aria-label="Connection actions"] button[title="Path style"]');
    await click(role("button", "Elbow", { exact: true, scope: toolbar }));
    await routedAsElbow("Switching to an elbow route");
    await press("Escape");
    const unfolded = await visualBox(card);
    await clickAt(unfolded.x + 30, unfolded.y + 30);
    const elbow = (await connection()).arrow;
    await press("Control+Alt+Enter");
    await visible(`${card}[data-note-compact="true"]`);
    await waitFor(async () => JSON.stringify((await connection()).arrow.points) !== JSON.stringify(elbow.points), "Folding re-routes the elbow");
    await routedAsElbow("The elbow follows the folded Note");
    await press("Control+z");
    await visible(`${card}:not([data-note-compact="true"])`);
    await waitFor(async () => {
      const { points } = (await connection()).arrow;
      return points.length === elbow.points.length && points.every((point, index) => Math.hypot(point[0] - elbow.points[index][0], point[1] - elbow.points[index][1]) < 1);
    }, "Undoing the fold restores the elbow route");
    await routedAsElbow("The elbow follows the undone fold");
    await waitFor(async () => Math.abs((await visualBox(card)).height - unfolded.height) < 2, "The card finished unfolding");
    await waitSaved();

    await press("Escape");
    await clickConnection();
    const { arrow } = await connection();
    assert.equal(arrow.customData.notespaceConnectionLabel, "depends on", "Route changes keep the label");
    await click(role("button", "Remove connection (Del)", { scope: toolbar }));
    await waitFor(async () => {
      const after = await liveElements(workspace.id);
      return after.length === 2 && after.every((candidate) => !(candidate.boundElements ?? []).some((bound) => bound.id === arrow.id));
    }, "Removing a connection keeps both objects and unbinds them");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("Section turned into a sub-workspace keeps inner connections and re-attaches crossing ones", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Section Connection ${Date.now()}`);
  let childId = null;
  try {
    await openWorkspace(workspace.id);
    const surface = await visualBox(".excalidraw__canvas.interactive");
    const origin = { x: surface.x + 260, y: surface.y + 200 };
    await drawShape(origin, 0, 0);
    await drawShape(origin, 250, 0);
    await drawShape(origin, 600, 220);
    await drawConnection(origin, [110, 40], [260, 40]);
    await labelSelectedConnection("inner");
    await press("Escape");
    await drawConnection(origin, [360, 70], [610, 260]);
    await press("Escape");
    // Marquee only the first two shapes, then wrap them in a Section.
    await drag({ x: origin.x - 60, y: origin.y - 60 }, { x: origin.x + 400, y: origin.y + 120 });
    await press("Control+Shift+g");
    await waitFor(async () => (await liveElements(workspace.id)).some((candidate) => candidate.type === "frame"), "Section created");
    const before = await liveElements(workspace.id);
    const outer = before.filter((candidate) => candidate.type === "rectangle").sort((a, b) => b.x - a.x)[0];
    const crossing = before.find((candidate) => candidate.type === "arrow" && candidate.endBinding?.elementId === outer.id);
    assert.ok(crossing, "A connection crosses the Section edge");

    await clickAt(origin.x - 28, origin.y + 40, { button: 2 });
    await click(role("menuitem", "Turn into sub-workspace"));

    await waitFor(async () => {
      const after = await liveElements(workspace.id);
      const tile = after.find((candidate) => candidate.customData?.notespaceWorkspaceShortcut);
      const arrows = after.filter((candidate) => candidate.type === "arrow");
      childId = tile?.customData.notespaceWorkspaceShortcut.targetWorkspaceId ?? childId;
      return Boolean(tile)
        && arrows.length === 1
        && arrows[0].id === crossing.id
        && arrows[0].startBinding?.elementId === tile.id
        && arrows[0].endBinding?.elementId === outer.id
        && endpointGap(after, arrows[0], "startBinding") < 12;
    }, "Only the crossing connection stays, attached to the tile");
    const child = await liveElements(childId);
    const inner = child.filter((candidate) => candidate.type === "arrow");
    assert.equal(inner.length, 1, "The inner connection moved with its objects");
    assert.equal(inner[0].customData?.notespaceConnectionLabel, "inner");
    assert.ok(child.some((candidate) => candidate.id === inner[0].startBinding?.elementId));
    assert.ok(child.some((candidate) => candidate.id === inner[0].endBinding?.elementId));
  } finally {
    await cleanupWorkspace(workspace.id);
    if (childId) await cleanupWorkspace(childId);
  }
});

test("a Card lists its connected objects apart from backlinks and follows them", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Neighbors ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const addCard = async (title) => {
      await createNoteOnCanvas(workspace.id);
      await fill('[data-note-editing="true"] .ProseMirror', title);
      await waitSaved();
      await press("Escape");
      await expectCount("[data-note-element] .ProseMirror", 0);
      await press("Escape");
    };
    await addCard("Alpha card");
    await addCard("Beta card");
    const cards = () => execute(() => [...document.querySelectorAll("[data-note-element]")].map((node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { text: node.textContent, x: x + width / 2, y: y + height / 2 };
    }));
    const placed = await cards();
    const alpha = placed.find((card) => card.text.includes("Alpha card"));
    const beta = placed.find((card) => card.text.includes("Beta card"));
    await press("c");
    await drag({ x: alpha.x, y: alpha.y }, { x: beta.x, y: beta.y }, 20);
    await waitFor(async () => (await liveElements(workspace.id)).some((candidate) => candidate.type === "arrow" && candidate.startBinding && candidate.endBinding), "The Cards are connected");
    await labelSelectedConnection("supports");
    await press("Escape");

    // Clear of the connection, which starts at the middle of the Card.
    await clickAt(alpha.x - 120, alpha.y - 60);
    await press("Alt+3");
    const connected = '[aria-label="Connected Objects"]';
    await containsText(connected, "Beta card");
    await containsText(connected, "supports");
    await containsText(connected, "To");
    await containsText('[aria-label="Incoming Backlinks"]', "No incoming backlinks yet");

    await click(`${connected} button`);
    await containsText(connected, "Alpha card");
    await containsText(connected, "From");
    await click(`${connected} button`);
    await containsText(connected, "Beta card");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("connections remap on duplicate, reconnect with their identity and keep a bend", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Connection Editing ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    const surface = await visualBox(".excalidraw__canvas.interactive");
    const origin = { x: surface.x + 220, y: surface.y + 200 };
    const at = (x, y) => ({ x: origin.x + x, y: origin.y + y });
    await drawShape(origin, 0, 0);
    await drawShape(origin, 300, 0);
    await drawShape(origin, 300, 220);
    await drawConnection(origin, [110, 40], [310, 40]);
    await labelSelectedConnection("kept");
    await press("Escape");
    const arrows = async () => (await liveElements(workspace.id)).filter((candidate) => candidate.type === "arrow");
    await waitFor(async () => (await arrows())[0]?.customData?.notespaceConnectionLabel === "kept", "The labeled connection is stored");
    const [original] = await arrows();
    const shapes = (await liveElements(workspace.id)).filter((candidate) => candidate.type === "rectangle").sort((a, b) => a.x - b.x || a.y - b.y);
    const [, second, third] = shapes;
    const clickConnection = () => clickAt(at(180, 40).x, at(180, 40).y);

    await drag(at(-60, -60), at(480, 130));
    await press("Control+d");
    await waitFor(async () => {
      const copy = (await arrows()).find((candidate) => candidate.id !== original.id);
      const known = new Set(shapes.map((shape) => shape.id));
      return Boolean(copy?.startBinding && copy.endBinding)
        && !known.has(copy.startBinding.elementId) && !known.has(copy.endBinding.elementId)
        && copy.customData?.notespaceConnectionLabel === "kept";
    }, "The duplicated connection joins the duplicated objects");
    await press("Control+z");
    await waitFor(async () => (await arrows()).length === 1, "One undo removes the duplicate");

    const reconnected = (target, message) => waitFor(async () => {
      const [arrow] = await arrows();
      return arrow.id === original.id && arrow.endBinding?.elementId === target.id && arrow.customData?.notespaceConnectionLabel === "kept";
    }, message);
    await press("Escape");
    await clickConnection();
    await drag(at(310, 40), at(340, 260), 20);
    await reconnected(third, "Dragging the end re-attaches the same connection");
    await press("Control+z");
    await reconnected(second, "Undo restores the previous end");

    await press("Escape");
    await clickConnection();
    await drag(at(210, 40), at(210, 130), 20);
    const bend = async (count, message) => waitFor(async () => (await arrows())[0].points.length === count, message);
    await bend(3, "Dragging the middle adds a control point");
    await press("Control+z");
    await bend(2, "One undo removes the control point");
    await press("Control+Shift+z");
    await bend(3, "Redo restores it");
    await waitSaved();
    const bent = (await arrows())[0];
    await press("Escape");
    await clickAt(at(300, 78).x, at(300, 78).y);
    await drag(at(300, 60), at(400, 60), 15);
    await waitFor(async () => {
      const [arrow] = await arrows();
      return arrow.points.at(-1)[0] > bent.points.at(-1)[0] + 80
        && Math.hypot(arrow.points[1][0] - bent.points[1][0], arrow.points[1][1] - bent.points[1][1]) < 1;
    }, "Moving an end keeps the control point where it was put");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});
