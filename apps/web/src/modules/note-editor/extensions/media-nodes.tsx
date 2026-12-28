import { Node, mergeAttributes } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import {
  AlertCircle,
  Check,
  ExternalLink,
  File,
  FileText,
  Film,
  Globe,
  Music,
  Pencil,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { isNoteAssetSrc, type NoteMediaBlockType } from "../../../entities/note";
import { Button, IconButton, Input, cn } from "../../../shared/ui";
import { parseYouTubeVideoId } from "../model/doc/note-media";
import { AudioPlayerBar } from "../blocks/MediaPlayerControls";
import { CompactResourceRow, NoteMediaEmbed } from "../blocks/NoteMediaEmbed";

function isSafeHttpUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("//") || /[\r\n\s]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    return (protocol === "http:" || protocol === "https:") && parsed.host.length > 0;
  } catch {
    return false;
  }
}

function isPersistableImageSrc(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (/^blob:/i.test(trimmed)) return false;
  if (isNoteAssetSrc(trimmed)) return true;
  return isSafeHttpUrl(trimmed);
}

function isPersistableMediaSrc(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (/^blob:/i.test(trimmed)) return false;
  if (isNoteAssetSrc(trimmed)) return true;
  if (trimmed.startsWith("/cards/") || trimmed.startsWith("/workspaces/")) return true;
  return isSafeHttpUrl(trimmed);
}

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

function normalizeMediaType(raw: unknown): NoteMediaBlockType {
  if (raw === "audio" || raw === "video" || raw === "pdf" || raw === "embed") return raw;
  return "file";
}

// ============================================================================
// ImageBlockNode
// ============================================================================

type ImageLoadStatus = "importing" | "loading" | "ready" | "error" | "missing";

