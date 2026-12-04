/* Card and Journal routes offer every Workspace, not only the first listing page. */
import { after, before, test } from "node:test";
import {
  api, canvasElements, cleanupWorkspace, click, createWorkspace, goto, hover, poll, role, start, stop, text, visible,
} from "../support/harness.mjs";

const suffix = Date.now();
const journalDate = "2020-01-15";
const noteTitle = `Placeable Card ${suffix}`;
const workspaces = [];
let note;

before(async () => {
  await start();
  for (let index = 0; index < 101; index += 1) {
    workspaces.push(await createWorkspace(`Placement ${String(index).padStart(3, "0")} ${suffix}`));
  }
  note = await api("/api/notes", {
    method: "POST",
    body: {
      document: {
        type: "doc",
        version: 2,
        content: [{ type: "heading", attrs: { blockId: `h-${suffix}`, level: 1 }, content: [{ type: "text", text: noteTitle }] }],
      },
    },
  });
});
after(async () => {
  for (const workspace of workspaces) await cleanupWorkspace(workspace.id);
  await stop();
});

// Past both the 50-row and the 100-row page. Placing a card reorders the
// recency listing, so each case reads it again when it starts.
async function oldestWorkspace() {
  return (await api("/api/workspaces?limit=100&offset=100")).items[0];
}

async function placeOn(workspace, noteId) {
  const dialog = role("dialog", "Place card in workspace");
  await click(role("button", new RegExp(`^${workspace.title}`), { scope: dialog }));
  await poll(
    () => canvasElements(workspace.id),
    (elements) => JSON.stringify(elements).includes(noteId),
    `card is placed on the older Workspace ${workspace.title}`,
  );
}

async function placeFromDetails() {
  const connections = role("region", "Card connections", { exact: true });
  await click(role("button", /Details/, { scope: connections }));
  await click(role("button", "Place in workspace", { scope: connections }));
}

test("Cards library filters by and places onto a Workspace past the 100-row API page", async () => {
  const beyond = await oldestWorkspace();

  await goto("/cards");
  await click(role("button", "Filter cards by workspace", { exact: true }));
  const filter = role("menu", "Filter cards by workspace", { exact: true });
  await click(role("menuitemradio", beyond.title, { scope: filter, exact: true }));
  await visible(text("No cards match your filters"));
  await click(role("button", "Reset", { exact: true }));

  await hover(role("button", `Open ${noteTitle}`, { exact: true }));
  await click(role("button", `Card actions for ${noteTitle}`, { exact: true }));
  await click(role("menuitem", "Place in workspace…", { exact: true }));
  await placeOn(beyond, note.id);
});

test("Card page places onto a Workspace past the 100-row API page", async () => {
  const beyond = await oldestWorkspace();

  await goto(`/cards/${note.id}`);
  await placeFromDetails();
  await placeOn(beyond, note.id);
});

test("Journal places onto a Workspace past the 100-row API page", async () => {
  const beyond = await oldestWorkspace();
  const entry = await api(`/api/journal/${journalDate}`, { method: "POST" });

  await goto(`/journal?date=${journalDate}`);
  await placeFromDetails();
  await placeOn(beyond, entry.id);
});
