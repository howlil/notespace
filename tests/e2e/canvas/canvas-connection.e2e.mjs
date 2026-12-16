/* Connections stay attached when Notespace itself changes a connected Card's geometry. */
import { after, before, test } from "node:test";
import {
  api, assert, cleanupWorkspace, click, clickAt, count, createWorkspace, execute, expectCount, containsText, openWorkspace, placeholder, press, role,
  reload, start, stop, typeText, visible, waitFor, waitSaved,
} from "../support/harness.mjs";

const CARD = "[data-note-element]";
const EDITOR = `${CARD} .ProseMirror`;

before(start);
after(stop);

async function liveElements(workspaceId) {
  const stored = await api(`/api/workspaces/${workspaceId}`);
  return (stored.canvas.data.elements ?? []).filter((candidate) => !candidate.isDeleted);
}

async function connection(workspaceId) {
  return (await liveElements(workspaceId)).find((candidate) => candidate.type === "arrow");
}

/** The bound arrow's end point and the Card it is bound to, from durable state. */
async function boundEnd(workspaceId) {
  const elements = await liveElements(workspaceId);
  const arrow = elements.find((candidate) => candidate.type === "arrow");
  const card = elements.find((candidate) => candidate.id === arrow?.endBinding?.elementId);
  assert.ok(arrow && card, "One arrow stays bound to the spawned Card");
  const [dx, dy] = arrow.points.at(-1);
  return { x: arrow.x + dx, y: arrow.y + dy, card };
}

/** Arrow ends sit on the outline or within the engine's small binding gap. */
function assertTouches({ x, y, card }, message) {
  const gap = 24;
  const inside = x >= card.x - gap && x <= card.x + card.width + gap && y >= card.y - gap && y <= card.y + card.height + gap;
  assert.ok(inside, `${message}: end (${Math.round(x)}, ${Math.round(y)}) vs card y ${Math.round(card.y)}..${Math.round(card.y + card.height)}, x ${Math.round(card.x)}..${Math.round(card.x + card.width)}`);
}

async function cardRect(elementId) {
  return execute((selector) => {
    const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
    return { x, y, width, height };
  }, `[data-note-element="${elementId}"]`);
}

/** Two Cards joined by one bound connection, with the spawned Card at the end. */
async function connectedCards(workspaceId) {
  await openWorkspace(workspaceId);
  await click(role("button", "Note", { exact: true, scope: role("toolbar", "Canvas tools") }));
  await visible(EDITOR);
  await typeText("Source");
  await press("Escape");
  await expectCount(EDITOR, 0);
  await waitSaved();

  await press("Alt+Shift+ArrowRight");
  await waitFor(async () => (await count(CARD)) === 2, "Spawning adds a connected Card");
  await visible(EDITOR);
  await typeText("Target");
  await press("Escape");
  await expectCount(EDITOR, 0);
  await waitSaved();
  return boundEnd(workspaceId);
}

async function setFolded(elementId, folded) {
  const target = `[data-note-element="${elementId}"]`;
  const rect = await cardRect(elementId);
  await clickAt(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await press("Control+Alt+Enter");
  await visible(folded ? `${target}[data-note-compact="true"]` : `${target}:not([data-note-compact="true"])`);
  await waitSaved();
}

test("a bound connection follows a Card that is folded and unfolded", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Connection ${Date.now()}`);
  try {
    const unfolded = await connectedCards(workspace.id);
    assertTouches(unfolded, "Spawned connection starts attached");

    await setFolded(unfolded.card.id, true);
    const folded = await boundEnd(workspace.id);
    assert.equal(Math.round(folded.card.height), 48, "Card is folded");
    assertTouches(folded, "Connection follows the folded Card");

    await setFolded(unfolded.card.id, false);
    assertTouches(await boundEnd(workspace.id), "Connection follows the unfolded Card");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});

test("an elbow connection keeps its label, stays orthogonal through a fold, and survives reload", { timeout: 180_000 }, async () => {
  const workspace = await createWorkspace(`Canvas Elbow ${Date.now()}`);
  try {
    const { card } = await connectedCards(workspace.id);
    // Deselect the spawned Card first: its spawn handle sits over the end of the incoming connection.
    await press("Escape");
    const spawned = await connection(workspace.id);
    const rect = await cardRect(card.id);
    const zoom = rect.width / card.width;
    const [dx, dy] = spawned.points.at(-1);
    await clickAt(rect.x + (spawned.x + dx / 2 - card.x) * zoom, rect.y + (spawned.y + dy / 2 - card.y) * zoom);
    const toolbar = role("toolbar", "Connection actions");
    await visible(toolbar);

    await press("Enter");
    await visible(placeholder("Label..."));
    await typeText("depends on");
    await press("Enter");
    await waitSaved();
    await press("Enter");
    await visible(placeholder("Label..."));
    await typeText(" discarded");
    await press("Escape");
    await waitSaved();

    await click(`[role="toolbar"][aria-label="Connection actions"] button[title="Path style"]`);
    await click(role("button", "Elbow", { exact: true, scope: toolbar }));
    await waitFor(async () => (await connection(workspace.id)).elbowed === true, "Connection becomes elbow");

    await setFolded(card.id, true);
    assertTouches(await boundEnd(workspace.id), "Elbow connection follows the folded Card");
    const arrow = await connection(workspace.id);
    assert.equal(arrow.customData?.notespaceConnectionLabel, "depends on", "Escape keeps the committed label");
    for (let index = 1; index < arrow.points.length; index += 1) {
      const dx = Math.abs(arrow.points[index][0] - arrow.points[index - 1][0]);
      const dy = Math.abs(arrow.points[index][1] - arrow.points[index - 1][1]);
      assert.ok(Math.min(dx, dy) < 0.5, `Segment ${index} is orthogonal: ${JSON.stringify(arrow.points)}`);
    }

    await reload();
    await containsText("body", "depends on");
    assert.deepEqual((await connection(workspace.id)).points, arrow.points, "Route survives reload");
  } finally {
    await cleanupWorkspace(workspace.id);
  }
});