function ImageBlockNodeView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const rawSrc = typeof node.attrs.src === "string" ? node.attrs.src.trim() : "";
  const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
  const caption = typeof node.attrs.caption === "string" ? node.attrs.caption : "";
  const assetId = typeof node.attrs.assetId === "string" ? node.attrs.assetId : "";
  const blockId = typeof node.attrs.blockId === "string" ? node.attrs.blockId : undefined;
  const persistedWidth = typeof node.attrs.width === "number" && Number.isFinite(node.attrs.width)
    ? node.attrs.width
    : null;

  const isImporting = !rawSrc && assetId === "uploading";
  const isBlobUrl = /^blob:/i.test(rawSrc);
  const validSrc = isPersistableImageSrc(rawSrc);

  const [retryCount, setRetryCount] = useState(0);
  const [loadedSrcKey, setLoadedSrcKey] = useState<string | null>(null);
  const [failedSrcKey, setFailedSrcKey] = useState<string | null>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const srcKey = `${rawSrc}::${retryCount}`;

  // Never allow transient blob: URLs to remain persisted in node attrs
  useEffect(() => {
    if (isBlobUrl) {
      updateAttributes({ src: "" });
    }
  }, [isBlobUrl, updateAttributes]);

  // Handle synchronously cached images where onLoad already completed before hydration/effect
  useEffect(() => {
    const img = imgRef.current;
    if (validSrc && img && img.complete && img.naturalWidth > 0) {
      setLoadedSrcKey(srcKey);
    }
  }, [srcKey, validSrc]);

  const status: ImageLoadStatus = isImporting
    ? "importing"
    : !validSrc
      ? "missing"
      : failedSrcKey === srcKey
        ? "error"
        : loadedSrcKey === srcKey
          ? "ready"
          : "loading";

  const effectiveWidth = dragWidth ?? persistedWidth;

  const handleResizePointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const container = event.currentTarget.parentElement;
    if (!container) return;
    const startX = event.clientX;
    const startWidth = container.getBoundingClientRect().width;
    let latestWidth = Math.round(startWidth);

    const onMove = (moveEvent: globalThis.PointerEvent) => {
      latestWidth = Math.max(120, Math.min(1200, Math.round(startWidth + (moveEvent.clientX - startX))));
      setDragWidth(latestWidth);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragWidth(null);
      updateAttributes({ width: latestWidth });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [updateAttributes]);

  return (
    <NodeViewWrapper
      as="figure"
      data-type="imageBlock"
      data-block-id={blockId}
      data-image-status={status}
      contentEditable={false}
      className="notespace-image-block group/image relative my-2"
    >
      {status === "importing" ? (
        <div className="flex h-28 items-center justify-center rounded-lg border border-dashed border-line bg-canvas text-xs text-muted">
          Uploading image…
        </div>
      ) : status === "missing" ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-danger/35 bg-danger/10 px-3 py-2.5 text-xs text-danger">
          <span className="inline-flex items-center gap-2">
            <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
            <span>Image source is missing or invalid.</span>
          </span>
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Remove image"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              deleteNode();
            }}
          >
            <Trash2 className="size-3" aria-hidden="true" />
          </IconButton>
        </div>
      ) : (
        <div
          className="relative max-w-full overflow-hidden rounded-lg"
          style={effectiveWidth ? { width: effectiveWidth, maxWidth: "100%" } : undefined}
        >
          {status === "error" ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-line bg-canvas px-4 py-5 text-center text-xs text-danger">
              <AlertCircle className="size-4" aria-hidden="true" />
              <span>Could not load image.</span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  onClick={(event) => {
                    event.stopPropagation();
                    setFailedSrcKey(null);
                    setRetryCount((c) => c + 1);
                  }}
                >
                  <RefreshCw className="size-3" aria-hidden="true" />
                  <span>Retry</span>
                </Button>
                <IconButton
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label="Remove image"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation();
                    deleteNode();
                  }}
                >
                  <Trash2 className="size-3" aria-hidden="true" />
                </IconButton>
              </div>
            </div>
          ) : (
            <>
              {status === "loading" && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg bg-canvas text-xs text-muted">
                  Loading image…
                </div>
              )}
              <img
                ref={imgRef}
                key={srcKey}
                src={rawSrc}
                alt={alt}
                decoding="async"
                referrerPolicy="no-referrer"
                draggable={false}
                onLoad={() => setLoadedSrcKey(srcKey)}
                onError={() => setFailedSrcKey(srcKey)}
                className={cn(
                  "block h-auto max-w-full rounded-lg transition-opacity duration-150",
                  status === "loading" ? "min-h-24 opacity-0" : "opacity-100",
                )}
              />
              <div
                className={cn(
                  "absolute top-1.5 right-1.5 flex items-center gap-0.5 rounded-md border border-line/80 bg-surface/90 p-0.5 transition-opacity",
                  selected ? "opacity-100" : "opacity-0 group-hover/image:opacity-100 focus-within:opacity-100",
                )}
              >
                <IconButton
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label="Remove image"
                  title="Remove image"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation();
                    deleteNode();
                  }}
                >
                  <Trash2 className="size-3" aria-hidden="true" />
                </IconButton>
              </div>
            </>
          )}

          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize image"
            title="Drag to resize image"
            onPointerDown={handleResizePointerDown}
            className="absolute inset-y-0 right-0 w-2 cursor-ew-resize transition-colors hover:bg-accent/40"
          />
        </div>
      )}

      {(caption.length > 0 || selected) && status !== "importing" && status !== "missing" && (
        <figcaption className="mt-1">
          <input
            type="text"
            value={caption}
            placeholder="Add a caption…"
            aria-label="Image caption"
            onChange={(event) => updateAttributes({ caption: event.target.value })}
            onKeyDown={(event) => event.stopPropagation()}
            className="w-full rounded-sm bg-transparent px-1 py-0.5 text-center text-xs text-muted outline-none placeholder:text-muted/60 focus:bg-canvas focus:text-ink"
          />
        </figcaption>
      )}
    </NodeViewWrapper>
  );
}

