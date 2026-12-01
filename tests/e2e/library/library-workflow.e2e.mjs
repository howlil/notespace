/* Library flow: create root and sub-workspace via /map, rename inline, and W2 cascade-trash/restore parent. */
import { after, before, test } from "node:test";
import {
  api, assert, cleanupWorkspace, click, createWorkspace, currentUrl, expectCount, fill,
  goto, hover, injectFault, press, reload, requestLog, role, start, stop, text, visible, waitFor, waitUrl, within,
} from "../support/harness.mjs";

before(start);
after(stop);

test("critical: Library creates root and child Workspaces, renames inline, and cascade-trashes parent", async () => {
  const suffix = Date.now();
  const rootTitle = `E2E Root ${suffix}`;
  const renamedRootTitle = `${rootTitle} renamed`;
  const childTitle = `E2E Child ${suffix}`;
  let rootId = "";
  let childId = "";
  let existingSiblingId = "";
  let finishCreate;

  try {
    await goto("/map");
    await click(await within("main", 'button[aria-label="Add workspace"]'));
    await fill(role("textbox", "Workspace name"), rootTitle);
    await press("Enter");
    await waitUrl(/\/workspaces\/[^/]+$/);
    rootId = (await currentUrl()).pathname.split("/").at(-1) ?? "";
    assert.notEqual(rootId, "", "Root workspace must be created via Workspace Map");

    const existingSibling = await createWorkspace(`Existing Child ${suffix}`, { parentId: rootId });
    existingSiblingId = existingSibling.id;

    await goto("/map");
    await visible(role("link", existingSibling.title, { exact: true }));

    // Switch to List/Tree view to create a child workspace (with 503 retry idempotency), rename inline, and cascade-trash.
    await click(role("button", "List", { exact: true }));
    await visible(role("tree", "Workspaces hierarchy"));
    await hover(role("link", rootTitle, { exact: true }));
    await click(role("button", `New sub-workspace in ${rootTitle}`, { exact: true }));
    await fill(role("textbox", "Sub-workspace name"), childTitle);

    const createBaseline = (await requestLog()).filter((entry) => entry.method === "POST" && entry.path === "/api/workspaces").length;
    await injectFault({
      method: "POST",
      path: "/api/workspaces",
      times: 1,
      respond: () => new Promise((resolve) => {
        finishCreate = () => resolve({ status: 503, body: JSON.stringify({ error: "Creation temporarily unavailable" }) });
      }),
    });
    await press("Enter");
    await waitFor(() => Boolean(finishCreate), "Create reaches the server");
    await press("Enter");
    assert.equal(await (await visible(role("button", "Creating…", { exact: true }))).isEnabled(), false);
    const creates = (await requestLog()).filter((entry) => entry.method === "POST" && entry.path === "/api/workspaces").slice(createBaseline);
    assert.equal(creates.length, 1, "Pending Enter cannot send a duplicate create");
    finishCreate();
    await visible(text("Creation temporarily unavailable"));
    assert.equal(await (await visible(role("textbox", "Sub-workspace name"))).getValue(), childTitle);

    await click(role("button", "Create", { exact: true }));
    await waitUrl(/\/workspaces\/[^/]+$/);
    await waitFor(async () => ((await currentUrl()).pathname.split("/").at(-1) ?? "") !== rootId, "Navigates to created child workspace");
    childId = (await currentUrl()).pathname.split("/").at(-1) ?? "";
    const retriedCreates = (await requestLog()).filter((entry) => entry.method === "POST" && entry.path === "/api/workspaces").slice(createBaseline);
    assert.equal(JSON.parse(retriedCreates[0].body).id, JSON.parse(retriedCreates[1].body).id, "Retry reuses the same Workspace identity");

    // Rename root inline in List view and reload to confirm persistence.
    await goto("/map");
    await click(role("button", "List", { exact: true }));
    await hover(role("link", rootTitle, { exact: true }));
    await click(role("button", `More actions for ${rootTitle}`, { exact: true }));
    await click(role("menuitem", "Rename", { exact: true }));
    await fill(role("textbox", `Rename ${rootTitle}`, { exact: true }), renamedRootTitle);
    await press("Enter");
    await visible(role("link", renamedRootTitle, { exact: true }));
    await reload();
    await click(role("button", "List", { exact: true }));
    await visible(role("link", renamedRootTitle, { exact: true }));

    // W2: Deleting a non-empty parent cascade-trashes the entire subtree atomically.
    await hover(role("link", renamedRootTitle, { exact: true }));
    await click(role("button", `More actions for ${renamedRootTitle}`, { exact: true }));
    await click(role("menuitem", "Delete", { exact: true }));
    await visible(role("heading", "Move to Trash?"));
    await click(role("button", /Move to Trash \(includes 2 sub-boards\)/));
    await expectCount(role("heading", "Move to Trash?"), 0);
    await expectCount(role("link", renamedRootTitle, { exact: true }), 0);

    const trashItems = await api("/api/trash");
    const trashedIds = new Set(trashItems.map((item) => item.id));
    assert.equal(trashedIds.has(rootId), true, "Root workspace must be in Trash");
    assert.equal(trashedIds.has(childId), true, "Child workspace must be cascade-trashed");
    assert.equal(trashedIds.has(existingSiblingId), true, "Sibling child workspace must be cascade-trashed");

    // Restoring the trashed parent restores the subtree together.
    await api(`/api/trash/${rootId}`, { method: "POST" });
    assert.equal((await api(`/api/workspaces/${childId}`)).parentId, rootId);
    assert.equal((await api(`/api/workspaces/${existingSiblingId}`)).parentId, rootId);
  } finally {
    finishCreate?.();
    if (childId) await cleanupWorkspace(childId);
    if (existingSiblingId) await cleanupWorkspace(existingSiblingId);
    if (rootId) await cleanupWorkspace(rootId);
  }
});
