/* One shell: Welcome and Canvas share Explorer, inline tree editing, Quick Open, and Settings. */
import { after, before, test } from "node:test";
import {
  api, assert, back, box, click, clickAt, cleanupWorkspace, createWorkspace, createWorkspaceViaUI,
  deleteWorkspace, evaluate, expectAttribute, expectCount, expectFocused, fill, goto, injectFault,
  placeholder, press, purgeTrash, reload, resetViewport, role, setViewport,
  start, stop, visible, waitFor, waitUrl, within,
} from "../support/harness.mjs";

before(start);
after(stop);

test("critical: Welcome and Canvas expose one shell with optional Explorer", async () => {
  await goto("/");
  await visible(role("complementary", "Workspace explorer"));
  const home = role("link", "Notespace home", { exact: true });
  await visible(home);
  await expectCount('#notespace-home-sidebar a[href="/"]', 1);
  await expectCount('#notespace-home-sidebar a[href="/map"]', 1);
  await expectCount('#notespace-home-sidebar a[href="/cards"]', 1);
  await expectCount('#notespace-home-sidebar button[aria-label="New workspace"]', 0);
  await expectCount(role("navigation", "Workspace context"), 0);
  await visible(role("button", "Open Notespace settings"));

  await press("Control+k");
  await expectFocused(placeholder("Search workspaces or cards…"));
  await press("Escape");

  await expectAttribute(role("button", "Hide Explorer", { exact: true }), "aria-expanded", "true");
  await click(role("button", "Hide Explorer", { exact: true }));
  await expectAttribute("#notespace-home-sidebar", "aria-hidden", "true");
  await expectAttribute("#notespace-home-sidebar", "data-notespace-library-explorer", "closed");
  assert.equal(await evaluate("html", () => document.querySelector("#notespace-home-sidebar").inert), true);
  await expectCount('#notespace-home-sidebar aside[aria-label="Workspace explorer"]', 1);
  await visible("[data-explorer-edge-trigger]");
  await evaluate("[data-explorer-edge-trigger]", (element) => {
    element.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  });
  await expectAttribute("#notespace-home-sidebar", "data-notespace-library-explorer", "peeking");
  await waitFor(async () => (await box("#notespace-home-sidebar")).width >= 220, "Peeked Explorer finishes expanding");
  await click(role("button", "Show Explorer", { exact: true, scope: "#notespace-home-sidebar" }));
  await visible(role("complementary", "Workspace explorer"));
  await expectAttribute("#notespace-home-sidebar", "data-notespace-library-explorer", "open");
  await press("Control+\\");
  await expectAttribute("#notespace-home-sidebar", "data-notespace-library-explorer", "closed");
  await press("Control+\\");
  await visible(role("button", "Hide Explorer", { exact: true }));
  await click(role("button", "Hide Explorer", { exact: true }));
  await reload();
  await expectAttribute("#notespace-home-sidebar", "data-notespace-library-explorer", "closed");
  await press("Control+\\");
  await visible(role("button", "Hide Explorer", { exact: true }));

  const id = await createWorkspaceViaUI(`One shell ${Date.now()}`);
  try {
    await visible(".excalidraw__canvas.interactive");
    await visible(role("complementary", "Workspace explorer"));
    await click(home);
    await waitUrl(/\/$/);
  } finally {
    await deleteWorkspace(id).catch(() => undefined);
    await purgeTrash(id);
  }
});