export const ImageBlockNode = Node.create({
  name: "imageBlock",

  group: "block",

  atom: true,

  addAttributes() {
    return {
      src: {
        default: "",
        parseHTML: (element) => {
          const raw = element.getAttribute("data-src") || element.querySelector("img")?.getAttribute("src") || "";
          return isPersistableImageSrc(raw) ? raw.trim() : "";
        },
        renderHTML: (attributes) => {
          const src = typeof attributes.src === "string" && isPersistableImageSrc(attributes.src)
            ? attributes.src.trim()
            : "";
          return { "data-src": src };
        },
      },
      alt: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-alt") || element.querySelector("img")?.getAttribute("alt") || "",
        renderHTML: (attributes) => (attributes.alt ? { "data-alt": String(attributes.alt) } : {}),
      },
      caption: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-caption") ?? "",
        renderHTML: (attributes) => (attributes.caption ? { "data-caption": String(attributes.caption) } : {}),
      },
      width: {
        default: null,
        parseHTML: (element) => {
          const parsed = Number.parseInt(element.getAttribute("data-width") ?? "", 10);
          return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
        },
        renderHTML: (attributes) => (typeof attributes.width === "number" && attributes.width > 0 ? { "data-width": String(attributes.width) } : {}),
      },
      assetId: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-asset-id") ?? "",
        renderHTML: (attributes) => (attributes.assetId ? { "data-asset-id": String(attributes.assetId) } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'figure[data-type="imageBlock"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["figure", mergeAttributes(HTMLAttributes, { "data-type": "imageBlock" })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ImageBlockNodeView);
  },
});

// ============================================================================
// MediaBlockNode (audio / video / pdf / file / validated YouTube embed)
// ============================================================================

