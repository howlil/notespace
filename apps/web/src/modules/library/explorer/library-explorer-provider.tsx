import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";

type ExplorerPreference = "auto" | "open" | "closed";

export const SIDEBAR_VISIBILITY_STORAGE_KEY = "notespace-sidebar-visibility-v1";
export const SIDEBAR_WIDTH_STORAGE_KEY = "notespace-sidebar-width-v1";
export const DEFAULT_SIDEBAR_WIDTH = 248;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 360;

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(width)));
}

function readStoredVisibility(): ExplorerPreference {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_VISIBILITY_STORAGE_KEY);
    if (raw === "open" || raw === "closed") return raw;
  } catch {
    // Ignore storage failures.
  }
  return "auto";
}

function writeStoredVisibility(value: ExplorerPreference) {
  try {
    if (value === "open" || value === "closed") {
      window.localStorage.setItem(SIDEBAR_VISIBILITY_STORAGE_KEY, value);
    }
  } catch {
    // Ignore storage failures.
  }
}

function readStoredWidth(): number {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return clampSidebarWidth(parsed);
    }
  } catch {
    // Ignore storage failures.
  }
  return DEFAULT_SIDEBAR_WIDTH;
}

function writeStoredWidth(width: number) {
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clampSidebarWidth(width)));
  } catch {
    // Ignore storage failures.
  }
}

const ExplorerContext = createContext<{
  preference: ExplorerPreference;
  setPreference: (value: ExplorerPreference) => void;
  sidebarWidth: number;
  setSidebarWidth: (width: number, options?: { persist?: boolean }) => void;
  drawerOpen: boolean;
  setDrawerOpen: (value: boolean) => void;
} | null>(null);

export function LibraryExplorerProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ExplorerPreference>("auto");
  const [sidebarWidth, setSidebarWidthState] = useState<number>(DEFAULT_SIDEBAR_WIDTH);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    setPreferenceState(readStoredVisibility());
    setSidebarWidthState(readStoredWidth());
  }, []);

  const setPreference = useCallback((value: ExplorerPreference) => {
    setPreferenceState(value);
    writeStoredVisibility(value);
  }, []);

  const setSidebarWidth = useCallback((width: number, options?: { persist?: boolean }) => {
    const clamped = clampSidebarWidth(width);
    setSidebarWidthState(clamped);
    if (options?.persist !== false) {
      writeStoredWidth(clamped);
    }
  }, []);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    document.querySelector<HTMLButtonElement>('[data-explorer-toggle]')?.focus({ preventScroll: true });
  }, []);

  // A Home activation can keep the same URL. Dismiss presentation without
  // introducing another navigation owner, including the native titlebar link.
  useEffect(() => {
    if (!drawerOpen) return;
    const onHomeClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest('a[aria-label="Notespace home"]')) closeDrawer();
    };
    document.addEventListener("click", onHomeClick);
    return () => document.removeEventListener("click", onHomeClick);
  }, [closeDrawer, drawerOpen]);

  const locationKey = useRouterState({ select: (state) => `${state.location.pathname}|${JSON.stringify(state.location.search)}` });
  const previousLocationKey = useRef(locationKey);

  useEffect(() => {
    if (locationKey === previousLocationKey.current) return;
    previousLocationKey.current = locationKey;
    if (!drawerOpen) return;
    closeDrawer();
  }, [closeDrawer, drawerOpen, locationKey]);

  return (
    <ExplorerContext.Provider value={{
      preference,
      setPreference,
      sidebarWidth,
      setSidebarWidth,
      drawerOpen,
      setDrawerOpen,
    }}>
      {children}
    </ExplorerContext.Provider>
  );
}

export function useLibraryExplorer() {
  const value = useContext(ExplorerContext);
  if (!value) throw new Error("Library Explorer requires LibraryExplorerProvider");
  return value;
}
