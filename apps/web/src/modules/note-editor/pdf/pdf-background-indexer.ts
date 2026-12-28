import type { PDFDocumentProxy } from "pdfjs-dist";
import { APIError } from "../../../platform/api/client";
import {
  getNoteSourceText,
  putNoteSourceText,
  type NoteSourceTextOutlineItem,
} from "../../../platform/api/note-transcript-api";
import {
  SOURCE_TEXT_MAX_PAGES,
  buildSourceText,
  truncateOutlineTitleUtf8,
} from "../model/pdf/pdf-source-text";
import {
  createPdfBackgroundIndexer,
  type PdfBackgroundIndexJob,
} from "../model/pdf/pdf-background-queue";
import { setPdfIndexState } from "../store/pdf-index-status";

export type { PdfBackgroundIndexJob };

const PAGES_PER_YIELD = 6;
const MAX_OUTLINE_ITEMS = 300;

type PdfPageRefProxy = Parameters<PDFDocumentProxy["getPageIndex"]>[0];

type RawOutlineNode = {
  title?: string;
  dest?: unknown;
  items?: RawOutlineNode[];
};

const sharedInFlightKeys = new Set<string>();

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, 0));
}

function isPageRefProxy(value: unknown): value is PdfPageRefProxy {
  return typeof value === "object" && value !== null && "num" in value && "gen" in value;
}

async function resolveOutlineDestPage(doc: PDFDocumentProxy, dest: unknown): Promise<number> {
  try {
    let resolved: unknown = dest;
    if (typeof dest === "string") {
      resolved = await doc.getDestination(dest);
    }
    if (!Array.isArray(resolved) || resolved.length === 0) return 0;
    const target = resolved[0];
    if (typeof target === "number" && Number.isFinite(target)) {
      const pageNum = Math.floor(target) + 1;
      return pageNum >= 1 && pageNum <= doc.numPages ? pageNum : 0;
    }
    if (isPageRefProxy(target)) {
      const idx = await doc.getPageIndex(target);
      const pageNum = idx + 1;
      return pageNum >= 1 && pageNum <= doc.numPages ? pageNum : 0;
    }
    return 0;
  } catch {
    return 0;
  }
}

export async function extractPdfOutline(doc: PDFDocumentProxy): Promise<NoteSourceTextOutlineItem[]> {
  try {
    const raw = (await doc.getOutline()) as RawOutlineNode[] | null;
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const flattened: NoteSourceTextOutlineItem[] = [];

    const walk = async (nodes: RawOutlineNode[], level: number): Promise<void> => {
      for (const node of nodes) {
        if (flattened.length >= MAX_OUTLINE_ITEMS) return;
        const title = typeof node.title === "string" ? truncateOutlineTitleUtf8(node.title) : "";
        if (title) {
          const page = node.dest ? await resolveOutlineDestPage(doc, node.dest) : 0;
          flattened.push({
            title,
            page,
            level: Math.min(level, 6),
          });
        }
        if (Array.isArray(node.items) && node.items.length > 0 && level < 4) {
          await walk(node.items, level + 1);
        }
      }
    };

    await walk(raw, 0);
    return flattened;
  } catch {
    return [];
  }
}

export type ExtractAndPersistPdfOptions = {
  pdfDoc: PDFDocumentProxy;
  numPages: number;
  sourceNoteId: string;
  assetId: string;
  isManual?: boolean;
  getActivePage?: () => number;
  isCancelled?: () => boolean;
};

/**
 * Extracts per-page text and outline from an open PDFDocumentProxy and persists it via
 * `putNoteSourceText` (which immediately triggers server-side chunking + vector embedding).
 * Shares `sharedInFlightKeys` across both the upload background queue and `PdfInteractiveReader`
 * so opening a PDF while it is already indexing never duplicates extraction work.
 */
