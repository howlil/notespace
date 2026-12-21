import { useEffect } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { getNoteSourceText, putNoteSourceText } from "../../platform/api/note-transcript-api";
import { SOURCE_TEXT_MAX_PAGES, buildSourceText } from "./model/pdf-source-text";

const START_DELAY_MS = 1500;
const PAGES_PER_YIELD = 6;

const inFlight = new Set<string>();

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

/**
 * Keeps the Source card's searchable text current: once the PDF is open, a missing or stale
 * projection is extracted page by page in the background (bounded, cancellable, one page in
 * memory at a time) and stored for Global Search. Failures never affect reading.
 */
export function usePdfSourceTextIndex(options: {
  pdfDoc: PDFDocumentProxy | null;
  numPages: number;
  sourceNoteId: string;
  assetId: string;
  enabled?: boolean;
}): void {
  const { pdfDoc, numPages, sourceNoteId, assetId, enabled = true } = options;

  useEffect(() => {
    if (!enabled || !pdfDoc || !sourceNoteId || !assetId || numPages < 1) return;
    const key = `${sourceNoteId}:${assetId}`;
    if (inFlight.has(key)) return;
    let cancelled = false;

    const timer = window.setTimeout(() => {
      void (async () => {
        inFlight.add(key);
        try {
          const status = await getNoteSourceText(sourceNoteId);
          if (cancelled || (status.indexed && status.current && status.hasPages && status.assetId === assetId)) return;

          const pageTexts: string[] = [];
          const limit = Math.min(numPages, SOURCE_TEXT_MAX_PAGES);
          for (let pageNumber = 1; pageNumber <= limit; pageNumber += 1) {
            if (cancelled) return;
            const page = await pdfDoc.getPage(pageNumber);
            const content = await page.getTextContent();
            pageTexts.push(
              content.items
                .map((item) => ("str" in item ? item.str + ("hasEOL" in item && item.hasEOL ? "\n" : " ") : ""))
                .join(""),
            );
            page.cleanup();
            if (pageNumber % PAGES_PER_YIELD === 0) await yieldToMain();
          }
          if (cancelled) return;
          const built = buildSourceText(pageTexts);
          await putNoteSourceText(sourceNoteId, {
            assetId,
            pageCount: numPages,
            text: built.text,
            pages: built.pages,
          });
        } catch {
          // Indexing is best effort; the next open retries.
        } finally {
          inFlight.delete(key);
        }
      })();
    }, START_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [assetId, enabled, numPages, pdfDoc, sourceNoteId]);
}
