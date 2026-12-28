export type PdfBackgroundIndexJob = {
  sourceNoteId: string;
  assetId: string;
  assetUrl: string;
};

export type PdfSourceTextStatusLike = {
  assetId: string;
  pageCount: number;
  indexed: boolean;
  current: boolean;
  hasPages?: boolean;
  hasOutline?: boolean;
};

export type PdfBackgroundStatusPatch = {
  status?: "idle" | "checking" | "indexing" | "indexed" | "error";
  indexedPages?: number;
  totalPages?: number;
  hasOutline?: boolean;
  error?: string;
};

export type PdfBackgroundIndexerDeps = {
  isInFlight: (key: string) => boolean;
  loadStatus: (sourceNoteId: string) => Promise<PdfSourceTextStatusLike>;
  indexFromUrl: (job: PdfBackgroundIndexJob) => Promise<void>;
  updateState?: (sourceNoteId: string, patch: PdfBackgroundStatusPatch) => void;
};

export type PdfBackgroundIndexer = {
  enqueue: (job: PdfBackgroundIndexJob) => boolean;
  pendingCount: () => number;
  drainForTesting: () => Promise<void>;
};

/**
 * Bounded FIFO background queue (concurrency = 1 PDF at a time) that starts extracting and
 * indexing uploaded PDFs immediately without requiring the user to open PdfInteractiveReader.
 */
export function createPdfBackgroundIndexer(deps: PdfBackgroundIndexerDeps): PdfBackgroundIndexer {
  const queue: PdfBackgroundIndexJob[] = [];
  const queuedKeys = new Set<string>();
  let activeKey: string | null = null;
  let running = false;
  let drainPromise: Promise<void> | null = null;

  const processQueue = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      while (queue.length > 0) {
        const job = queue.shift()!;
        const key = `${job.sourceNoteId}:${job.assetId}`;
        queuedKeys.delete(key);
        if (deps.isInFlight(key)) {
          continue;
        }
        activeKey = key;
        try {
          const status = await deps.loadStatus(job.sourceNoteId);
          if (status.indexed && status.current && status.hasPages && status.assetId === job.assetId) {
            deps.updateState?.(job.sourceNoteId, {
              status: "indexed",
              indexedPages: status.pageCount,
              totalPages: status.pageCount,
              hasOutline: Boolean(status.hasOutline),
              error: undefined,
            });
            continue;
          }
          await deps.indexFromUrl(job);
        } catch (err) {
          deps.updateState?.(job.sourceNoteId, {
            status: "error",
            error: err instanceof Error ? err.message : "Could not index PDF text",
          });
        } finally {
          activeKey = null;
        }
      }
    } finally {
      activeKey = null;
      running = false;
      drainPromise = null;
    }
  };

  return {
    enqueue(job: PdfBackgroundIndexJob): boolean {
      const sourceNoteId = job.sourceNoteId.trim();
      const assetId = job.assetId.trim();
      const assetUrl = job.assetUrl.trim();
      if (!sourceNoteId || !assetId || !assetUrl) return false;
      const key = `${sourceNoteId}:${assetId}`;
      if (queuedKeys.has(key) || activeKey === key || deps.isInFlight(key)) {
        return false;
      }
      queuedKeys.add(key);
      queue.push({ sourceNoteId, assetId, assetUrl });
      if (!running) {
        drainPromise = processQueue();
      }
      return true;
    },
    pendingCount(): number {
      return queue.length;
    },
    async drainForTesting(): Promise<void> {
      while (drainPromise) {
        await drainPromise;
      }
    },
  };
}
