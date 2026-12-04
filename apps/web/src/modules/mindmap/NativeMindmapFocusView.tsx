import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  Minus,
  Plus,
  Redo2,
  Scan,
  Undo2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, IconButton, SegmentedControl, cn } from "../../shared/ui";
import {
  NativeMindmapCanvas,
  computeFitViewport,
  type NativeMindmapSelection,
} from "./NativeMindmapCanvas";
import { renderSingleMindmapSvg } from "./mindmap-svg-export";
import { computeNativeMindmapLayout } from "./model/mindmap-layout";
import {
  canRedoHistory,
  canUndoHistory,
  createMindmapHistory,
  pushHistory,
  redoHistory,
  serializeNativeMindmapMarkdown,
  setMindmapEdgeStyle,
  setMindmapLayout,
  undoHistory,
  type MindmapHistory,
} from "./model/mindmap-ops";
import type {
  MindmapCardPreview,
  MindmapEdgeStyle,
  MindmapLayoutDirection,
  MindmapViewport,
  NativeMindmap,
} from "./model/mindmap-types";

export type NativeMindmapFocusViewProps = {
  mindmap: NativeMindmap;
  onChangeMindmap: (next: NativeMindmap) => void;
  onBack: () => void;
  resolveCardPreview?: (noteId: string) => MindmapCardPreview | null | undefined;
  onOpenCard?: (noteId: string) => void;
  onLocateCardInPdf?: (noteId: string) => void;
  onTurnNodeIntoCard?: (mindmapId: string, nodeId: string, text: string) => void;
  onCopyMarkdown?: (mindmapId: string, markdown: string) => void;
  onExportSvg?: (mindmapId: string, svg: string) => void;
  readOnly?: boolean;
  className?: string;
};

const LAYOUT_OPTIONS: ReadonlyArray<{ value: MindmapLayoutDirection; label: string }> = [
  { value: "right", label: "Right" },
  { value: "balanced", label: "Balanced" },
  { value: "left", label: "Left" },
  { value: "down", label: "Down" },
];

const EDGE_OPTIONS: ReadonlyArray<{ value: MindmapEdgeStyle; label: string }> = [
  { value: "bezier", label: "Curve" },
  { value: "elbow", label: "Elbow" },
];

