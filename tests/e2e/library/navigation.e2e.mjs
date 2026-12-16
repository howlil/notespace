/* Production-safe navigation: Home roots/all view, parent/child hierarchy, Canvas breadcrumb, and reload safety. */
import { after, before, test } from "node:test";
import {
  apiResponse, assert, capture, cleanupWorkspace, click, createWorkspace,
  currentUrl, expectCount, fill, goto, injectFault, press, reload,
  role, start, stop, visible, waitFor, waitUrl, within,
} from "../support/harness.mjs";

before(start);
after(stop);

test("Workspace Map renders an interactive Excalidraw canvas with structured root tiles and nested sub-workspaces", async () => {
  const stamp = Date.now();
  const root = await createWorkspace(`Root Nav ${stamp}`);
  const child = await createWorkspace(`Child Nav ${stamp}`, { parentId: root.id });
  try {
    await goto("/map");
    await visible(".excalidraw__canvas.interactive");
    // Map restricts tools to high-level spatial arrangement (no Draw, Image, Note, Code block, Diagram, or Quick access).
    await expectCount('[aria-label="Canvas tools"] [data-canvas-tool="rectangle"]', 1);
    await expectCount('[aria-label="Canvas tools"] [data-canvas-tool="arrow"]', 1);
    await expectCount('[aria-label="Canvas tools"] [data-canvas-tool="freedraw"]', 0);
    await expectCount(role("button", "Code block", { scope: '[aria-label="Canvas tools"]' }), 0);
    await expectCount(role("button", "Diagram", { scope: '[aria-label="Canvas tools"]' }), 0);
    await expectCount(role("button", /Quick access/), 0);
    const rootTile = `[data-map-workspace-tile="${root.id}"]`;
    await visible(rootTile);
    await visible(role("link", `Open ${root.title}`, { scope: rootTile }));
    await expectCount(`[data-map-workspace-tile="${child.id}"]`, 0);
    // Child workspace appears as a nested link chip inside its parent tile.
    await visible(role("link", child.title, { exact: true, scope: rootTile }));
    // No inline "New workspace" card exists on the Map canvas.
    await expectCount(role("button", "New workspace", { scope: "main" }), 0);

    // List mode shows hierarchy and hides nested children when parent is collapsed.
    await click(role("button", "List", { exact: true }));
    const tree = role("tree", "Workspaces hierarchy");
    await visible(tree);
    await visible(role("link", child.title, { exact: true, scope: tree }));
    await click(role("button", `Collapse ${root.title}`, { exact: true, scope: tree }));
    await expectCount(role("link", child.title, { exact: true, scope: tree }), 0);
    await click(role("button", `Expand ${root.title}`, { exact: true, scope: tree }));
    await visible(role("link", child.title, { exact: true, scope: tree }));
    await click(role("button", "Map", { exact: true }));

    // Creating a new root workspace happens from /map's header "Add workspace" button.
    await click(await within("main", 'button[aria-label="Add workspace"]'));
    const createdTitle = `Created root ${stamp}`;
    await fill(role("textbox", "Workspace name"), createdTitle);
    await press("Enter");

    await waitUrl(/\/workspaces\/[^/]+$/);
    const createdId = (await currentUrl()).pathname.split("/").at(-1);
    try {
      const created = await apiResponse(`/api/workspaces/${createdId}`);
      assert.equal(created.ok, true);
      assert.equal((await created.json()).parentId, null);
      await goto("/map");
      await visible(`[data-map-workspace-tile="${createdId}"]`);
    } finally {
      await cleanupWorkspace(createdId);
    }
  } finally {
    await cleanupWorkspace(child.id);
    await cleanupWorkspace(root.id);
  }
});

test("direct navigation, breadcrumb, tab history, and reload on workspace (/workspaces/:id)", async () => {
  const stamp = Date.now();
  const parent = await createWorkspace(`Parent Direct ${stamp}`);
  const childA = await createWorkspace(`Child Alpha ${stamp}`, { parentId: parent.id });
  const childB = await createWorkspace(`Child Beta ${stamp}`, { parentId: parent.id });
  let finishLoad;

  const assertWorkspaceLoaded = async (title) => {
    await visible(".excalidraw__canvas.interactive");
    await visible(role("link", "Notespace home", { exact: true }));
    await visible(`main [aria-label="${title}"]`);
    await expectCount(role("status", "Workspace save status"), 1);
  };

  try {
    await goto(`/workspaces/${childA.id}`);
    await assertWorkspaceLoaded(childA.title);

    const breadcrumb = role("navigation", "Workspace breadcrumb");
    await visible(role("link", "Map", { exact: true, scope: breadcrumb }));
    await visible(role("link", parent.title, { exact: true, scope: breadcrumb }));

    // Navigate to parent via Canvas breadcrumb.
    await click(role("link", parent.title, { exact: true, scope: breadcrumb }));
    await waitUrl(new RegExp(`/workspaces/${parent.id}$`));
    await assertWorkspaceLoaded(parent.title);

    // Back button beside Canvas breadcrumb returns to childA.
    await click(role("button", "Back", { exact: true }));
    await waitUrl(new RegExp(`/workspaces/${childA.id}$`));
    await assertWorkspaceLoaded(childA.title);

    // Navigate to childB via Workspace Map (/map) nested sub-workspace chip with delayed load.
    await click(role("link", "Map", { exact: true, scope: breadcrumb }));
    await waitUrl(/\/map$/);
    await visible(role("link", childB.title, { exact: true }));

    await injectFault({
      method: "GET",
      path: `/api/workspaces/${childB.id}`,
      times: 1,
      respond: () => new Promise((resolve) => { finishLoad = () => resolve(null); }),
    });
    await click(role("link", childB.title, { exact: true }));
    await waitFor(() => Boolean(finishLoad), "Destination data begins loading");
    finishLoad();
    await waitUrl(new RegExp(`/workspaces/${childB.id}$`));
    await assertWorkspaceLoaded(childB.title);
    await capture("workspace-navigation");

    await reload();
    await assertWorkspaceLoaded(childB.title);
  } finally {
    finishLoad?.();
    await cleanupWorkspace(childA.id);
    await cleanupWorkspace(childB.id);
    await cleanupWorkspace(parent.id);
  }
});
