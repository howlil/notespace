/* Keyboard-driven Mind Map authoring and node removal, asserted on the durable tree. */
import { after, before, test } from "node:test";
import {
  api, assert, cleanupWorkspace, click, createWorkspace, drag, execute, expectCount, expectFocused, hover, openWorkspace, press, reload, start, stop,
  typeText, visible, waitFor, waitSaved, workspaceState,
} from "../support/harness.mjs";

const EDITOR = 'textarea[aria-label="Mindmap node text"]';
const nodeSelector = (id) => `[data-mindmap-node-id="${id}"]`;

before(start);
after(stop);

/** The editor takes focus a frame after it appears; typing before that would reach the Canvas. */
async function editing() {
  await expectFocused(EDITOR);
}

async function mindmaps(workspaceId) {
  return (await workspaceState(workspaceId)).canvas.data.notespaceMindmaps ?? [];
}

/** The first map's tree as "parent>child" labels in sibling order. */
async function edges(workspaceId) {
  const [map] = await mindmaps(workspaceId);
  if (!map) return [];
  const byId = new Map(map.nodes.map((node) => [node.id, node]));
  return map.nodes
    .filter((node) => node.parentId)
    .sort((a, b) => byId.get(a.parentId).text.localeCompare(byId.get(b.parentId).text) || a.order - b.order)
    .map((node) => `${byId.get(node.parentId).text}>${node.text}`);
}

async function expectEdges(workspaceId, expected, message) {
  let last = [];
  await waitFor(async () => {
    last = await edges(workspaceId);
    return JSON.stringify(last) === JSON.stringify(expected);
  }, message).catch(() => assert.deepEqual(last, expected, message));
  await waitSaved();
}

/** Root > B > (B1, B2), seeded through the public Canvas API. */
async function seededWorkspace(title) {
  const workspace = await createWorkspace(`${title} ${Date.now()}`);
  const stored = await workspaceState(workspace.id);
  const node = (id, parentId, text, order) => ({ id, parentId, text, order });
  const map = {
    id: "map", version: 1, rootId: "root", x: 420, y: 320, layout: "right", edgeStyle: "bezier",
    nodes: [node("root", null, "Root", 0), node("a", "root", "A", 0), node("b", "root", "B", 1), node("b1", "b", "B1", 0), node("b2", "b", "B2", 1)],
  };
  const canvas = { ...stored.canvas, data: { ...stored.canvas.data, notespaceMindmaps: [map] } };
  await api(`/api/workspaces/${workspace.id}/canvas`, { method: "PATCH", body: { canvas, version: stored.canvasVersion } });
  await openWorkspace(workspace.id);
  await visible(nodeSelector("b"));
  return workspace;
}

const SEEDED = ["B>B1", "B>B2", "Root>A", "Root>B"];