function MediaBlockNodeView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const mediaType = normalizeMediaType(node.attrs.mediaType);
  const rawSrc = typeof node.attrs.src === "string" ? node.attrs.src.trim() : "";
  const title = typeof node.attrs.title === "string" ? node.attrs.title : "";
  const assetId = typeof node.attrs.assetId === "string" ? node.attrs.assetId : "";
  const mimeType = typeof node.attrs.mimeType === "string" ? node.attrs.mimeType : "";
  const noteId = typeof node.attrs.noteId === "string" ? node.attrs.noteId : "";
  const blockId = typeof node.attrs.blockId === "string" ? node.attrs.blockId : undefined;
  const persistedWidth = typeof node.attrs.width === "number" && Number.isFinite(node.attrs.width)
    ? node.attrs.width
    : null;

  const [retryCount, setRetryCount] = useState(0);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);

  const isImporting = !rawSrc && assetId === "uploading";
  const validSrc = isPersistableMediaSrc(rawSrc);
  const srcKey = `${rawSrc}::${retryCount}`;
  const isFailed = failedKey === srcKey;
  const effectiveWidth = dragWidth ?? persistedWidth;

  const youtubeId = (mediaType === "video" || mediaType === "embed") && validSrc
    ? parseYouTubeVideoId(rawSrc)
    : null;

  const handleVideoResize = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const container = event.currentTarget.parentElement;
    if (!container) return;
    const startX = event.clientX;
    const startWidth = container.getBoundingClientRect().width;
    let latestWidth = Math.round(startWidth);

    const onMove = (moveEvent: globalThis.PointerEvent) => {
      latestWidth = Math.max(200, Math.min(1000, Math.round(startWidth + (moveEvent.clientX - startX))));
      setDragWidth(latestWidth);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragWidth(null);
      updateAttributes({ width: latestWidth });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [updateAttributes]);

  const MediaIcon = mediaType === "audio"
    ? Music
    : mediaType === "video" || mediaType === "embed"
      ? Film
      : mediaType === "pdf"
        ? FileText
        : File;

  const displayTitle = title.trim()
    || (mediaType === "audio" ? "Audio" : mediaType === "video" ? "Video" : mediaType === "pdf" ? "PDF Document" : mediaType === "embed" ? "External Embed" : "File Attachment");

  const statusAttr = isImporting
    ? "importing"
    : !validSrc
      ? "missing"
      : mediaType === "embed" && !youtubeId
        ? "unsupported"
        : isFailed
          ? "failed"
          : "ready";

  const isCompactRow = !isImporting && (
    mediaType === "file"
    || (mediaType === "pdf" && Boolean(noteId))
    || (mediaType === "embed" && !youtubeId && validSrc)
  );

  if (isCompactRow) {
    return (
      <NodeViewWrapper
        as="div"
        data-type="mediaBlock"
        data-block-id={blockId}
        data-media-type={mediaType}
        data-media-status={statusAttr}
        contentEditable={false}
        className="notespace-media-block"
      >
        <CompactResourceRow
          mediaType={mediaType}
          src={rawSrc}
          title={displayTitle}
          mimeType={mimeType || undefined}
          targetNoteId={noteId || undefined}
          selected={selected}
          onDelete={deleteNode}
        />
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as="div"
      data-type="mediaBlock"
      data-block-id={blockId}
      data-media-type={mediaType}
      data-media-status={statusAttr}
      contentEditable={false}
      className={cn(
        "notespace-media-block my-2 overflow-hidden rounded-lg border bg-surface transition-colors",
        selected ? "border-accent" : "border-line",
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-line/70 bg-canvas px-2.5 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          <MediaIcon className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate font-medium text-ink">{displayTitle}</span>
          {mimeType && (
            <span className="shrink-0 rounded-sm bg-tint px-1.5 py-0.5 font-mono text-2xs text-muted">
              {mimeType}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {validSrc && (
            <a
              href={rawSrc}
              target="_blank"
              rel="noopener noreferrer"
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted transition-colors hover:bg-tint hover:text-ink"
            >
              <span>Open</span>
              <ExternalLink className="size-3" aria-hidden="true" />
            </a>
          )}
          {isFailed && validSrc && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.stopPropagation();
                setFailedKey(null);
                setRetryCount((c) => c + 1);
              }}
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              <span>Retry</span>
            </Button>
          )}
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Remove media block"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              deleteNode();
            }}
          >
            <Trash2 className="size-3" aria-hidden="true" />
          </IconButton>
        </div>
      </div>

      <div className="p-2.5">
        {isImporting ? (
          <div className="py-4 text-center text-xs text-muted">Uploading media…</div>
        ) : !validSrc ? (
          <div className="flex items-center gap-2 rounded-md border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
            <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
            <span>Media source is missing or invalid.</span>
          </div>
        ) : isFailed ? (
          <div className="flex items-center justify-between gap-2 rounded-md border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
            <span className="inline-flex items-center gap-1.5">
              <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
              <span>Failed to load media playback.</span>
            </span>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => {
                setFailedKey(null);
                setRetryCount((c) => c + 1);
              }}
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              <span>Retry</span>
            </Button>
          </div>
        ) : mediaType === "embed" ? (
          youtubeId ? (
            <div
              className="relative overflow-hidden rounded-md border border-line bg-canvas"
              style={effectiveWidth ? { width: effectiveWidth, maxWidth: "100%" } : undefined}
            >
              <div className="aspect-video w-full">
                <iframe
                  key={srcKey}
                  src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(youtubeId)}`}
                  title={displayTitle}
                  loading="lazy"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                  className="h-full w-full border-0"
                />
              </div>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize embed"
                onPointerDown={handleVideoResize}
                className="absolute inset-y-0 right-0 w-2 cursor-ew-resize hover:bg-accent/40"
              />
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 rounded-md border border-line bg-canvas px-3 py-2.5 text-xs text-muted">
              <span className="truncate">
                Unsupported embed provider. Open safely in a new tab instead.
              </span>
              {isSafeHttpUrl(rawSrc) && (
                <a
                  href={rawSrc}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shrink-0 font-medium text-accent underline"
                >
                  Open link
                </a>
              )}
            </div>
          )
        ) : mediaType === "video" ? (
          youtubeId ? (
            <div
              className="relative overflow-hidden rounded-md border border-line bg-canvas"
              style={effectiveWidth ? { width: effectiveWidth, maxWidth: "100%" } : undefined}
            >
              <div className="aspect-video w-full">
                <iframe
                  key={srcKey}
                  src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(youtubeId)}`}
                  title={displayTitle}
                  loading="lazy"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                  className="h-full w-full border-0"
                />
              </div>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize video"
                onPointerDown={handleVideoResize}
                className="absolute inset-y-0 right-0 w-2 cursor-ew-resize hover:bg-accent/40"
              />
            </div>
          ) : (
            <div
              className="relative overflow-hidden rounded-md bg-canvas"
              style={effectiveWidth ? { width: effectiveWidth, maxWidth: "100%" } : undefined}
            >
              <video
                key={srcKey}
                controls
                preload="metadata"
                src={rawSrc}
                onError={() => setFailedKey(srcKey)}
                className="max-h-[340px] w-full rounded-md bg-canvas"
              />
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize video"
                onPointerDown={handleVideoResize}
                className="absolute inset-y-0 right-0 w-2 cursor-ew-resize hover:bg-accent/40"
              />
            </div>
          )
        ) : mediaType === "audio" ? (
          <AudioPlayerBar key={srcKey} src={rawSrc} label={displayTitle} />
        ) : mediaType === "pdf" ? (
          <NoteMediaEmbed
            item={{ mediaType: "pdf", label: displayTitle, src: rawSrc }}
            noteId={noteId || undefined}
          />
        ) : (
          <div className="flex items-center justify-between gap-2 text-xs text-muted">
            <span className="truncate">{displayTitle}</span>
            <a
              href={rawSrc}
              target="_blank"
              rel="noopener noreferrer"
              download={title || undefined}
              className="shrink-0 font-medium text-accent hover:underline"
            >
              Download attachment
            </a>
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

export const MediaBlockNode = Node.create({
  name: "mediaBlock",

  group: "block",

  atom: true,

  addAttributes() {
    return {
      mediaType: {
        default: "file" satisfies NoteMediaBlockType,
        parseHTML: (element) => normalizeMediaType(element.getAttribute("data-media-type")),
        renderHTML: (attributes) => ({ "data-media-type": normalizeMediaType(attributes.mediaType) }),
      },
      src: {
        default: "",
        parseHTML: (element) => {
          const raw = element.getAttribute("data-src") ?? "";
          return isPersistableMediaSrc(raw) ? raw.trim() : "";
        },
        renderHTML: (attributes) => {
          const raw = typeof attributes.src === "string" && isPersistableMediaSrc(attributes.src)
            ? attributes.src.trim()
            : "";
          return { "data-src": raw };
        },
      },
      title: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-title") ?? "",
        renderHTML: (attributes) => (attributes.title ? { "data-title": String(attributes.title) } : {}),
      },
      width: {
        default: null,
        parseHTML: (element) => {
          const parsed = Number.parseInt(element.getAttribute("data-width") ?? "", 10);
          return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
        },
        renderHTML: (attributes) => (typeof attributes.width === "number" && attributes.width > 0 ? { "data-width": String(attributes.width) } : {}),
      },
      assetId: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-asset-id") ?? "",
        renderHTML: (attributes) => (attributes.assetId ? { "data-asset-id": String(attributes.assetId) } : {}),
      },
      mimeType: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-mime-type") ?? "",
        renderHTML: (attributes) => (attributes.mimeType ? { "data-mime-type": String(attributes.mimeType) } : {}),
      },
      noteId: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-note-id") ?? "",
        renderHTML: (attributes) => (attributes.noteId ? { "data-note-id": String(attributes.noteId) } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="mediaBlock"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": "mediaBlock" })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(MediaBlockNodeView);
  },
});

