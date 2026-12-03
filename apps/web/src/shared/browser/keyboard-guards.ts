const BLOCK_EDITOR_SELECTOR = '.ProseMirror, [data-notespace-block-editor="true"]';
const TEXT_INPUT_SELECTOR = `input, textarea, select, [contenteditable="true"], ${BLOCK_EDITOR_SELECTOR}`;

export function isBlockEditorTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  if (typeof Element !== "undefined" && !(target instanceof Element)) return false;
  const candidate = target as { closest?: (selector: string) => Element | null };
  return Boolean(candidate.closest?.(BLOCK_EDITOR_SELECTOR));
}

export function isTextInputTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  if (typeof Element !== "undefined" && !(target instanceof Element)) return false;
  const candidate = target as { closest?: (selector: string) => Element | null };
  return Boolean(candidate.closest?.(TEXT_INPUT_SELECTOR));
}

export function hasActiveOverlay(): boolean {
  if (typeof document === "undefined") return false;
  const overlays = document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"]');
  return Array.from(overlays).some((element) => element.getClientRects().length > 0);
}