function downloadSvgFile(title: string, svg: string) {
  if (typeof document === "undefined" || typeof Blob === "undefined") return;
  const slug =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "mindmap";
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${slug}.svg`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function NativeMindmapFocusView({
  mindmap,
  onChangeMindmap,
  onBack,
  resolveCardPreview,
  onOpenCard,
  onLocateCardInPdf,
  onTurnNodeIntoCard,
  onCopyMarkdown,
  onExportSvg,
  readOnly = false,
  className,
}: NativeMindmapFocusViewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [history, setHistory] = useState<MindmapHistory<NativeMindmap>>(() =>
    createMindmapHistory(mindmap, 60),
  );
  const [selection, setSelection] = useState<NativeMindmapSelection | null>({
    mindmapId: mindmap.id,
    nodeId: mindmap.rootId,
  });
  const [viewport, setViewport] = useState<MindmapViewport>({
    scrollX: 120,
    scrollY: 120,
    zoom: 1,
  });
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);
  const hasAutoFittedRef = useRef(false);

  // Keep local history synced if the parent switches to a different mindmap or externally updates it.
  useEffect(() => {
    setHistory((prev) => {
      if (prev.present.id !== mindmap.id) {
        hasAutoFittedRef.current = false;
        setSelection({ mindmapId: mindmap.id, nodeId: mindmap.rootId });
        return createMindmapHistory(mindmap, 60);
      }
      if (prev.present === mindmap) return prev;
      return { ...prev, present: mindmap };
    });
  }, [mindmap]);

  const rootTitle = useMemo(() => {
    const rootNode = mindmap.nodes.find((n) => n.id === mindmap.rootId);
    if (!rootNode) return "Mindmap";
    if (rootNode.noteId) {
      const preview = resolveCardPreview?.(rootNode.noteId);
      if (preview?.title?.trim()) return preview.title.trim();
    }
    return rootNode.text.trim() || "Mindmap";
  }, [mindmap, resolveCardPreview]);

  const fitMindmapToStage = useCallback(
    (target: NativeMindmap) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const computed = computeNativeMindmapLayout(target, { resolveCardPreview });
      setViewport(computeFitViewport([computed], rect.width, rect.height, 72));
    },
    [resolveCardPreview],
  );

  // Auto-fit once stage has dimensions on initial open or mindmap switch.
  useEffect(() => {
    if (hasAutoFittedRef.current) return;
    const el = stageRef.current;
    if (!el) return;
    const tryFit = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && !hasAutoFittedRef.current) {
        hasAutoFittedRef.current = true;
        fitMindmapToStage(mindmap);
      }
    };
    tryFit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(tryFit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitMindmapToStage, mindmap]);

  const commitMindmap = useCallback(
    (next: NativeMindmap, recordHistory = true) => {
      setHistory((prev) => (recordHistory ? pushHistory(prev, next) : { ...prev, present: next }));
      onChangeMindmap(next);
    },
    [onChangeMindmap],
  );

  const handleUndo = useCallback(() => {
    setHistory((prev) => {
      if (!canUndoHistory(prev)) return prev;
      const undone = undoHistory(prev);
      onChangeMindmap(undone.present);
      return undone;
    });
  }, [onChangeMindmap]);

  const handleRedo = useCallback(() => {
    setHistory((prev) => {
      if (!canRedoHistory(prev)) return prev;
      const redone = redoHistory(prev);
      onChangeMindmap(redone.present);
      return redone;
    });
  }, [onChangeMindmap]);

  const handleZoomBy = useCallback((factor: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    const cx = (rect?.width ?? 800) / 2;
    const cy = (rect?.height ?? 600) / 2;
    setViewport((prev) => {
      const nextZoom = Math.max(0.25, Math.min(2.5, prev.zoom * factor));
      const worldX = cx / prev.zoom - prev.scrollX;
      const worldY = cy / prev.zoom - prev.scrollY;
      return {
        zoom: nextZoom,
        scrollX: cx / nextZoom - worldX,
        scrollY: cy / nextZoom - worldY,
      };
    });
  }, []);

  const handleResetZoom = useCallback(() => {
    const rect = stageRef.current?.getBoundingClientRect();
    const cx = (rect?.width ?? 800) / 2;
    const cy = (rect?.height ?? 600) / 2;
    setViewport((prev) => {
      const worldX = cx / prev.zoom - prev.scrollX;
      const worldY = cy / prev.zoom - prev.scrollY;
      return { zoom: 1, scrollX: cx - worldX, scrollY: cy - worldY };
    });
  }, []);

  const handleCopyMarkdownClick = useCallback(() => {
    const markdown = serializeNativeMindmapMarkdown(mindmap, (node) => {
      if (node.noteId) {
        const preview = resolveCardPreview?.(node.noteId);
        if (preview?.title?.trim()) return preview.title.trim();
      }
      return node.text;
    });
    if (onCopyMarkdown) {
      onCopyMarkdown(mindmap.id, markdown);
    } else if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(markdown);
    }
    setCopiedMarkdown(true);
    window.setTimeout(() => setCopiedMarkdown(false), 1600);
  }, [mindmap, onCopyMarkdown, resolveCardPreview]);

  const handleExportSvgClick = useCallback(() => {
    const svg = renderSingleMindmapSvg(mindmap, {
      resolveCardPreview,
      backgroundColor: "#f7f7f8",
    });
    if (onExportSvg) {
      onExportSvg(mindmap.id, svg);
    } else {
      downloadSvgFile(rootTitle, svg);
    }
  }, [mindmap, onExportSvg, resolveCardPreview, rootTitle]);

  return (
    <div className={cn("flex h-full w-full flex-col bg-canvas text-ink", className)}>
      {/* Calm 40px flat top toolbar */}
      <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line bg-surface px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onBack}
            className="shrink-0 gap-1 px-1.5 text-xs text-muted hover:text-ink"
          >
            <ArrowLeft className="size-3.5" />
            <span>Back to Whiteboard</span>
          </Button>
          <span className="h-4 w-px shrink-0 bg-line" aria-hidden="true" />
          <h1 className="truncate text-nav font-semibold text-ink">{rootTitle}</h1>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <SegmentedControl
            aria-label="Mindmap layout direction"
            options={LAYOUT_OPTIONS}
            value={mindmap.layout}
            disabled={readOnly}
            onChange={(nextLayout) => commitMindmap(setMindmapLayout(mindmap, nextLayout))}
          />
          <SegmentedControl
            aria-label="Mindmap connector style"
            options={EDGE_OPTIONS}
            value={mindmap.edgeStyle}
            disabled={readOnly}
            onChange={(nextEdge) => commitMindmap(setMindmapEdgeStyle(mindmap, nextEdge))}
          />
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            type="button"
            size="xs"
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
            disabled={readOnly || !canUndoHistory(history)}
            onClick={handleUndo}
          >
            <Undo2 className="size-3.5" />
          </IconButton>
          <IconButton
            type="button"
            size="xs"
            title="Redo (Ctrl+Shift+Z)"
            aria-label="Redo"
            disabled={readOnly || !canRedoHistory(history)}
            onClick={handleRedo}
          >
            <Redo2 className="size-3.5" />
          </IconButton>

          <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />

          <div className="flex items-center rounded-md border border-line bg-canvas p-0.5">
            <button
              type="button"
              title="Zoom out"
              aria-label="Zoom out"
              className="inline-flex size-5 items-center justify-center rounded text-muted transition-colors hover:bg-tint hover:text-ink"
              onClick={() => handleZoomBy(1 / 1.15)}
            >
              <Minus className="size-3" />
            </button>
            <button
              type="button"
              title="Reset zoom"
              aria-label="Reset zoom to 100%"
              className="inline-flex h-5 min-w-10 items-center justify-center rounded px-1 text-xs font-medium text-ink transition-colors hover:bg-tint"
              onClick={handleResetZoom}
            >
              {Math.round(viewport.zoom * 100)}%
            </button>
            <button
              type="button"
              title="Zoom in"
              aria-label="Zoom in"
              className="inline-flex size-5 items-center justify-center rounded text-muted transition-colors hover:bg-tint hover:text-ink"
              onClick={() => handleZoomBy(1.15)}
            >
              <Plus className="size-3" />
            </button>
          </div>

          <IconButton
            type="button"
            size="xs"
            title="Fit to view"
            aria-label="Fit mindmap to view"
            onClick={() => fitMindmapToStage(mindmap)}
          >
            <Scan className="size-3.5" />
          </IconButton>

          <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />

          <Button
            type="button"
            variant="ghost"
            size="xs"
            title="Copy as Markdown"
            onClick={handleCopyMarkdownClick}
          >
            {copiedMarkdown ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
            <span>{copiedMarkdown ? "Copied" : "Markdown"}</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            title="Export as SVG"
            onClick={handleExportSvgClick}
          >
            <Download className="size-3.5" />
            <span>SVG</span>
          </Button>
        </div>
      </header>

      {/* Infinite standalone mindmap editor stage */}
      <div ref={stageRef} className="relative min-h-0 flex-1 overflow-hidden">
        <NativeMindmapCanvas
          mode="standalone"
          mindmaps={[mindmap]}
          onChangeMindmaps={(nextList, meta) => {
            const updated = nextList.find((m) => m.id === mindmap.id);
            if (updated) {
              commitMindmap(updated, meta?.recordHistory ?? true);
            } else {
              onBack();
            }
          }}
          standaloneViewport={viewport}
          onStandaloneViewportChange={setViewport}
          showViewportControls={false}
          selection={selection}
          onSelectNode={setSelection}
          resolveCardPreview={resolveCardPreview}
          onOpenCard={onOpenCard}
          onLocateCardInPdf={onLocateCardInPdf}
          onTurnNodeIntoCard={onTurnNodeIntoCard}
          onCopyMarkdown={(_, markdown) => {
            if (onCopyMarkdown) onCopyMarkdown(mindmap.id, markdown);
            else if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
              void navigator.clipboard.writeText(markdown);
            }
          }}
          onExportSvg={(_, svg) => {
            if (onExportSvg) onExportSvg(mindmap.id, svg);
            else downloadSvgFile(rootTitle, svg);
          }}
          onUndo={handleUndo}
          onRedo={handleRedo}
          readOnly={readOnly}
        />
      </div>
    </div>
  );
}
