import { formatPdfPagesToMarkdown, type PdfTextItemLike } from "./model/pdf-text-format";

const MAX_EXTRACTED_PAGES = 100;

export type ExtractedPdfResult = {
  markdown: string;
  pageCount: number;
  hasText: boolean;
};

/**
 * Extracts all selectable text from an uploaded PDF file into clean Markdown
 * directly in the browser using PDF.js, without blocking on server-side parsing.
 */
export async function extractPdfFileToMarkdown(
  file: File,
  options: { title: string; sourceHref?: string },
): Promise<ExtractedPdfResult> {
  const data = new Uint8Array(await file.arrayBuffer());
  const [{ default: workerUrl }, pdfjs] = await Promise.all([
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    import("pdfjs-dist"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const loadingTask = pdfjs.getDocument({ data });
  const pdfDoc = await loadingTask.promise;
  try {
    const pageCount = pdfDoc.numPages;
    const limit = Math.min(pageCount, MAX_EXTRACTED_PAGES);
    const pages: PdfTextItemLike[][] = [];

    for (let pageNumber = 1; pageNumber <= limit; pageNumber += 1) {
      const page = await pdfDoc.getPage(pageNumber);
      try {
        const textContent = await page.getTextContent();
        const items: PdfTextItemLike[] = [];
        for (const rawItem of textContent.items) {
          if (!("str" in rawItem) || typeof rawItem.str !== "string") continue;
          const transform = Array.isArray(rawItem.transform) ? rawItem.transform : [];
          const x = typeof transform[4] === "number" ? transform[4] : 0;
          const y = typeof transform[5] === "number" ? transform[5] : 0;
          const scaleY = typeof transform[3] === "number" ? Math.abs(transform[3]) : 0;
          const height = rawItem.height > 0 ? rawItem.height : scaleY > 0 ? scaleY : 12;
          items.push({
            str: rawItem.str,
            x,
            y,
            width: typeof rawItem.width === "number" ? rawItem.width : 0,
            height,
            hasEOL: Boolean(rawItem.hasEOL),
          });
        }
        pages.push(items);
      } finally {
        page.cleanup();
      }
    }

    const formatted = formatPdfPagesToMarkdown({
      title: options.title,
      pages,
      sourceHref: options.sourceHref,
      sourceFileName: file.name,
    });
    return {
      markdown: formatted.markdown,
      pageCount,
      hasText: formatted.hasText,
    };
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}
