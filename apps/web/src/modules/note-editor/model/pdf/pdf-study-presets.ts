import type { NoteHighlightTone } from "../../../../entities/note";

/**
 * Pure, browser-free study presets for the PDF reader: color-coding meanings,
 * reading paper tones, and jump-back navigation history stack helpers.
 */

export const PDF_STUDY_COLOR_MEANINGS: Readonly<Record<NoteHighlightTone, string>> = {
  yellow: "Core idea",
  red: "Important",
  orange: "Question",
  green: "Example",
  blue: "Concept",
  purple: "Formula / Code",
  pink: "Quote",
};

export type PdfPaperTone = "default" | "warm" | "soft";

export const PDF_PAPER_TONES: readonly {
  value: PdfPaperTone;
  label: string;
  description: string;
}[] = [
  { value: "default", label: "Default", description: "Original white paper" },
  { value: "warm", label: "Warm", description: "Soft sepia reading tint" },
  { value: "soft", label: "Dim", description: "Low-glare soft paper" },
];

export function nextPdfPaperTone(current: PdfPaperTone): PdfPaperTone {
  if (current === "default") return "warm";
  if (current === "warm") return "soft";
  return "default";
}

export function isPdfPaperTone(value: unknown): value is PdfPaperTone {
  return value === "default" || value === "warm" || value === "soft";
}

/**
 * Records a non-adjacent page jump onto the jump-back history stack so readers
 * can return after following TOC entries, internal links, or search matches.
 */
export function pushPdfJumpHistory(
  stack: readonly number[],
  fromPage: number,
  toPage: number,
  maxEntries = 20,
): number[] {
  if (!Number.isFinite(fromPage) || !Number.isFinite(toPage) || fromPage < 1 || toPage < 1) {
    return [...stack];
  }
  const from = Math.floor(fromPage);
  const to = Math.floor(toPage);
  if (Math.abs(to - from) < 2) {
    return [...stack];
  }
  if (stack.length > 0 && stack[stack.length - 1] === from) {
    return [...stack];
  }
  const limit = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : 20;
  if (limit === 0) {
    return [];
  }
  const next = [...stack, from];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

/** Pops the most recent origin page from the jump-back history stack. */
export function popPdfJumpHistory(
  stack: readonly number[],
): { targetPage: number | null; nextStack: number[] } {
  if (stack.length === 0) {
    return { targetPage: null, nextStack: [] };
  }
  return {
    targetPage: stack[stack.length - 1],
    nextStack: stack.slice(0, -1),
  };
}