test("critical: compact viewport keeps Explorer and Quick Open in one shell", async () => {
  const workspace = await createWorkspace(`Drawer navigation ${Date.now()}`);
  await setViewport(390, 780);
  try {
    await goto("/");
    await click(role("button", "Show Explorer", { exact: true }));
    await visible(role("complementary", "Workspace explorer"));
    await expectCount(role("dialog", "Workspace explorer"), 0);
    const before = await box("main");
    await click(role("button", /Search Notespace/));
    await visible(role("dialog", "Quick Open"));
    await press("Escape");
    await expectAttribute(role("button", "Hide Explorer", { exact: true }), "aria-expanded", "true");
    await press("Escape");
    await visible(role("button", "Show Explorer", { exact: true }));
    await expectAttribute("#notespace-home-sidebar", "aria-hidden", "true");
    await waitFor(async () => (await box("main")).width === before.width, "Mobile drawer never shrinks content");
    await click(role("button", "Show Explorer", { exact: true }));
    const backdrop = await box(role("button", "Close Explorer", { exact: true }));
    await clickAt(backdrop.x + backdrop.width - 10, backdrop.y + 100);
    await visible(role("button", "Show Explorer", { exact: true }));
    await expectAttribute("#notespace-home-sidebar", "aria-hidden", "true");
    await click(role("button", "Show Explorer", { exact: true }));
    await click(role("link", "Notespace home", { exact: true }));
    await visible(role("button", "Show Explorer", { exact: true }));
    await resetViewport();
    await visible(role("button", "Hide Explorer", { exact: true }));
    await click(role("button", "Hide Explorer", { exact: true }));
    await setViewport(390, 780);
    await click(role("button", "Show Explorer", { exact: true }));
    await press("Escape");
    await resetViewport();
    await expectAttribute("#notespace-home-sidebar", "data-notespace-library-explorer", "closed");
    await press("Control+\\");
    await visible(role("button", "Hide Explorer", { exact: true }));
    await setViewport(390, 780);
    await click(role("button", "Show Explorer", { exact: true }));
    await click(role("link", "Map", { exact: true, scope: "#notespace-home-sidebar" }));
    await waitUrl(/\/map$/);
    await click(role("link", `Open ${workspace.title}`, { exact: true }));
    await waitUrl(new RegExp(`/workspaces/${workspace.id}$`));
    await visible(role("button", "Show Explorer", { exact: true }));
    await expectAttribute("#notespace-home-sidebar", "aria-hidden", "true");
    await resetViewport();
    await visible(role("button", "Hide Explorer", { exact: true }));
  } finally {
    await cleanupWorkspace(workspace.id);
    await resetViewport();
  }
});

test("critical: Heptabase sidebar links to Workspace Map and Cards while Canvas breadcrumb tracks ancestors", async () => {
  const stamp = Date.now();
  const root = await createWorkspace(`CS ${stamp}`);
  const child = await createWorkspace(`Networking ${stamp}`, { parentId: root.id });
  const unrelated = await createWorkspace(`Biology ${stamp}`);
  try {
    await goto(`/workspaces/${child.id}`);
    await expectCount(role("navigation", "Workspace context"), 0);
    const breadcrumb = role("navigation", "Workspace breadcrumb");
    await visible(role("link", "Map", { exact: true, scope: breadcrumb }));
    await visible(role("link", root.title, { exact: true, scope: breadcrumb }));

    await click(role("link", "Map", { exact: true, scope: "#notespace-home-sidebar" }));
    await waitUrl(/\/map$/);
    await click(role("link", `Open ${unrelated.title}`, { exact: true }));
    await waitUrl(new RegExp(`/workspaces/${unrelated.id}$`));
    await back();
    await waitUrl(/\/map$/);

    await goto("/?category=legacy");
    await waitUrl(/\/$/);
  } finally {
    await cleanupWorkspace(child.id);
    await cleanupWorkspace(root.id);
    await cleanupWorkspace(unrelated.id);
  }
});

test("critical: Settings opens in the shared shell", async () => {
  await goto("/");
  await click(role("button", "Open Notespace settings"));
  const settings = role("dialog", "Settings", { exact: true });
  await visible(settings);
  await click(role("button", "Data & backup", { scope: settings }));
  const exportButton = role("button", "Export ZIP", { scope: settings });
  await visible(exportButton);
  await visible(role("button", "Restore library backup", { scope: settings }));
});

