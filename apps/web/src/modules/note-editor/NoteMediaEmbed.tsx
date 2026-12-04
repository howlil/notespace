import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { BookOpen, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, FileText, Film, Music, Upload } from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { useRouter } from "@tanstack/react-router";
import { emptyNoteDocument } from "../../entities/note";
import { Button, Input } from "../../shared/ui";
import { createNote, deleteNote, getNote, updateNote } from "../../platform/api/note-api";
import { uploadNoteMediaAsset } from "../../platform/api/media-asset-api";
import { fetchMediaMetadata } from "../../platform/api/note-transcript-api";
import { AudioPlayerBar } from "./MediaPlayerControls";
import { markdownToNoteDocument, noteDocumentToMarkdown } from "./model/note-markdown-codec";
import {
  formatSourceMediaMarkdown,
  parseYouTubeVideoId,
  withMediaWidth,
  type NoteMediaItem,
} from "./model/note-media";
import { useNoteSurfaceActions } from "./note-surface-actions";
import { useSharedNoteStore } from "./use-note-store";

export type MediaSeekContextValue = {
  seekTo: (seconds: number) => void;
  registerSeekHandler: (handler: (seconds: number) => void) => () => void;
};

const NOOP_SEEK_CONTEXT: MediaSeekContextValue = {
  seekTo: () => {},
  registerSeekHandler: () => () => {},
};

export const MediaSeekContext = createContext<MediaSeekContextValue>(NOOP_SEEK_CONTEXT);

export function MediaSeekProvider({ children }: { children: ReactNode }) {
  const handlersRef = useRef<Set<(seconds: number) => void>>(new Set());

  const registerSeekHandler = useCallback((handler: (seconds: number) => void) => {
    handlersRef.current.add(handler);
    return () => {
      handlersRef.current.delete(handler);
    };
  }, []);

  const seekTo = useCallback((seconds: number) => {
    const safe = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : 0;
    for (const handler of handlersRef.current) {
      handler(safe);
    }
  }, []);

  const value = useMemo(
    () => ({ seekTo, registerSeekHandler }),
    [seekTo, registerSeekHandler],
  );

  return <MediaSeekContext.Provider value={value}>{children}</MediaSeekContext.Provider>;
}

export function useMediaSeek(): MediaSeekContextValue {
  return useContext(MediaSeekContext);
}

function stopCanvasPropagation(event: SyntheticEvent) {
  event.stopPropagation();
}

function isSameOriginUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  if (typeof window === "undefined") return false;
  try {
    return new URL(trimmed, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

const PDF_COVER_CACHE_MAX = 60;
const pdfCoverCache = new Map<string, string>();
const pdfCoverPagesCache = new Map<string, number>();

function getCachedPdfCover(url: string): { dataUrl: string; numPages: number } | null {
  const dataUrl = pdfCoverCache.get(url);
  if (!dataUrl) return null;
  pdfCoverCache.delete(url);
  pdfCoverCache.set(url, dataUrl);
  return { dataUrl, numPages: pdfCoverPagesCache.get(url) ?? 0 };
}

function setCachedPdfCover(url: string, dataUrl: string, numPages: number): void {
  if (!url || !dataUrl) return;
  if (pdfCoverCache.has(url)) {
    pdfCoverCache.delete(url);
  } else if (pdfCoverCache.size >= PDF_COVER_CACHE_MAX) {
    const oldest = pdfCoverCache.keys().next().value;
    if (oldest !== undefined) {
      pdfCoverCache.delete(oldest);
      pdfCoverPagesCache.delete(oldest);
    }
  }
  pdfCoverCache.set(url, dataUrl);
  pdfCoverPagesCache.set(url, numPages);
}

function PdfCoverTile({
  item,
  baseSrc,
  pdfSrc,
  onOpenReader,
}: {
  item: NoteMediaItem;
  baseSrc: string;
  pdfSrc: string;
  onOpenReader: () => void;
}) {
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [tileState, setTileState] = useState<{
    src: string;
    dataUrl: string | null;
    numPages: number;
    status: "loading" | "ready" | "error";
  }>(() => {
    const hit = getCachedPdfCover(baseSrc);
    return hit
      ? { src: baseSrc, dataUrl: hit.dataUrl, numPages: hit.numPages, status: "ready" }
      : { src: baseSrc, dataUrl: null, numPages: 0, status: "loading" };
  });

  useEffect(() => {
    const hit = getCachedPdfCover(baseSrc);
    if (hit) {
      setTileState((prev) => (
        prev.src === baseSrc && prev.status === "ready" && prev.dataUrl === hit.dataUrl
          ? prev
          : { src: baseSrc, dataUrl: hit.dataUrl, numPages: hit.numPages, status: "ready" }
      ));
      return undefined;
    }

    let cancelled = false;
    let loadingTask: ReturnType<typeof import("pdfjs-dist")["getDocument"]> | null = null;
    let renderTask: RenderTask | null = null;
    setTileState({ src: baseSrc, dataUrl: null, numPages: 0, status: "loading" });

    void (async () => {
      try {
        const [{ default: workerUrl }, pdfjs] = await Promise.all([
          import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
          import("pdfjs-dist"),
        ]);
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        if (cancelled) return;
        loadingTask = pdfjs.getDocument({ url: baseSrc, withCredentials: isSameOriginUrl(baseSrc) });
        const doc = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }
        const totalPages = doc.numPages;
        setTileState((prev) => (prev.src === baseSrc ? { ...prev, numPages: totalPages } : prev));
        const pdfPage = await doc.getPage(1);
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }
        const canvas = canvasRef.current;
        if (!canvas || cancelled) {
          await loadingTask.destroy();
          return;
        }
        const containerWidth = thumbRef.current?.clientWidth || 280;
        const targetWidth = Math.max(180, Math.min(360, containerWidth));
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        const scale = baseViewport.width > 0 ? targetWidth / baseViewport.width : 1;
        const viewport = pdfPage.getViewport({ scale: Math.max(0.25, Math.min(2, scale)) });
        const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        renderTask = pdfPage.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await renderTask.promise;
        let dataUrl: string | null = null;
        try {
          dataUrl = canvas.toDataURL("image/png");
        } catch {
          dataUrl = null;
        }
        if (dataUrl) {
          setCachedPdfCover(baseSrc, dataUrl, totalPages);
        }
        if (!cancelled) {
          setTileState({ src: baseSrc, dataUrl, numPages: totalPages, status: "ready" });
        }
        await loadingTask.destroy();
        loadingTask = null;
      } catch {
        if (!cancelled) {
          setTileState({ src: baseSrc, dataUrl: null, numPages: 0, status: "error" });
        }
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) renderTask.cancel();
      if (loadingTask) void loadingTask.destroy();
    };
  }, [baseSrc]);

  const { dataUrl, numPages, status } = tileState;

  return (
    <div
      className="my-2 overflow-hidden rounded-lg border border-line bg-surface"
      data-pdf-cover-tile=""
      onDoubleClick={(event) => {
        event.stopPropagation();
        onOpenReader();
      }}
    >
      <button
        type="button"
        aria-label={`Read ${item.label} in Side Panel`}
        title="Read in Side Panel"
        onPointerDown={stopCanvasPropagation}
        onDoubleClick={stopCanvasPropagation}
        onClick={(event) => {
          event.stopPropagation();
          onOpenReader();
        }}
        className="pointer-events-auto group relative block h-[168px] max-h-[168px] w-full cursor-pointer overflow-hidden border-b border-line/70 bg-canvas text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
      >
        <div
          ref={thumbRef}
          className="flex h-full w-full items-start justify-center overflow-hidden"
        >
          {dataUrl ? (
            <img
              src={dataUrl}
              alt=""
              draggable={false}
              className={status === "ready" ? "block h-auto w-full bg-surface" : "hidden"}
            />
          ) : (
            <canvas
              ref={canvasRef}
              className={status === "ready" ? "block h-auto w-full bg-surface" : "hidden"}
            />
          )}
        </div>
        {status !== "ready" && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-muted">
            <FileText className="size-6 opacity-55" aria-hidden="true" />
            <span className="text-xs">
              {status === "error" ? "PDF preview unavailable" : "Loading preview…"}
            </span>
          </div>
        )}
        {numPages > 0 && (
          <span className="pointer-events-none absolute right-2 bottom-2 rounded-full border border-line/80 bg-surface/90 px-2 py-0.5 text-2xs font-medium tabular-nums text-muted">
            PDF · {numPages} {numPages === 1 ? "page" : "pages"}
          </span>
        )}
      </button>

      <div className="flex items-center justify-between gap-2 px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <FileText className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate text-xs font-medium text-ink" title={item.label}>
            {item.label}
          </span>
          {item.page !== undefined && (
            <span className="shrink-0 font-mono text-2xs text-muted">
              p. {item.page}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="primary"
            size="xs"
            aria-label="Read PDF in Side Panel"
            title="Read in Side Panel (or double-click card)"
            className="pointer-events-auto"
            onPointerDown={stopCanvasPropagation}
            onDoubleClick={stopCanvasPropagation}
            onClick={(event) => {
              event.stopPropagation();
              onOpenReader();
            }}
          >
            <BookOpen className="size-3" aria-hidden="true" />
            <span>Read</span>
          </Button>
          <a
            href={pdfSrc}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${item.label} in new tab`}
            title="Open PDF in new tab"
            onPointerDown={stopCanvasPropagation}
            onDoubleClick={stopCanvasPropagation}
            onClick={stopCanvasPropagation}
            className="pointer-events-auto inline-flex size-6 items-center justify-center rounded-md text-muted/70 transition-colors hover:bg-tint hover:text-ink"
          >
            <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        </div>
      </div>
    </div>
  );
}

function InlinePdfPreview({ src, initialPage }: { src: string; initialPage: number }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfjsRef = useRef<typeof import("pdfjs-dist") | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(() => Math.max(1, initialPage));
  const [containerWidth, setContainerWidth] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => setContainerWidth(Math.max(200, el.clientWidth - 16));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: ReturnType<typeof import("pdfjs-dist")["getDocument"]> | null = null;
    setLoading(true);
    setError(null);
    setPdfDoc(null);
    setNumPages(0);

    void (async () => {
      try {
        const [{ default: workerUrl }, pdfjs] = await Promise.all([
          import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
          import("pdfjs-dist"),
        ]);
        pdfjsRef.current = pdfjs;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        if (cancelled) return;
        loadingTask = pdfjs.getDocument({ url: src, withCredentials: isSameOriginUrl(src) });
        const doc = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Could not render PDF preview.");
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (loadingTask) void loadingTask.destroy();
    };
  }, [src]);

  useEffect(() => {
    if (!pdfDoc || numPages <= 0 || containerWidth <= 0) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    const clampedPage = Math.min(Math.max(1, page), numPages);

    void (async () => {
      try {
        const pdfPage = await pdfDoc.getPage(clampedPage);
        if (cancelled) return;
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        const scale = baseViewport.width > 0 ? containerWidth / baseViewport.width : 1;
        const viewport = pdfPage.getViewport({ scale: Math.max(0.25, scale) });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        renderTask = pdfPage.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await renderTask.promise;
      } catch {
        // Ignore cancelled renders.
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) renderTask.cancel();
    };
  }, [containerWidth, numPages, page, pdfDoc]);

  return (
    <div ref={containerRef} className="border-t border-line bg-canvas p-2">
      {numPages > 1 && (
        <div className="mb-2 flex items-center justify-between text-xs text-muted">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={page <= 1}
            aria-label="Previous PDF page"
            onClick={(event) => {
              event.stopPropagation();
              setPage((p) => Math.max(1, p - 1));
            }}
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
          </Button>
          <span className="tabular-nums">Page {Math.min(page, numPages)} / {numPages}</span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={page >= numPages}
            aria-label="Next PDF page"
            onClick={(event) => {
              event.stopPropagation();
              setPage((p) => Math.min(numPages, p + 1));
            }}
          >
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      )}
      {loading && <div className="py-6 text-center text-xs text-muted">Loading PDF…</div>}
      {error && <div className="py-4 text-center text-xs text-danger">{error}</div>}
      <div className="max-h-[420px] overflow-auto no-scrollbar">
        <canvas ref={canvasRef} className="mx-auto block rounded bg-surface" />
      </div>
    </div>
  );
}

export function InlinePdfCardChip({
  title,
  targetNoteId,
}: {
  title: string;
  targetNoteId: string;
}) {
  const router = useRouter({ warn: false });
  const surfaceActions = useNoteSurfaceActions();
  const [hovered, setHovered] = useState(false);

  return (
    <span
      className="pointer-events-auto relative my-1 inline-flex items-center"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onPointerDown={stopCanvasPropagation}
      onDoubleClick={stopCanvasPropagation}
    >
      <button
        type="button"
        title="Click to open PDF Card · Alt+Click to open in Side Panel"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (e.altKey && surfaceActions.openInSideCards) {
            surfaceActions.openInSideCards(targetNoteId);
            return;
          }
          void router?.navigate({ to: "/cards/$noteId", params: { noteId: targetNoteId } });
        }}
        className="inline-flex items-center gap-1.5 rounded-md border border-accent/35 bg-tint/60 px-2 py-0.5 text-xs font-medium text-accent transition-colors hover:bg-tint"
      >
        <FileText className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="max-w-[260px] truncate">{title}</span>
      </button>
      {hovered && (
        <span className="pointer-events-none absolute bottom-full left-0 z-[var(--z-popover)] mb-1 whitespace-nowrap rounded-md border border-line bg-surface px-2 py-1 text-2xs text-muted">
          PDF Card · Alt+Click for Side Panel
        </span>
      )}
    </span>
  );
}

export function InlineMediaPlaceholderBlock({
  mediaType,
  noteId,
}: {
  mediaType: "video" | "audio";
  noteId?: string;
}) {
  const store = useSharedNoteStore();
  const [urlInput, setUrlInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const replacePlaceholderInNote = useCallback(async (markup: string) => {
    if (!noteId) return;
    let currentDoc = store.readDocument(noteId);
    if (currentDoc === undefined) {
      const loaded = await getNote(noteId);
      store.seed(loaded);
      currentDoc = loaded.document;
    }
    const current = noteDocumentToMarkdown(currentDoc);
    const token = `[${mediaType}-placeholder]()`;
    const nextText = current.includes(token)
      ? current.replace(token, markup)
      : `${current.trimEnd()}\n\n${markup}`;
    store.queue(noteId, markdownToNoteDocument(nextText));
    await store.flush(noteId);
  }, [mediaType, noteId, store]);

  const handleSubmitUrl = async () => {
    const trimmed = urlInput.trim();
    if (!trimmed || !noteId || busy) return;
    setBusy(true);
    setError(null);
    try {
      let title = mediaType === "video" ? "Video" : "Audio";
      if (mediaType === "video" && parseYouTubeVideoId(trimmed)) {
        try {
          const meta = await fetchMediaMetadata(trimmed);
          if (meta.title) title = meta.title;
        } catch {
          // fallback title
        }
      }
      await replacePlaceholderInNote(`[${mediaType}: ${title}](${trimmed})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not embed media link.");
    } finally {
      setBusy(false);
    }
  };

  const handleUploadFile = async (file: File) => {
    if (!noteId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const uploaded = await uploadNoteMediaAsset(noteId, file);
      const title = file.name.replace(/\.[^.]+$/, "").trim() || (mediaType === "video" ? "Video" : "Audio");
      await replacePlaceholderInNote(`[${mediaType}: ${title}](${uploaded.src})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not upload media file.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="pointer-events-auto my-2 rounded-lg border border-dashed border-line bg-surface p-3"
      onPointerDown={stopCanvasPropagation}
      onDoubleClick={stopCanvasPropagation}
    >
      <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted">
        {mediaType === "video" ? <Film className="size-3.5" aria-hidden="true" /> : <Music className="size-3.5" aria-hidden="true" />}
        <span>{mediaType === "video" ? "Paste a link or upload a video" : "Paste a link or upload an audio"}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          inputSize="sm"
          value={urlInput}
          disabled={busy || !noteId}
          placeholder={mediaType === "video" ? "https://youtube.com/watch?v=..." : "https://example.com/audio.mp3"}
          onChange={(e) => setUrlInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleSubmitUrl();
            }
          }}
          className="min-w-[160px] flex-1"
        />
        <Button type="button" size="xs" variant="secondary" disabled={busy || !urlInput.trim() || !noteId} onClick={() => void handleSubmitUrl()}>
          Embed
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept={mediaType === "video" ? "video/mp4,video/webm,video/ogg,video/quicktime" : "audio/mpeg,audio/mp4,audio/ogg,audio/wav,audio/webm,audio/flac,audio/aac"}
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void handleUploadFile(f);
          }}
        />
        <Button type="button" size="xs" variant="ghost" disabled={busy || !noteId} onClick={() => fileRef.current?.click()}>
          <Upload className="size-3" aria-hidden="true" />
          <span>{busy ? "Uploading…" : "Upload"}</span>
        </Button>
      </div>
      {error && <p className="mt-1.5 mb-0 text-xs text-danger">{error}</p>}
    </div>
  );
}

export function NoteMediaEmbed({ item, noteId }: { item: NoteMediaItem; noteId?: string }) {
  const router = useRouter({ warn: false });
  const store = useSharedNoteStore();
  const { registerSeekHandler } = useMediaSeek();
  const surfaceActions = useNoteSurfaceActions();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ytIframeRef = useRef<HTMLIFrameElement | null>(null);
  const initialStart = item.startSeconds ?? 0;
  const [ytSeek, setYtSeek] = useState<{ start: number; key: number }>({ start: initialStart, key: 0 });
  const [pdfOpen, setPdfOpen] = useState(false);
  const [widthPx, setWidthPx] = useState<number | undefined>(item.widthPx);

  useEffect(() => {
    setWidthPx(item.widthPx);
  }, [item.widthPx]);

  useEffect(() => {
    if (item.mediaType === "youtube") {
      return registerSeekHandler((seconds) => {
        const win = ytIframeRef.current?.contentWindow;
        if (win) {
          win.postMessage(
            JSON.stringify({ event: "command", func: "seekTo", args: [seconds, true] }),
            "https://www.youtube-nocookie.com",
          );
          win.postMessage(
            JSON.stringify({ event: "command", func: "playVideo", args: [] }),
            "https://www.youtube-nocookie.com",
          );
          return;
        }
        setYtSeek((prev) => ({ start: seconds, key: prev.key + 1 }));
      });
    }
    if (item.mediaType === "video") {
      return registerSeekHandler((seconds) => {
        const el = videoRef.current;
        if (!el) return;
        el.currentTime = seconds;
        void el.play().catch(() => {});
      });
    }
    if (item.mediaType === "audio") {
      return registerSeekHandler((seconds) => {
        const el = audioRef.current;
        if (!el) return;
        el.currentTime = seconds;
        void el.play().catch(() => {});
      });
    }
    return undefined;
  }, [item.mediaType, registerSeekHandler]);

  const handleVideoResizePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !noteId) return;
    e.preventDefault();
    e.stopPropagation();
    const host = e.currentTarget.parentElement;
    if (!host) return;
    const startX = e.clientX;
    const startWidth = host.getBoundingClientRect().width;
    let latestWidth = startWidth;

    const onMove = (moveEv: PointerEvent) => {
      latestWidth = Math.max(200, Math.min(1000, Math.round(startWidth + (moveEv.clientX - startX))));
      setWidthPx(latestWidth);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const currentDoc = store.readDocument(noteId);
      if (!currentDoc) return;
      const currentText = noteDocumentToMarkdown(currentDoc);
      if (currentText.includes(item.src)) {
        const nextHref = withMediaWidth(item.src, latestWidth);
        store.queue(noteId, markdownToNoteDocument(currentText.replace(item.src, nextHref)));
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [item.src, noteId, store]);

  const handlePromoteAudioToLibrary = useCallback(() => {
    void (async () => {
      try {
        const created = await createNote(emptyNoteDocument(), { kind: "source" });
        let updated;
        try {
          const md = formatSourceMediaMarkdown({ title: item.label || "Audio", mediaType: "audio", src: item.src });
          updated = await updateNote(created.id, markdownToNoteDocument(md), created.revision);
        } catch (err) {
          await deleteNote(created.id).catch(() => undefined);
          throw err;
        }
        store.seed(updated);
        void router?.navigate({ to: "/cards/$noteId", params: { noteId: updated.id } });
      } catch {
        // ignore
      }
    })();
  }, [item.label, item.src, router, store]);

  if (item.mediaType === "youtube" && item.youtubeId) {
    const embedSrc = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(item.youtubeId)}?start=${ytSeek.start}&enablejsapi=1`;
    return (
      <div
        className="pointer-events-auto relative my-2 overflow-hidden rounded-lg border border-line bg-canvas"
        style={widthPx ? { width: widthPx, maxWidth: "100%" } : undefined}
        onPointerDown={stopCanvasPropagation}
        onDoubleClick={stopCanvasPropagation}
      >
        <div className="aspect-video w-full">
          <iframe
            ref={ytIframeRef}
            key={ytSeek.key}
            src={embedSrc}
            title={item.label}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="h-full w-full border-0"
          />
        </div>
        {noteId && (
          <div
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize video"
            onPointerDown={handleVideoResizePointerDown}
            className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize hover:bg-accent/40"
          />
        )}
      </div>
    );
  }

  if (item.mediaType === "video") {
    return (
      <div
        className="pointer-events-auto relative my-2 overflow-hidden rounded-lg border border-line bg-canvas"
        style={widthPx ? { width: widthPx, maxWidth: "100%" } : undefined}
        onPointerDown={stopCanvasPropagation}
        onDoubleClick={stopCanvasPropagation}
      >
        <video
          ref={videoRef}
          controls
          preload="metadata"
          src={item.src}
          onLoadedMetadata={() => {
            if (item.startSeconds && videoRef.current) {
              videoRef.current.currentTime = item.startSeconds;
            }
          }}
          className="max-h-[340px] w-full rounded-lg bg-canvas"
        />
        {noteId && (
          <div
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize video"
            onPointerDown={handleVideoResizePointerDown}
            className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize hover:bg-accent/40"
          />
        )}
      </div>
    );
  }

  if (item.mediaType === "audio") {
    return (
      <div className="my-2">
        <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-ink">
          <Music className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate">{item.label}</span>
        </div>
        <AudioPlayerBar
          src={item.src}
          label={item.label}
          initialSeconds={item.startSeconds ?? 0}
          audioRef={audioRef}
          onAddToLibrary={handlePromoteAudioToLibrary}
          onGenerateTranscript={noteId ? () => {
            void router?.navigate({ to: "/cards/$noteId", params: { noteId } });
          } : undefined}
        />
      </div>
    );
  }

  const page = item.page ?? 1;
  const baseSrc = item.src.split("#")[0];
  const pdfSrc = `${baseSrc}#page=${page}`;
  const openInSideCards = surfaceActions.openInSideCards;

  if (noteId && openInSideCards) {
    return (
      <PdfCoverTile
        item={item}
        baseSrc={baseSrc}
        pdfSrc={pdfSrc}
        onOpenReader={() => openInSideCards(noteId, { page: item.page })}
      />
    );
  }

  return (
    <div
      className="pointer-events-auto my-2 overflow-hidden rounded-lg border border-line bg-surface"
      onPointerDown={stopCanvasPropagation}
      onDoubleClick={stopCanvasPropagation}
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileText className="size-4 shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate text-sm font-medium text-ink">{item.label}</span>
          {item.page !== undefined && (
            <span className="shrink-0 rounded bg-tint px-1.5 py-0.5 font-mono text-xs text-muted">
              p. {item.page}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={(event) => {
              event.stopPropagation();
              setPdfOpen((prev) => !prev);
            }}
          >
            {pdfOpen ? <ChevronDown className="size-3.5" aria-hidden="true" /> : <ChevronRight className="size-3.5" aria-hidden="true" />}
            <span>Preview</span>
          </Button>
          <a
            href={pdfSrc}
            target="_blank"
            rel="noopener noreferrer"
            onClick={stopCanvasPropagation}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted transition-colors hover:bg-tint hover:text-ink"
          >
            <span>Open</span>
            <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        </div>
      </div>
      {pdfOpen && <InlinePdfPreview src={baseSrc} initialPage={page} />}
    </div>
  );
}
