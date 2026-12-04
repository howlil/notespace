/* The Map lists Workspaces on one surface and picks up a remote rename on reload. */
import { after, before, test } from "node:test";
import {
  api, apiResponse, assert, cleanupWorkspace, click, createWorkspace, expectCount, fill, goto, hover, press, reload, role,
  start, stop, visible, waitUrl,
} from "../support/harness.mjs";

before(start);
after(stop);

test("Map reaches Workspaces beyond one listing page and shows a remote rename after reload", async () => {
  const suffix = Date.now();
  const workspaces = [];
  try {
    for (let index = 0; index < 51; index += 1) {
      workspaces.push(await createWorkspace(`Page ${String(index).padStart(3, "0")} ${suffix}`));
    }

    await goto("/map");
    await visible(role("link", `Open ${workspaces[50].title}`));
    await visible(role("link", `Open ${workspaces[0].title}`));

    const renamed = await apiResponse(`/api/workspaces/${workspaces[0].id}/title`, {
      method: "PATCH",
      body: { title: `Page Renamed ${suffix}`, expectedTitle: workspaces[0].title },
    });
    assert.equal(renamed.status, 200);

    await reload();
    await visible(role("link", `Open Page Renamed ${suffix}`));
    await expectCount(role("alert", /could not be loaded/), 0);
  } finally {
    for (const workspace of workspaces) await cleanupWorkspace(workspace.id);
  }
});

test("Map tree lists and opens Workspaces past the 100-row API page, also after a library refresh", async () => {
  const suffix = Date.now();
  const total = 101;
  const rows = "[role=tree] [role=treeitem]";
  const workspaces = [];
  try {
    for (let index = 0; index < total; index += 1) {
      workspaces.push(await createWorkspace(`Tree ${String(index).padStart(3, "0")} ${suffix}`));
    }
    const beyond = (await api("/api/workspaces?limit=100&offset=100")).items[0];
    const first = (await api("/api/workspaces?limit=1")).items[0];

    await goto("/map");
    await click(role("button", "List", { exact: true }));
    await visible(role("link", beyond.title, { exact: true }));
    await expectCount(rows, total);

    // Renaming moves a row to the front, so another one now sits past the first page.
    const renamed = `Tree Renamed ${suffix}`;
    await hover(role("link", first.title, { exact: true }));
    await click(role("button", `More actions for ${first.title}`, { exact: true }));
    await click(role("menuitem", "Rename", { exact: true }));
    await fill(role("textbox", `Rename ${first.title}`, { exact: true }), renamed);
    await press("Enter");
    await visible(role("link", renamed, { exact: true }));
    await expectCount(rows, total);

    await click(role("link", beyond.title, { exact: true }));
    await waitUrl(new RegExp(`/workspaces/${beyond.id}`));
  } finally {
    for (const workspace of workspaces) await cleanupWorkspace(workspace.id);
  }
});
