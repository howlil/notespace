const BLOCK_EDITOR_SELECTOR = '.ProseMirror, [data-notespace-block-editor="true"]';
const TEXT_INPUT_SELECTOR = `input, textarea, select, [contenteditable="true"], ${BLOCK_EDITOR_SELECTOR}`;
const CANVAS_SURFACE_SELECTOR = ".notespace-canvas-surface, [data-notespace-canvas-surface]";
const SHELL_NON_CANVAS_SELECTOR =
  "#notespace-home-sidebar, [data-notespace-library-explorer], [data-notespace-right-drawer], [data-notespace-right-rail], header";

export type KeyboardShortcutEventLike = {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
};

function asElementLike(target: EventTarget | null): { closest?: (selector: string) => Element | null } | null {
  if (!target || typeof target !== "object") return null;
  if (typeof Element !== "undefined" && !(target instanceof Element)) return null;
  return target as { closest?: (selector: string) => Element | null };
}

export function isBlockEditorTarget(target: EventTarget | null): boolean {
  const candidate = asElementLike(target);
  return Boolean(candidate?.closest?.(BLOCK_EDITOR_SELECTOR));
}

export function isTextInputTarget(target: EventTarget | null): boolean {
  const candidate = asElementLike(target);
  return Boolean(candidate?.closest?.(TEXT_INPUT_SELECTOR));
}

export function isFocusedInCanvasSurface(target: EventTarget | null): boolean {
  if (isTextInputTarget(target)) return false;

  const doc = typeof document !== "undefined" ? document : null;
  const candidate = asElementLike(target);

  if (candidate) {
    if (candidate.closest?.(SHELL_NON_CANVAS_SELECTOR)) return false;
    if (candidate.closest?.(CANVAS_SURFACE_SELECTOR)) return true;

    const isRootTarget = Boolean(doc && (target === doc.body || target === doc.documentElement));
    if (!isRootTarget) return false;
  }

  if (!doc) return false;

  const active = doc.activeElement;
  if (active && active !== doc.body && active !== doc.documentElement) {
    if (isTextInputTarget(active)) return false;
    if (active.closest?.(SHELL_NON_CANVAS_SELECTOR)) return false;
    return Boolean(active.closest?.(CANVAS_SURFACE_SELECTOR));
  }

  return Boolean(doc.querySelector?.(CANVAS_SURFACE_SELECTOR));
}

/**
 * Identifies global shell modifier shortcuts that should continue working even when focus
 * is inside a ProseMirror block editor, without hijacking text editing or IME composition.
 */
export function isSafeGlobalShellShortcut(event: KeyboardShortcutEventLike): boolean {
  if (event.isComposing) return false;
  const mod = Boolean(event.ctrlKey || event.metaKey);
  const alt = Boolean(event.altKey);
  const shift = Boolean(event.shiftKey);
  const key = event.key;
  const lower = key.toLowerCase();
  const code = event.code ?? "";

  if (mod && !alt) {
    if (lower === "t") return true;
    if (lower === "n" && !shift) return true;
    if (lower === "w" && !shift) return true;
    if (key === "Tab") return true;
    if (!shift && (/^[1-9]$/.test(key) || /^Digit[1-9]$/.test(code))) return true;
    if (!shift && (key === "\\" || code === "Backslash")) return true;
    return false;
  }

  if (mod && alt && !shift) {
    return key === "\\" || code === "Backslash";
  }

  if (alt && !mod && !shift) {
    return /^[1-4]$/.test(key) || /^Digit[1-4]$/.test(code);
  }

  return false;
}

export function hasActiveOverlay(): boolean {
  if (typeof document === "undefined") return false;
  const overlays = document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"]');
  return Array.from(overlays).some((element) => element.getClientRects().length > 0);
}
