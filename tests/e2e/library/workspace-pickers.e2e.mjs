/* Workspace pickers offer every Workspace, not only the first listing page. */
import { after, before, test } from "node:test";
import {
  api, assert, canvasElements, cleanupWorkspace, click, createWorkspace, fill, goto, hover, openWorkspace, poll,
  role, start, stop, visible, workspaceState,
} from "../support/harness.mjs";

const suffix = Date.now();
const workspaces = [];

before(async () => {
  await start();
  for (let index = 0; index < 101; index += 1) {
    workspaces.push(await createWorkspace(`Picker ${String(index).padStart(3, "0")} ${suffix}`));
  }
});
after(async () => {
  for (const workspace of workspaces) await cleanupWorkspace(workspace.id);
  await stop();
});

// The listing is ordered by recency, so read both ends when each case starts.
async function listingEnds() {
  const first = (await api("/api/workspaces?limit=1")).items[0];
  const beyond = (await api("/api/workspaces?limit=100&offset=100")).items[0];
  return { first, beyond };
}

test("Shortcut picker places a Workspace past the 100-row API page", async () => {
  const { first, beyond } = await listingEnds();

  await openWorkspace(first.id);
  await click(role("button", "+ Shortcut", { exact: true }));
  const dialog = role("dialog", "Place workspace shortcut");
  await fill(role("textbox", "Filter workspaces…", { scope: dialog }), beyond.title);
  await click(role("button", new RegExp(`^${beyond.title}`), { scope: dialog }));

  await poll(
    () => canvasElements(first.id),
    (elements) => JSON.stringify(elements).includes(beyond.id),
    "shortcut to the older Workspace is saved on the Canvas",
  );
});

test("Move dialog reparents under a Workspace past the 100-row API page", async () => {
  const { first, beyond } = await listingEnds();

  await goto("/map");
  await click(role("button", "List", { exact: true }));
  await hover(role("link", first.title, { exact: true }));
  await click(role("button", `More actions for ${first.title}`, { exact: true }));
  await click(role("menuitem", "Move to…", { exact: true }));
  const dialog = role("dialog", `Move “${first.title}”`);
  await visible(dialog);
  await fill(role("textbox", "Filter destination workspaces…", { scope: dialog }), beyond.title);
  await click(role("button", new RegExp(`^${beyond.title}`), { scope: dialog }));

  await poll(
    () => workspaceState(first.id),
    (workspace) => workspace.parentId === beyond.id,
    "Workspace is moved under the older Workspace",
  );
  assert.equal((await workspaceState(beyond.id)).parentId ?? null, null);
});