// ============================================================================
// BookmarkBlockNode (Strict http:/https: URL bookmark card)
// ============================================================================

function BookmarkBlockNodeView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const url = typeof node.attrs.url === "string" ? node.attrs.url.trim() : "";
  const title = typeof node.attrs.title === "string" ? node.attrs.title : "";
  const description = typeof node.attrs.description === "string" ? node.attrs.description : "";
  const siteName = typeof node.attrs.siteName === "string" ? node.attrs.siteName : "";
  const blockId = typeof node.attrs.blockId === "string" ? node.attrs.blockId : undefined;

  const validUrl = isSafeHttpUrl(url);
  const [editing, setEditing] = useState(() => !validUrl);
  const [draftUrl, setDraftUrl] = useState(url);
  const [draftTitle, setDraftTitle] = useState(title);
  const [draftDescription, setDraftDescription] = useState(description);
  const [draftSiteName, setDraftSiteName] = useState(siteName);
  const [urlError, setUrlError] = useState<string | null>(null);

  const handleSave = () => {
    const trimmedUrl = draftUrl.trim();
    if (!isSafeHttpUrl(trimmedUrl)) {
      setUrlError("Enter a valid http:// or https:// URL.");
      return;
    }
    setUrlError(null);
    updateAttributes({
      url: trimmedUrl,
      title: draftTitle.trim(),
      description: draftDescription.trim(),
      siteName: draftSiteName.trim() || extractDomain(trimmedUrl),
    });
    setEditing(false);
  };

  return (
    <NodeViewWrapper
      as="div"
      data-type="bookmarkBlock"
      data-block-id={blockId}
      contentEditable={false}
      className={cn(
        "notespace-bookmark-block my-2 overflow-hidden rounded-lg border bg-surface transition-colors",
        selected ? "border-accent" : "border-line",
      )}
    >
      {editing ? (
        <div className="space-y-2 p-3" onKeyDown={(event) => event.stopPropagation()}>
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted">
            <span className="inline-flex items-center gap-1.5">
              <Globe className="size-3.5 text-accent" aria-hidden="true" />
              <span>Edit bookmark</span>
            </span>
            <IconButton
              type="button"
              variant="ghost"
              size="xs"
              aria-label="Remove bookmark"
              onClick={() => deleteNode()}
            >
              <Trash2 className="size-3" aria-hidden="true" />
            </IconButton>
          </div>
          <Input
            inputSize="sm"
            value={draftUrl}
            placeholder="https://example.com"
            aria-label="Bookmark URL"
            onChange={(event) => {
              setDraftUrl(event.target.value);
              setUrlError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                handleSave();
              }
            }}
          />
          <Input
            inputSize="sm"
            value={draftTitle}
            placeholder="Title (optional)"
            aria-label="Bookmark title"
            onChange={(event) => setDraftTitle(event.target.value)}
          />
          <Input
            inputSize="sm"
            value={draftDescription}
            placeholder="Description (optional)"
            aria-label="Bookmark description"
            onChange={(event) => setDraftDescription(event.target.value)}
          />
          {urlError && <p className="m-0 text-xs text-danger">{urlError}</p>}
          <div className="flex items-center justify-end gap-1.5">
            {validUrl && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  setDraftUrl(url);
                  setDraftTitle(title);
                  setDraftDescription(description);
                  setDraftSiteName(siteName);
                  setUrlError(null);
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
            )}
            <Button type="button" variant="primary" size="xs" onClick={handleSave}>
              <Check className="size-3" aria-hidden="true" />
              <span>Save</span>
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-start justify-between gap-3 px-3 py-2.5">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <Globe className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
              <span className="truncate">{title || extractDomain(url)}</span>
            </div>
            {description && (
              <p className="m-0 line-clamp-2 text-xs text-muted">{description}</p>
            )}
            <div className="truncate font-mono text-2xs text-muted/80">
              {siteName || extractDomain(url)}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {validUrl && (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Open bookmark in new tab"
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-canvas px-2 text-xs font-medium text-ink transition-colors hover:border-accent hover:bg-tint"
              >
                <span>Open</span>
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            )}
            <IconButton
              type="button"
              variant="ghost"
              size="xs"
              aria-label="Edit bookmark"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.stopPropagation();
                setDraftUrl(url);
                setDraftTitle(title);
                setDraftDescription(description);
                setDraftSiteName(siteName);
                setEditing(true);
              }}
            >
              <Pencil className="size-3" aria-hidden="true" />
            </IconButton>
            <IconButton
              type="button"
              variant="ghost"
              size="xs"
              aria-label="Remove bookmark"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.stopPropagation();
                deleteNode();
              }}
            >
              <Trash2 className="size-3" aria-hidden="true" />
            </IconButton>
          </div>
        </div>
      )}
    </NodeViewWrapper>
  );
}

export const BookmarkBlockNode = Node.create({
  name: "bookmarkBlock",

  group: "block",

  atom: true,

  addAttributes() {
    return {
      url: {
        default: "",
        parseHTML: (element) => {
          const raw = element.getAttribute("data-url") ?? "";
          return isSafeHttpUrl(raw) ? raw.trim() : "";
        },
        renderHTML: (attributes) => {
          const raw = typeof attributes.url === "string" && isSafeHttpUrl(attributes.url)
            ? attributes.url.trim()
            : "";
          return { "data-url": raw };
        },
      },
      title: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-title") ?? "",
        renderHTML: (attributes) => (attributes.title ? { "data-title": String(attributes.title) } : {}),
      },
      description: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-description") ?? "",
        renderHTML: (attributes) => (attributes.description ? { "data-description": String(attributes.description) } : {}),
      },
      siteName: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-site-name") ?? "",
        renderHTML: (attributes) => (attributes.siteName ? { "data-site-name": String(attributes.siteName) } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="bookmarkBlock"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": "bookmarkBlock" })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(BookmarkBlockNodeView);
  },
});
