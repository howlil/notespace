import assert from "node:assert/strict";
import test from "node:test";
import {
  appShellStore,
  openAppSettings,
  openQuickOpen,
  resetAppShellStore,
  setAppSettingsOpen,
  setAppSettingsTab,
  setCanvasFullMode,
  setQuickOpen,
  toggleCanvasFullMode,
} from "./app-shell-store.ts";

test("appShellStore coordinates settings, quick open, and canvas full mode without redundant emissions", () => {
  resetAppShellStore();
  let emissions = 0;
  const unsubscribe = appShellStore.subscribe(() => {
    emissions += 1;
  });

  try {
    assert.deepEqual(appShellStore.getSnapshot(), {
      settingsOpen: false,
      settingsTab: "general",
      quickOpen: false,
      quickOpenMode: "navigate",
      canvasFullMode: false,
    });

    openAppSettings("data");
    assert.equal(appShellStore.getSnapshot().settingsOpen, true);
    assert.equal(appShellStore.getSnapshot().settingsTab, "data");
    assert.equal(emissions, 1);

    // No-op transitions do not notify
    setAppSettingsTab("data");
    setAppSettingsOpen(true);
    assert.equal(emissions, 1);

    setAppSettingsTab("general");
    setAppSettingsOpen(false);
    assert.equal(appShellStore.getSnapshot().settingsOpen, false);
    assert.equal(appShellStore.getSnapshot().settingsTab, "general");
    assert.equal(emissions, 3);

    openQuickOpen();
    openQuickOpen();
    assert.equal(appShellStore.getSnapshot().quickOpen, true);
    assert.equal(appShellStore.getSnapshot().quickOpenMode, "navigate");
    assert.equal(emissions, 4);

    openQuickOpen("new-tab");
    openQuickOpen("new-tab");
    assert.equal(appShellStore.getSnapshot().quickOpen, true);
    assert.equal(appShellStore.getSnapshot().quickOpenMode, "new-tab");
    assert.equal(emissions, 5);

    setQuickOpen(false);
    assert.equal(appShellStore.getSnapshot().quickOpen, false);
    assert.equal(appShellStore.getSnapshot().quickOpenMode, "navigate");
    assert.equal(emissions, 6);

    toggleCanvasFullMode();
    assert.equal(appShellStore.getSnapshot().canvasFullMode, true);
    setCanvasFullMode(true);
    assert.equal(emissions, 7);

    toggleCanvasFullMode();
    assert.equal(appShellStore.getSnapshot().canvasFullMode, false);
    assert.equal(emissions, 8);
  } finally {
    unsubscribe();
    resetAppShellStore();
  }
});