test("titlebar activation failure keeps one visible Home and Explorer toggle", async () => {
  const { browser } = await start();
  const script = await browser.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => 0,
      unregisterCallback: () => {},
      invoke: () => Promise.reject(new Error("Injected titlebar activation failure")),
    };
  });
  try {
    await reload();
    await visible(".desktop-shell--native");
    await expectCount(role("link", "Notespace home", { exact: true }), 1);
    await expectCount("[data-explorer-toggle]", 1);
    await click(role("button", "Hide Explorer", { exact: true }));
    await expectAttribute("#notespace-home-sidebar", "data-notespace-library-explorer", "closed");
    await press("Control+\\");
    await visible(role("complementary", "Workspace explorer"));
  } finally {
    await script.remove();
    await reload();
    await visible(role("button", "Create Workspace", { exact: true }));
  }
});

test("critical: Heptabase left sidebar parity (global Back/Forward, pinned protection, folders, groups, resize)", async () => {
  const stamp = Date.now();
  const wsA = await createWorkspace(`Alpha ${stamp}`);
  const wsB = await createWorkspace(`Beta ${stamp}`);
  try {
    await goto(`/workspaces/${wsA.id}`);
    await visible(".excalidraw__canvas.interactive");
    const sidebar = "#notespace-home-sidebar";

    // Main view top bar owns Back/Forward and sidebar resize handle works + persists.
    await visible(role("button", "Back", { exact: true, scope: "main" }));
    await visible(role("button", "Forward", { exact: true, scope: "main" }));
    const resizeHandle = role("separator", "Resize sidebar", { scope: sidebar });
    await visible(resizeHandle);
    await click(resizeHandle);
    await press("ArrowRight");
    await press("ArrowRight");
    await waitFor(async () => Math.round((await box(sidebar)).width) >= 268, "Resized sidebar reaches >= 268px");

    // Navigate to Map then wsB -> global Back returns to Map, Back again returns to wsA.
    await click(role("link", "Map", { exact: true, scope: sidebar }));
    await waitUrl(/\/map$/);
    await click(role("link", `Open ${wsB.title}`, { exact: true }));
    await waitUrl(new RegExp(`/workspaces/${wsB.id}$`));

    await click(role("button", "Back", { exact: true, scope: "main" }));
    await waitUrl(/\/map$/);
    await click(role("button", "Back", { exact: true, scope: "main" }));
    await waitUrl(new RegExp(`/workspaces/${wsA.id}$`));

    // Pin wsA via strict normal tab context menu (Pin / Close) and verify pinned tab protection.
    const tabAButton = role("button", wsA.title, { exact: true, scope: sidebar });
    await visible(tabAButton);
    await evaluate(sidebar, (el, title) => {
      const btn = Array.from(el.querySelectorAll("button")).find((node) => node.textContent?.trim() === title);
      btn?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    }, wsA.title);
    await click(role("menuitem", "Pin", { exact: true }));

    // Pinned tab has no Close button and survives Ctrl+W and Clear unpinned tabs.
    await expectCount(`${sidebar} button[aria-label="Close ${wsA.title}"]`, 0);
    await press("Control+w");
    await waitUrl(new RegExp(`/workspaces/${wsA.id}$`));
    await visible(tabAButton);

    // Tab Group options: Clear unpinned tabs removes wsB while preserving pinned wsA.
    await click(role("button", "Tab group options", { exact: true, scope: sidebar }));
    await click(role("button", "Clear unpinned tabs", { exact: true }));
    await expectCount(role("dialog", "Tab group actions"), 0);
    await expectCount(`${sidebar} [data-tab-pinned="false"]`, 0);
    await visible(tabAButton);

    // Ctrl+O opens Global Search / Quick Open.
    await press("Control+o");
    await visible(role("dialog", "Quick Open"));
    await press("Escape");

    // Reload preserves sidebar width and pinned tab.
    await reload();
    await visible(tabAButton);
    assert.equal(Math.round((await box(sidebar)).width) >= 268, true);
  } finally {
    await evaluate("html", () => {
      window.localStorage.removeItem("notespace-sidebar-width-v1");
      window.localStorage.removeItem("notespace-sidebar-visibility-v1");
      window.localStorage.removeItem("notespace-browser-nav-v1");
    }).catch(() => undefined);
    await cleanupWorkspace(wsA.id);
    await cleanupWorkspace(wsB.id);
  }
});