test("a Mind Map can be written from the keyboard", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Mindmap Authoring ${Date.now()}`);
  try {
    await openWorkspace(workspace.id);
    await press("m");
    await editing();
    await typeText("Root");
    await press("Escape");
    await expectCount(EDITOR, 0);

    await press("Tab");
    await editing();
    await typeText("A");
    // An input-method confirmation is not a command.
    await execute((selector) => {
      document.querySelector(selector).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    }, EDITOR);
    await expectCount(EDITOR, 1);
    await expectEdges(workspace.id, ["Root>Topic"], "Composition leaves the node in editing");
    await press("Enter");
    await editing();
    await typeText("B");
    await press("Escape");
    await expectCount(EDITOR, 0);
    await expectEdges(workspace.id, ["Root>A", "Root>B"], "Enter writes the next sibling and Escape keeps its text");

    await press("Tab");
    await editing();
    await typeText("B1");
    await press("Tab");
    await editing();
    await typeText("Deep");
    await press("Escape");
    await expectEdges(workspace.id, ["B>B1", "B1>Deep", "Root>A", "Root>B"], "Tab nests while editing too");

    await reload();
    await expectEdges(workspace.id, ["B>B1", "B1>Deep", "Root>A", "Root>B"], "The tree survives reload");

    // Enter on the selected root writes a child directly, as the root has no sibling.
    const [map] = await mindmaps(workspace.id);
    await click(nodeSelector(map.rootId));
    await press("Enter");
    await editing();
    await typeText("C");
    await press("Escape");
    await expectEdges(workspace.id, ["B>B1", "B1>Deep", "Root>A", "Root>B", "Root>C"], "Enter on the root writes a child");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("Shift+Tab inserts an intermediary parent in between, and Shift+Enter inserts a sibling above", { timeout: 180_000 }, async () => {
  const workspace = await seededWorkspace("Mindmap Insert");
  try {
    await click(nodeSelector("b1"));
    await press("Shift+Tab");
    await editing();
    await typeText("Mid");
    await press("Escape");
    await expectEdges(workspace.id, ["B>Mid", "B>B2", "Mid>B1", "Root>A", "Root>B"], "Shift+Tab inserts a parent between B and B1");

    await click(nodeSelector("b2"));
    await press("Shift+Enter");
    await editing();
    await typeText("BeforeB2");
    await press("Escape");
    await expectEdges(workspace.id, ["B>Mid", "B>BeforeB2", "B>B2", "Mid>B1", "Root>A", "Root>B"], "Shift+Enter inserts a sibling above");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("Alt+N opens a per-node hidden note that persists across reload without creating a Note Card", { timeout: 180_000 }, async () => {
  const workspace = await seededWorkspace("Mindmap Hidden Note");
  try {
    await click(nodeSelector("b"));
    await press("Alt+n");
    const noteEditor = 'textarea[aria-label="Mindmap hidden note"]';
    await expectFocused(noteEditor);
    await typeText("Private outline context");
    await press("Escape");
    await expectCount(noteEditor, 0);
    await visible(`${nodeSelector("b")} [data-mindmap-note-indicator="true"]`);
    await waitSaved();

    await reload();
    await visible(`${nodeSelector("b")} [data-mindmap-note-indicator="true"]`);
    const [map] = await mindmaps(workspace.id);
    const nodeB = map.nodes.find((n) => n.id === "b");
    assert.equal(nodeB.note, "Private outline context");
    assert.equal(nodeB.noteId, undefined);
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("Alt+Delete removes only the node and keeps its children; Delete removes the branch", { timeout: 180_000 }, async () => {
  const workspace = await seededWorkspace("Mindmap Delete");
  try {
    await click(nodeSelector("b"));
    await press("Alt+Delete");
    await expectEdges(workspace.id, ["Root>A", "Root>B1", "Root>B2"], "Children take the removed node's place");

    await press("Control+z");
    await expectEdges(workspace.id, SEEDED, "One undo restores the node and its children");

    await click(nodeSelector("b"));
    await press("Delete");
    await expectEdges(workspace.id, ["Root>A"], "Delete removes the whole branch");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

const selectedId = () => execute(() => document.querySelector('[data-mindmap-selected="true"]')?.getAttribute("data-mindmap-node-id") ?? null);
const centerOf = (id) => execute((selector) => {
  const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
  return { x: x + width / 2, y: y + height / 2 };
}, nodeSelector(id));

async function expectSelected(id, message) {
  await waitFor(async () => (await selectedId()) === id, message);
}

test("Alt+Shift+Enter folds a branch and the fold survives reload", { timeout: 180_000 }, async () => {
  const workspace = await seededWorkspace("Mindmap Fold");
  try {
    await click(nodeSelector("b"));
    await press("Alt+Shift+Enter");
    await expectCount(nodeSelector("b1"), 0);
    await expectCount(nodeSelector("b2"), 0);
    await waitSaved();
    await reload();
    await visible(nodeSelector("b"));
    await expectCount(nodeSelector("b1"), 0);
    await expectEdges(workspace.id, SEEDED, "Folding hides nodes without removing them");

    await click(nodeSelector("b"));
    await press("Alt+Shift+Enter");
    await visible(nodeSelector("b1"));
    await visible(nodeSelector("b2"));
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("folding a branch that holds the selection selects the folded branch", { timeout: 180_000 }, async () => {
  const workspace = await seededWorkspace("Mindmap Fold Selection");
  try {
    await click(nodeSelector("b1"));
    await hover(nodeSelector("b"));
    await click(`${nodeSelector("b")} button[aria-label="Collapse branch"]`);
    await expectCount(nodeSelector("b1"), 0);
    await expectSelected("b", "The selection never stays on a hidden node");
    await press("F2");
    await visible(`${nodeSelector("b")} ${EDITOR}`);
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("dragging a node onto another reparents its branch", { timeout: 180_000 }, async () => {
  const workspace = await seededWorkspace("Mindmap Reparent");
  try {
    await drag(await centerOf("b2"), await centerOf("a"));
    await expectEdges(workspace.id, ["A>B2", "B>B1", "Root>A", "Root>B"], "Dropping on a node makes it a child");
    await press("Control+z");
    await expectEdges(workspace.id, SEEDED, "One undo restores the previous parent");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});
