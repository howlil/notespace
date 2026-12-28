import { createStore } from "../../../shared/lib/store.ts";

export type SettingsTab = "general" | "data";
export type QuickOpenMode = "navigate" | "new-tab";

export interface AppShellState {
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  quickOpen: boolean;
  quickOpenMode: QuickOpenMode;
  canvasFullMode: boolean;
}

const initialAppShellState: AppShellState = {
  settingsOpen: false,
  settingsTab: "general",
  quickOpen: false,
  quickOpenMode: "navigate",
  canvasFullMode: false,
};

export const appShellStore = createStore<AppShellState>(initialAppShellState);

export function openAppSettings(tab: SettingsTab = "general") {
  appShellStore.setState((current) => ({
    ...current,
    settingsOpen: true,
    settingsTab: tab,
  }));
}

export function setAppSettingsOpen(open: boolean) {
  appShellStore.setState((current) => (
    current.settingsOpen === open ? current : { ...current, settingsOpen: open }
  ));
}

export function setAppSettingsTab(tab: SettingsTab) {
  appShellStore.setState((current) => (
    current.settingsTab === tab ? current : { ...current, settingsTab: tab }
  ));
}

export function openQuickOpen(mode?: QuickOpenMode): void;
export function openQuickOpen(mode?: unknown): void;
export function openQuickOpen(mode?: QuickOpenMode | unknown) {
  const nextMode: QuickOpenMode = mode === "new-tab" ? "new-tab" : "navigate";
  appShellStore.setState((current) => (
    current.quickOpen && current.quickOpenMode === nextMode
      ? current
      : { ...current, quickOpen: true, quickOpenMode: nextMode }
  ));
}

export function setQuickOpen(open: boolean) {
  appShellStore.setState((current) => {
    if (open) {
      return current.quickOpen ? current : { ...current, quickOpen: true };
    }
    return !current.quickOpen && current.quickOpenMode === "navigate"
      ? current
      : { ...current, quickOpen: false, quickOpenMode: "navigate" };
  });
}

export function setCanvasFullMode(next: boolean) {
  appShellStore.setState((current) => (
    current.canvasFullMode === next ? current : { ...current, canvasFullMode: next }
  ));
}

export function toggleCanvasFullMode() {
  appShellStore.setState((current) => ({
    ...current,
    canvasFullMode: !current.canvasFullMode,
  }));
}

export function resetAppShellStore() {
  appShellStore.setState(initialAppShellState);
}