test("critical: failed library load remains recoverable, not first-run", async () => {
  let failures = 0;
  await injectFault({
    method: "GET",
    path: /\/api\/workspaces\?/,
    respond: async (request) => {
      const params = new URL(request.path, "http://localhost").searchParams;
      const isInitialLoad = params.get("snapshot") === "start" && params.get("limit") === "50";
      if (isInitialLoad && failures === 0) {
        failures += 1;
        return { status: 503, body: '{"error":"offline"}' };
      }
      return null;
    },
  });

  await goto("/map");
  const alert = role("alert", null, { hasText: /Workspaces could not be loaded/ });
  await visible(alert);
  await expectCount(role("heading", "No workspaces yet", { exact: true }), 0);
  await expectCount(role("button", "Create Workspace"), 0);
  await click(role("button", "Retry", { scope: alert }));
  await expectCount(alert, 0);
});

test("Heptabase-clean creation points: Map creates workspaces, Cards creates cards, sidebar and Quick Open stay search/nav-only", async () => {
  const stamp = Date.now();
  const createdWorkspaceTitle = `Map WS ${stamp}`;
  const createdWorkspaceIds = [];
  const createdNoteIds = [];

  try {
    await goto("/map");
    await visible(role("complementary", "Workspace explorer"));

    // Sidebar stays navigation-only without inline "+" create buttons.
    await expectCount('#notespace-home-sidebar button[aria-label="Add workspace"]', 0);
    await expectCount('#notespace-home-sidebar button[aria-label="Add card"]', 0);

    // Map header "Add workspace" creates & opens /workspaces/:id.
    await click(await within("main", 'button[aria-label="Add workspace"]'));
    await fill(role("textbox", "Workspace name"), createdWorkspaceTitle);
    await press("Enter");
    await waitUrl(/\/workspaces\/[^/]+$/);
    const wsId = await evaluate("html", () => window.location.pathname.split("/").pop());
    createdWorkspaceIds.push(wsId);
    assert.equal((await api(`/api/workspaces/${wsId}`)).title, createdWorkspaceTitle);
    await visible(".excalidraw__canvas.interactive");

    // Cards page "Card" create button creates a card in the Card Popup, which can be opened as a tab (/cards/:noteId).
    await click(role("link", "Cards", { exact: true, scope: "#notespace-home-sidebar" }));
    await waitUrl(/\/cards$/);
    await click(role("button", "Card", { exact: true, scope: "main" }));
    await visible("[data-card-popup]");
    await click(role("button", "Open as tab", { exact: true, scope: "[data-card-popup]" }));
    await waitUrl(/\/cards\/[^/]+$/);
    const noteId = await evaluate("html", () => window.location.pathname.split("/").pop());
    createdNoteIds.push(noteId);
    assert.equal((await api(`/api/notes/${noteId}`)).id, noteId);

    // Quick Open (Ctrl+O works even while focused in a card editor) stays search-only without create buttons and finds/opens the created workspace.
    await press("Control+o");
    const quickOpen = role("dialog", "Quick Open");
    await visible(quickOpen);
    await expectCount(role("button", /Create workspace/, { scope: quickOpen }), 0);
    await expectCount(role("button", /Create card/, { scope: quickOpen }), 0);
    await fill(placeholder("Search workspaces or cards…", { scope: quickOpen }), createdWorkspaceTitle);
    await click(role("button", new RegExp(createdWorkspaceTitle), { scope: quickOpen }));
    await waitUrl(new RegExp(`/workspaces/${wsId}$`));
  } finally {
    for (const id of createdWorkspaceIds) {
      await cleanupWorkspace(id).catch(() => undefined);
    }
    for (const id of createdNoteIds) {
      await api(`/api/notes/${id}/trash`, { method: "POST" }).catch(() => undefined);
      await api(`/api/trash/notes/${id}`, { method: "DELETE" }).catch(() => undefined);
    }
  }
});