export async function extractAndPersistPdfSourceText(options: ExtractAndPersistPdfOptions): Promise<void> {
  const {
    pdfDoc,
    numPages,
    sourceNoteId,
    assetId,
    isManual = false,
    getActivePage,
    isCancelled,
  } = options;
  if (!sourceNoteId || !assetId || numPages < 1) return;
  const key = `${sourceNoteId}:${assetId}`;
  if (sharedInFlightKeys.has(key)) return;

  sharedInFlightKeys.add(key);
  const limit = Math.min(numPages, SOURCE_TEXT_MAX_PAGES);
  const cancelled = (): boolean => Boolean(isCancelled?.());

  setPdfIndexState(sourceNoteId, {
    status: "checking",
    totalPages: numPages,
    error: undefined,
  });

  try {
    const [status, outline] = await Promise.all([
      getNoteSourceText(sourceNoteId),
      extractPdfOutline(pdfDoc),
    ]);
    if (cancelled()) return;

    const outlineUpToDate = outline.length === 0 || Boolean(status.hasOutline);
    const alreadyFresh = !isManual
      && status.indexed
      && status.current
      && status.hasPages
      && status.assetId === assetId
      && outlineUpToDate;

    if (alreadyFresh) {
      setPdfIndexState(sourceNoteId, {
        status: "indexed",
        indexedPages: numPages,
        totalPages: numPages,
        hasOutline: Boolean(status.hasOutline) || outline.length > 0,
        error: undefined,
      });
      return;
    }

    setPdfIndexState(sourceNoteId, {
      status: "indexing",
      indexedPages: 0,
      totalPages: limit,
      hasOutline: outline.length > 0,
      error: undefined,
    });

    const pageTexts: string[] = [];
    let extractedPages = 0;
    let lastPageError: unknown = null;
    for (let pageNumber = 1; pageNumber <= limit; pageNumber += 1) {
      if (cancelled()) return;
      try {
        const page = await pdfDoc.getPage(pageNumber);
        const content = await page.getTextContent();
        pageTexts.push(
          content.items
            .map((item) => ("str" in item ? item.str + ("hasEOL" in item && item.hasEOL ? "\n" : " ") : ""))
            .join(""),
        );
        extractedPages += 1;
        // Never call page.cleanup() on or directly adjacent to the visible reader page
        // to avoid tearing down active PDF.js canvas rendering on the shared proxy.
        const visiblePage = getActivePage?.() ?? 0;
        if (visiblePage <= 0 || Math.abs(pageNumber - visiblePage) > 1) {
          try {
            page.cleanup();
          } catch {
            // Ignore non-fatal cleanup errors.
          }
        }
      } catch (pageErr) {
        // Isolate single-page PDF.js extraction faults so 1 malformed page in a large book
        // never aborts indexing of the remaining pages.
        lastPageError = pageErr;
        pageTexts.push("");
      }
      if (pageNumber % PAGES_PER_YIELD === 0 || pageNumber === limit) {
        setPdfIndexState(sourceNoteId, {
          status: "indexing",
          indexedPages: pageNumber,
          totalPages: limit,
          hasOutline: outline.length > 0,
        });
        await yieldToMain();
      }
    }
    if (cancelled()) return;
    if (extractedPages === 0 && lastPageError) {
      throw lastPageError;
    }
    const built = buildSourceText(pageTexts);
    let storedOutline = outline.length > 0;
    try {
      await putNoteSourceText(sourceNoteId, {
        assetId,
        pageCount: numPages,
        text: built.text,
        pages: built.pages,
        outline: outline.length > 0 ? outline : undefined,
      });
    } catch (putErr) {
      // Backward-compatible fallback when running against a server binary compiled before
      // the `outline` field was added (DisallowUnknownFields returns HTTP 400).
      if (outline.length > 0 && putErr instanceof APIError && putErr.status === 400) {
        await putNoteSourceText(sourceNoteId, {
          assetId,
          pageCount: numPages,
          text: built.text,
          pages: built.pages,
        });
        storedOutline = false;
      } else {
        throw putErr;
      }
    }
    if (!cancelled()) {
      setPdfIndexState(sourceNoteId, {
        status: "indexed",
        indexedPages: numPages,
        totalPages: numPages,
        hasOutline: storedOutline,
        error: undefined,
      });
    }
  } catch (err) {
    if (!cancelled()) {
      setPdfIndexState(sourceNoteId, {
        status: "error",
        totalPages: numPages,
        error: err instanceof Error ? err.message : "Could not index PDF text",
      });
    }
  } finally {
    sharedInFlightKeys.delete(key);
  }
}

let pdfjsReadyPromise: Promise<typeof import("pdfjs-dist")> | null = null;

async function loadPdfjsHeadless(): Promise<typeof import("pdfjs-dist")> {
  if (!pdfjsReadyPromise) {
    pdfjsReadyPromise = Promise.all([
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
      import("pdfjs-dist"),
    ]).then(([{ default: workerUrl }, pdfjsLib]) => {
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
      return pdfjsLib;
    });
  }
  return pdfjsReadyPromise;
}

async function indexPdfHeadlessFromUrl(job: PdfBackgroundIndexJob): Promise<void> {
  if (typeof window === "undefined") return;
  const pdfjsLib = await loadPdfjsHeadless();
  const cleanSrc = job.assetUrl.split("#")[0] ?? job.assetUrl;
  const isSameOrigin = cleanSrc.startsWith("/") || cleanSrc.startsWith(window.location.origin);
  const loadingTask = pdfjsLib.getDocument({
    url: cleanSrc,
    withCredentials: isSameOrigin,
  });
  try {
    const doc = await loadingTask.promise;
    await extractAndPersistPdfSourceText({
      pdfDoc: doc,
      numPages: doc.numPages,
      sourceNoteId: job.sourceNoteId,
      assetId: job.assetId,
    });
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}

const defaultBackgroundIndexer = createPdfBackgroundIndexer({
  isInFlight: (key) => sharedInFlightKeys.has(key),
  loadStatus: getNoteSourceText,
  indexFromUrl: indexPdfHeadlessFromUrl,
  updateState: setPdfIndexState,
});

/**
 * Enqueues a newly uploaded PDF Source Card for immediate background text extraction,
 * chunking, and semantic vector embedding so AI chat can query it right away.
 */
export function enqueuePdfBackgroundIndex(job: PdfBackgroundIndexJob): boolean {
  return defaultBackgroundIndexer.enqueue(job);
}
