import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { registerPdfReindexTrigger } from "../store/pdf-index-status";
import { extractAndPersistPdfSourceText } from "./pdf-background-indexer";

const START_DELAY_MS = 450;

/**
 * Keeps the Source card's searchable text and Table of Contents outline current:
 * once the PDF is open, a missing or stale projection is extracted page by page in the background
 * (sharing the in-flight coordinator with the upload background queue so extraction never duplicates).
 */
export function usePdfSourceTextIndex(options: {
  pdfDoc: PDFDocumentProxy | null;
  numPages: number;
  sourceNoteId: string;
  assetId: string;
  activePage?: number;
  enabled?: boolean;
}): void {
  const { pdfDoc, numPages, sourceNoteId, assetId, activePage = 0, enabled = true } = options;
  const [manualTrigger, setManualTrigger] = useState(0);
  const activePageRef = useRef(activePage);
  activePageRef.current = activePage;

  useEffect(() => {
    if (!sourceNoteId) return undefined;
    return registerPdfReindexTrigger(sourceNoteId, () => {
      setManualTrigger((prev) => prev + 1);
    });
  }, [sourceNoteId]);

  useEffect(() => {
    if (!enabled || !pdfDoc || !sourceNoteId || !assetId || numPages < 1) return;
    let cancelled = false;
    const isManual = manualTrigger > 0;
    const delayMs = isManual ? 0 : START_DELAY_MS;

    const timer = window.setTimeout(() => {
      void extractAndPersistPdfSourceText({
        pdfDoc,
        numPages,
        sourceNoteId,
        assetId,
        isManual,
        getActivePage: () => activePageRef.current,
        isCancelled: () => cancelled,
      });
    }, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [assetId, enabled, manualTrigger, numPages, pdfDoc, sourceNoteId]);
}
