/* The Map lists Workspaces on one surface and picks up a remote rename on reload. */
import { after, before, test } from "node:test";
import {
  apiResponse, assert, cleanupWorkspace, createWorkspace, expectCount, goto, reload, role, start, stop, visible,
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
