import { Minus, Plus, Scan } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { hasActiveOverlay, isTextInputTarget } from "../../shared/browser/keyboard-guards";
import { cn, type FloatingAnchorRect } from "../../shared/ui";
import { NativeMindmapContextMenu } from "./NativeMindmapContextMenu";
import { NativeMindmapNodeView, type MindmapEditFollowUp } from "./NativeMindmapNodeView";
import { renderSingleMindmapSvg } from "./mindmap-svg-export";
import {
  computeDropTarget,
  computeNativeMindmapLayout,
  type ComputedMindmapLayout,
  type MindmapDropTarget,
} from "./model/mindmap-layout";
import {
  addChildNode,
  addSiblingNode,
  deleteNodeSubtree,
  removeNodeKeepChildren,
  findNextNodeByArrow,
  insertMarkdownBranches,
  moveMindmapRoot,
  reorderSiblingNode,
  reparentNode,
  serializeNativeMindmapMarkdown,
  setMindmapEdgeStyle,
  setMindmapLayout,
  setNodeBranchColor,
  toggleCollapseNode,
  unlinkCardFromNode,
  updateNodeText,
} from "./model/mindmap-ops";
import {
  MINDMAP_LAYOUT_DIRECTIONS,
  type MindmapCardPreview,
  type MindmapCardRenderOptions,
  type MindmapEdgeStyle,
  type MindmapLayoutDirection,
  type MindmapNodeSize,
  type MindmapViewport,
  type NativeMindmap,
  type NativeMindmapNode,
} from "./model/mindmap-types";

export type NativeMindmapSelection = {
  mindmapId: string;
  nodeId: string;
};

export type NativeMindmapCanvasProps = {
  mode: "embedded" | "standalone";
  mindmaps: readonly NativeMindmap[];
  onChangeMindmaps: (next: NativeMindmap[], meta?: { recordHistory?: boolean }) => void;
  /** External viewport for embedded mode (Whiteboard scrollX, scrollY, zoom). */
  viewport?: MindmapViewport;
  /** Controlled standalone viewport (optional). */
  standaloneViewport?: MindmapViewport;
  onStandaloneViewportChange?: (viewport: MindmapViewport) => void;
  /** Whether to show compact bottom-right zoom controls in standalone mode. */
  showViewportControls?: boolean;
  /** Controlled selection (optional — manages internal selection when omitted). */
  selection?: NativeMindmapSelection | null;
  onSelectNode?: (selection: NativeMindmapSelection | null) => void;
  /** Whole-mindmap selection IDs (from canvas marquee box-select or Ctrl/Cmd+A). */
  selectedMindmapIds?: ReadonlySet<string>;
  /** Controlled editing node id (optional). */
  editingNodeId?: string | null;
  onEditingNodeChange?: (nodeId: string | null) => void;
  /** Resolve live Card/Note preview for linked nodes. */
  resolveCardPreview?: (noteId: string) => MindmapCardPreview | null | undefined;
  /** Optional rich Card body renderer (supports both read & inline edit, matching Canvas Note Card). */
  renderCardBody?: (noteId: string, options: MindmapCardRenderOptions) => ReactNode;
  /** Host callbacks (zero cross-module imports). */
  onOpenCard?: (noteId: string) => void;
  onLocateCardInPdf?: (noteId: string) => void;
  onTurnNodeIntoCard?: (mindmapId: string, nodeId: string, text: string) => void;
  onDetachNodeToWhiteboard?: (params: {
    mindmapId: string;
    nodeId: string;
    node: NativeMindmapNode;
    worldPoint: { x: number; y: number };
  }) => void;
  onCopyMarkdown?: (mindmapId: string, markdown: string) => void;
  onExportSvg?: (mindmapId: string, svg: string) => void;
  onDeleteMindmap?: (mindmapId: string) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Optional external card/highlight drop highlight target. */
  externalDropTarget?: NativeMindmapSelection | null;
  readOnly?: boolean;
  className?: string;
};

type DragState =
  | {
      kind: "root";
      mindmapId: string;
      startClientX: number;
      startClientY: number;
      originX: number;
      originY: number;
      deltaX: number;
      deltaY: number;
      active: boolean;
    }
  | {
      kind: "node";
      mindmapId: string;
      nodeId: string;
      label: string;
      startClientX: number;
      startClientY: number;
      clientX: number;
      clientY: number;
      worldPoint: { x: number; y: number };
      dropTarget: MindmapDropTarget;
      active: boolean;
    }
  | {
      kind: "pan";
      startClientX: number;
      startClientY: number;
      originScrollX: number;
      originScrollY: number;
    };

type ContextMenuState = {
  mindmapId: string;
  nodeId: string;
  anchor: FloatingAnchorRect;
};

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;
const DRAG_THRESHOLD_PX = 4;
const DEFAULT_VIEWPORT: MindmapViewport = { scrollX: 0, scrollY: 0, zoom: 1 };

function clampZoom(zoom: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

export function computeFitViewport(
  layouts: readonly ComputedMindmapLayout[],
  containerWidth: number,
  containerHeight: number,
  padding = 64,
): MindmapViewport {
  if (layouts.length === 0 || containerWidth <= 0 || containerHeight <= 0) {
    return { scrollX: 0, scrollY: 0, zoom: 1 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const layout of layouts) {
    if (layout.nodes.length === 0) continue;
    minX = Math.min(minX, layout.bounds.minX);
    minY = Math.min(minY, layout.bounds.minY);
    maxX = Math.max(maxX, layout.bounds.maxX);
    maxY = Math.max(maxY, layout.bounds.maxY);
  }
  if (!Number.isFinite(minX)) return { scrollX: 0, scrollY: 0, zoom: 1 };

  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);
  const availW = Math.max(64, containerWidth - padding * 2);
  const availH = Math.max(64, containerHeight - padding * 2);
  const zoom = clampZoom(Math.min(1, availW / contentW, availH / contentH));
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const scrollX = containerWidth / (2 * zoom) - centerX;
  const scrollY = containerHeight / (2 * zoom) - centerY;
  return { scrollX, scrollY, zoom };
}

export function NativeMindmapCanvas({
  mode,
  mindmaps,
  onChangeMindmaps,
  viewport: externalViewport,
  standaloneViewport: controlledStandaloneViewport,
  onStandaloneViewportChange,
  showViewportControls = true,
  selection: controlledSelection,
  onSelectNode,
  selectedMindmapIds,
  editingNodeId: controlledEditingNodeId,
  onEditingNodeChange,
  resolveCardPreview,
  renderCardBody,
  onOpenCard,
  onLocateCardInPdf,
  onTurnNodeIntoCard,
  onDetachNodeToWhiteboard,
  onCopyMarkdown,
  onExportSvg,
  onDeleteMindmap,
  onUndo,
  onRedo,
  externalDropTarget,
  readOnly = false,
  className,
}: NativeMindmapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [internalSelection, setInternalSelection] = useState<NativeMindmapSelection | null>(null);
  const [internalEditingNodeId, setInternalEditingNodeId] = useState<string | null>(null);
  const [initialEditText, setInitialEditText] = useState<string | null>(null);
  const [editActivationPoint, setEditActivationPoint] = useState<{ clientX: number; clientY: number } | null>(null);
  const [internalStandaloneViewport, setInternalStandaloneViewport] = useState<MindmapViewport>({
    scrollX: 80,
    scrollY: 80,
    zoom: 1,
  });
  const [measuredByMindmap, setMeasuredByMindmap] = useState<
    Record<string, Map<string, MindmapNodeSize>>
  >({});
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const selection = controlledSelection !== undefined ? controlledSelection : internalSelection;
  const editingNodeId =
    controlledEditingNodeId !== undefined ? controlledEditingNodeId : internalEditingNodeId;

  const setSelection = useCallback(
    (next: NativeMindmapSelection | null) => {
      if (controlledSelection === undefined) setInternalSelection(next);
      onSelectNode?.(next);
    },
    [controlledSelection, onSelectNode],
  );

  const setEditingNode = useCallback(
    (
      nodeId: string | null,
      seedText: string | null = null,
      activationPoint: { clientX: number; clientY: number } | null = null,
    ) => {
      setInitialEditText(seedText);
      setEditActivationPoint(nodeId ? activationPoint : null);
      if (controlledEditingNodeId === undefined) setInternalEditingNodeId(nodeId);
      onEditingNodeChange?.(nodeId);
    },
    [controlledEditingNodeId, onEditingNodeChange],
  );

  // Clicking outside an inline-editing linked card (and outside editor popovers) exits edit mode cleanly.
  useEffect(() => {
    if (!editingNodeId) return;
    const isEditingCard = mindmaps.some((mm) => mm.nodes.some((n) => n.id === editingNodeId && Boolean(n.noteId)));
    if (!isEditingCard) return;
    const onOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(`[data-mindmap-node-id="${CSS.escape(editingNodeId)}"]`)) return;
      if (
        target.closest(
          '[data-note-block-gutter-menu], [data-note-slash-popover], [data-notespace-popover], [role="menu"], [role="dialog"], [role="listbox"]',
        )
      ) {
        return;
      }
      setEditingNode(null);
    };
    window.addEventListener("pointerdown", onOutsidePointerDown, true);
    return () => window.removeEventListener("pointerdown", onOutsidePointerDown, true);
  }, [editingNodeId, mindmaps, setEditingNode]);

  const standaloneViewport = controlledStandaloneViewport ?? internalStandaloneViewport;
  const updateStandaloneViewport = useCallback(
    (next: MindmapViewport) => {
      if (!controlledStandaloneViewport) setInternalStandaloneViewport(next);
      onStandaloneViewportChange?.(next);
    },
    [controlledStandaloneViewport, onStandaloneViewportChange],
  );

  const activeViewport = useMemo<MindmapViewport>(
    () => (mode === "embedded" ? externalViewport ?? DEFAULT_VIEWPORT : standaloneViewport),
    [externalViewport, mode, standaloneViewport],
  );

  const handleMeasureNode = useCallback(
    (mindmapId: string, nodeId: string, size: MindmapNodeSize) => {
      setMeasuredByMindmap((prev) => {
        const existingMap = prev[mindmapId];
        const prevSize = existingMap?.get(nodeId);
        if (
          prevSize &&
          Math.abs(prevSize.width - size.width) < 1 &&
          Math.abs(prevSize.height - size.height) < 1
        ) {
          return prev;
        }
        const nextMap = new Map(existingMap);
        nextMap.set(nodeId, size);
        return { ...prev, [mindmapId]: nextMap };
      });
    },
    [],
  );

  // Apply live root-drag offset without mutating source until commit.
  const effectiveMindmaps = useMemo(() => {
    if (dragState?.kind !== "root" || !dragState.active) return mindmaps;
    return mindmaps.map((mm) =>
      mm.id === dragState.mindmapId
        ? { ...mm, x: dragState.originX + dragState.deltaX, y: dragState.originY + dragState.deltaY }
        : mm,
    );
  }, [mindmaps, dragState]);

  const layouts = useMemo(
    () =>
      effectiveMindmaps.map((mm) =>
        computeNativeMindmapLayout(mm, {
          resolveCardPreview,
          measuredSizes: measuredByMindmap[mm.id],
        }),
      ),
    [effectiveMindmaps, resolveCardPreview, measuredByMindmap],
  );

  const layoutByMindmapId = useMemo(
    () => new Map(layouts.map((l) => [l.mindmapId, l])),
    [layouts],
  );

  const mindmapById = useMemo(
    () => new Map(mindmaps.map((m) => [m.id, m])),
    [mindmaps],
  );

  const updateMindmap = useCallback(
    (mindmapId: string, updater: (mm: NativeMindmap) => NativeMindmap, recordHistory = true) => {
      let changed = false;
      const next = mindmaps.map((mm) => {
        if (mm.id !== mindmapId) return mm;
        const updated = updater(mm);
        if (updated !== mm) changed = true;
        return updated;
      });
      if (changed) onChangeMindmaps(next, { recordHistory });
    },
    [mindmaps, onChangeMindmaps],
  );

  const screenToWorld = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const rect = containerRef.current?.getBoundingClientRect();
      const localX = clientX - (rect?.left ?? 0);
      const localY = clientY - (rect?.top ?? 0);
      const zoom = Math.max(0.05, activeViewport.zoom);
      return {
        x: localX / zoom - activeViewport.scrollX,
        y: localY / zoom - activeViewport.scrollY,
      };
    },
    [activeViewport],
  );

  const focusNodeElement = useCallback((nodeId: string) => {
    requestAnimationFrame(() => {
      const el = containerRef.current?.querySelector<HTMLElement>(
        `[data-mindmap-node-id="${CSS.escape(nodeId)}"]`,
      );
      el?.focus({ preventScroll: true });
    });
  }, []);

  const handleAddChild = useCallback(
    (mindmapId: string, parentId: string, startEditing = true) => {
      if (readOnly) return;
      const mm = mindmapById.get(mindmapId);
      if (!mm) return;
      const res = addChildNode(mm, parentId);
      updateMindmap(mindmapId, () => res.mindmap);
      setSelection({ mindmapId, nodeId: res.nodeId });
      if (startEditing) {
        setEditingNode(res.nodeId, "");
      } else {
        focusNodeElement(res.nodeId);
      }
    },
    [focusNodeElement, mindmapById, readOnly, setEditingNode, setSelection, updateMindmap],
  );

  const handleAddSibling = useCallback(
    (mindmapId: string, nodeId: string, startEditing = true) => {
      if (readOnly) return;
      const mm = mindmapById.get(mindmapId);
      if (!mm) return;
      const res = addSiblingNode(mm, nodeId);
      updateMindmap(mindmapId, () => res.mindmap);
      setSelection({ mindmapId, nodeId: res.nodeId });
      if (startEditing) {
        setEditingNode(res.nodeId, "");
      } else {
        focusNodeElement(res.nodeId);
      }
    },
    [focusNodeElement, mindmapById, readOnly, setEditingNode, setSelection, updateMindmap],
  );

  const handleDeleteNode = useCallback(
    (mindmapId: string, nodeId: string) => {
      if (readOnly) return;
      const mm = mindmapById.get(mindmapId);
      if (!mm) return;
      if (nodeId === mm.rootId) {
        if (onDeleteMindmap) {
          onDeleteMindmap(mindmapId);
        } else {
          onChangeMindmaps(
            mindmaps.filter((item) => item.id !== mindmapId),
            { recordHistory: true },
          );
        }
        setSelection(null);
        setEditingNode(null);
        return;
      }
      const res = deleteNodeSubtree(mm, nodeId);
      if (res.deletedIds.size === 0) return;
      updateMindmap(mindmapId, () => res.mindmap);
      setEditingNode(null);
      if (res.nextSelectedId) {
        setSelection({ mindmapId, nodeId: res.nextSelectedId });
        focusNodeElement(res.nextSelectedId);
      } else {
        setSelection(null);
      }
    },
    [
      focusNodeElement,
      mindmapById,
      mindmaps,
      onChangeMindmaps,
      onDeleteMindmap,
      readOnly,
      setEditingNode,
      setSelection,
      updateMindmap,
    ],
  );

  const handleRemoveNodeOnly = useCallback(
    (mindmapId: string, nodeId: string) => {
      if (readOnly) return;
      const mm = mindmapById.get(mindmapId);
      if (!mm) return;
      const res = removeNodeKeepChildren(mm, nodeId);
      if (!res.nextSelectedId) return;
      updateMindmap(mindmapId, () => res.mindmap);
      setEditingNode(null);
      setSelection({ mindmapId, nodeId: res.nextSelectedId });
      focusNodeElement(res.nextSelectedId);
    },
    [focusNodeElement, mindmapById, readOnly, setEditingNode, setSelection, updateMindmap],
  );

  const handleCommitEdit = useCallback(
    (mindmapId: string, nodeId: string, text: string, then?: MindmapEditFollowUp) => {
      const mm = mindmapById.get(mindmapId);
      const node = mm?.nodes.find((n) => n.id === nodeId);
      if (!mm || !node) return;
      const committed = updateNodeText(mm, nodeId, text);
      updateMindmap(mindmapId, () => committed);
      // The new node is its own history step, so undoing it keeps the text just written.
      if (then === "sibling" || then === "child") {
        const res = then === "sibling" ? addSiblingNode(committed, nodeId) : addChildNode(committed, nodeId);
        updateMindmap(mindmapId, () => res.mindmap);
        setSelection({ mindmapId, nodeId: res.nodeId });
        setEditingNode(res.nodeId, "");
        return;
      }
      const nextId = then === "parent" ? node.parentId ?? nodeId : nodeId;
      setEditingNode(null);
      setSelection({ mindmapId, nodeId: nextId });
      focusNodeElement(nextId);
    },
    [focusNodeElement, mindmapById, setEditingNode, setSelection, updateMindmap],
  );

  const handleCopyMindmapMarkdown = useCallback(
    (mindmapId: string) => {
      const mm = mindmapById.get(mindmapId);
      if (!mm) return;
      const markdown = serializeNativeMindmapMarkdown(mm, (node) => {
        if (node.noteId) {
          const preview = resolveCardPreview?.(node.noteId);
          if (preview?.title?.trim()) return preview.title.trim();
        }
        return node.text;
      });
      if (onCopyMarkdown) {
        onCopyMarkdown(mindmapId, markdown);
      } else if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(markdown);
      }
    },
    [mindmapById, onCopyMarkdown, resolveCardPreview],
  );

  const handleExportMindmapSvg = useCallback(
    (mindmapId: string) => {
      const mm = mindmapById.get(mindmapId);
      if (!mm) return;
      const svg = renderSingleMindmapSvg(mm, { resolveCardPreview });
      onExportSvg?.(mindmapId, svg);
    },
    [mindmapById, onExportSvg, resolveCardPreview],
  );

  const handleCycleLayout = useCallback(
    (mindmapId: string) => {
      if (readOnly) return;
      const mm = mindmapById.get(mindmapId);
      if (!mm) return;
      const currentIdx = MINDMAP_LAYOUT_DIRECTIONS.indexOf(mm.layout);
      const nextLayout =
        MINDMAP_LAYOUT_DIRECTIONS[(currentIdx + 1) % MINDMAP_LAYOUT_DIRECTIONS.length]!;
      updateMindmap(mindmapId, (m) => setMindmapLayout(m, nextLayout));
    },
    [mindmapById, readOnly, updateMindmap],
  );

  const handlePasteMarkdown = useCallback(
    (mindmapId: string, targetNodeId: string, markdown: string) => {
      if (readOnly) return;
      const mm = mindmapById.get(mindmapId);
      if (!mm) return;
      const res = insertMarkdownBranches(mm, targetNodeId, markdown);
      if (res.insertedCount === 0) return;
      updateMindmap(mindmapId, () => res.mindmap);
      const firstId = res.insertedRootIds[0];
      if (firstId) {
        setSelection({ mindmapId, nodeId: firstId });
        focusNodeElement(firstId);
      }
    },
    [focusNodeElement, mindmapById, readOnly, setSelection, updateMindmap],
  );

  // Global pointer tracking for root drag, node reparent/reorder drag, and standalone pan.
  useEffect(() => {
    if (!dragState) return;

    const handlePointerMove = (event: PointerEvent) => {
      if (dragState.kind === "pan") {
        const zoom = Math.max(0.05, activeViewport.zoom);
        const dx = (event.clientX - dragState.startClientX) / zoom;
        const dy = (event.clientY - dragState.startClientY) / zoom;
        updateStandaloneViewport({
          ...activeViewport,
          scrollX: dragState.originScrollX + dx,
          scrollY: dragState.originScrollY + dy,
        });
        return;
      }

      const dist = Math.hypot(
        event.clientX - dragState.startClientX,
        event.clientY - dragState.startClientY,
      );
      const active = dragState.active || dist >= DRAG_THRESHOLD_PX;
      if (!active) return;

      if (dragState.kind === "root") {
        const zoom = Math.max(0.05, activeViewport.zoom);
        setDragState({
          ...dragState,
          active: true,
          deltaX: (event.clientX - dragState.startClientX) / zoom,
          deltaY: (event.clientY - dragState.startClientY) / zoom,
        });
        return;
      }

      const worldPoint = screenToWorld(event.clientX, event.clientY);
      const layout = layoutByMindmapId.get(dragState.mindmapId);
      const dropTarget = layout
        ? computeDropTarget({
            layout,
            draggedNodeId: dragState.nodeId,
            point: worldPoint,
            allowDetach: mode === "embedded" && Boolean(onDetachNodeToWhiteboard),
          })
        : null;

      setDragState({
        ...dragState,
        active: true,
        clientX: event.clientX,
        clientY: event.clientY,
        worldPoint,
        dropTarget,
      });
    };

    const handlePointerUp = () => {
      if (dragState.kind === "root" && dragState.active) {
        const nextX = Math.round(dragState.originX + dragState.deltaX);
        const nextY = Math.round(dragState.originY + dragState.deltaY);
        updateMindmap(dragState.mindmapId, (mm) => moveMindmapRoot(mm, nextX, nextY));
      } else if (dragState.kind === "node" && dragState.active && dragState.dropTarget) {
        const target = dragState.dropTarget;
        if (target.kind === "reparent") {
          updateMindmap(dragState.mindmapId, (mm) =>
            reparentNode(mm, dragState.nodeId, target.targetNodeId, {
              ...(target.side ? { side: target.side } : {}),
            }),
          );
        } else if (target.kind === "reorder") {
          updateMindmap(dragState.mindmapId, (mm) =>
            reorderSiblingNode(mm, dragState.nodeId, target.parentId, target.insertIndex, {
              ...(target.side ? { side: target.side } : {}),
            }),
          );
        } else if (target.kind === "detach" && onDetachNodeToWhiteboard) {
          const mm = mindmapById.get(dragState.mindmapId);
          const detachedNode = mm?.nodes.find((n) => n.id === dragState.nodeId);
          if (mm && detachedNode) {
            const del = deleteNodeSubtree(mm, dragState.nodeId);
            updateMindmap(dragState.mindmapId, () => del.mindmap);
            setSelection(null);
            onDetachNodeToWhiteboard({
              mindmapId: dragState.mindmapId,
              nodeId: dragState.nodeId,
              node: detachedNode,
              worldPoint: dragState.worldPoint,
            });
          }
        }
      }
      setDragState(null);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [
    activeViewport,
    dragState,
    layoutByMindmapId,
    mindmapById,
    mode,
    onDetachNodeToWhiteboard,
    screenToWorld,
    setSelection,
    updateMindmap,
    updateStandaloneViewport,
  ]);

  // A folded branch hides its descendants, so a selection inside it moves to the branch that hides it.
  useEffect(() => {
    if (!selection) return;
    const layout = layoutByMindmapId.get(selection.mindmapId);
    const mm = mindmapById.get(selection.mindmapId);
    if (!layout || !mm || !layout.hiddenIds.has(selection.nodeId)) return;
    const parentOf = new Map(mm.nodes.map((node) => [node.id, node.parentId]));
    let visibleId: string | null | undefined = parentOf.get(selection.nodeId);
    while (visibleId && layout.hiddenIds.has(visibleId)) visibleId = parentOf.get(visibleId);
    setEditingNode(null);
    setSelection(visibleId ? { mindmapId: selection.mindmapId, nodeId: visibleId } : null);
  }, [layoutByMindmapId, mindmapById, selection, setEditingNode, setSelection]);

  // Keyboard shortcuts & paste outline when a mindmap node is selected and not editing.
  useEffect(() => {
    if (!selection || editingNodeId) return;

    const isFocusedInsideMindmap = () => {
      if (mode === "standalone") return true;
      const active = document.activeElement;
      return Boolean(active && containerRef.current?.contains(active));
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (hasActiveOverlay() || isTextInputTarget(event.target)) return;
      if (!isFocusedInsideMindmap()) return;

      const mm = mindmapById.get(selection.mindmapId);
      const layout = layoutByMindmapId.get(selection.mindmapId);
      if (!mm || !layout) return;

      const mod = event.ctrlKey || event.metaKey;

      if (mod && event.key.toLowerCase() === "z") {
        if (event.shiftKey) {
          if (onRedo) {
            event.preventDefault();
            onRedo();
          }
        } else if (onUndo) {
          event.preventDefault();
          onUndo();
        }
        return;
      }

      if (mod && event.key.toLowerCase() === "y" && onRedo) {
        event.preventDefault();
        onRedo();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        setSelection(null);
        return;
      }

      if (
        event.key === "ArrowUp" ||
        event.key === "ArrowDown" ||
        event.key === "ArrowLeft" ||
        event.key === "ArrowRight"
      ) {
        event.preventDefault();
        const nextId = findNextNodeByArrow(layout, selection.nodeId, event.key);
        if (nextId) {
          setSelection({ mindmapId: selection.mindmapId, nodeId: nextId });
          focusNodeElement(nextId);
        }
        return;
      }

      // Selecting the parent is navigation: it never changes the hierarchy.
      if (event.key === "Tab" && event.shiftKey) {
        event.preventDefault();
        const parentId = mm.nodes.find((n) => n.id === selection.nodeId)?.parentId;
        if (parentId) {
          setSelection({ mindmapId: selection.mindmapId, nodeId: parentId });
          focusNodeElement(parentId);
        }
        return;
      }

      if (readOnly) return;

      if (event.key === "Tab") {
        event.preventDefault();
        handleAddChild(selection.mindmapId, selection.nodeId, true);
        return;
      }

      if (event.key === "Enter" && event.altKey && event.shiftKey) {
        event.preventDefault();
        updateMindmap(selection.mindmapId, (m) => toggleCollapseNode(m, selection.nodeId));
        return;
      }

      if (event.key === "Enter" && !mod && !event.altKey) {
        event.preventDefault();
        // A text node opens for writing first; a Card node has no inline text, so it gets a sibling.
        if (mm.nodes.find((n) => n.id === selection.nodeId)?.noteId) {
          handleAddSibling(selection.mindmapId, selection.nodeId, true);
        } else {
          setEditingNode(selection.nodeId);
        }
        return;
      }

      if (event.key === " " && !mod && !event.altKey) {
        event.preventDefault();
        updateMindmap(selection.mindmapId, (m) => toggleCollapseNode(m, selection.nodeId));
        return;
      }

      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        if (event.altKey) handleRemoveNodeOnly(selection.mindmapId, selection.nodeId);
        else handleDeleteNode(selection.mindmapId, selection.nodeId);
        return;
      }

      if (event.key === "F2") {
        const node = mm.nodes.find((n) => n.id === selection.nodeId);
        if (node && (!node.noteId || Boolean(renderCardBody))) {
          event.preventDefault();
          setEditingNode(selection.nodeId);
        }
        return;
      }

      // Direct typing starts inline editing on plain text nodes.
      if (
        !mod &&
        !event.altKey &&
        event.key.length === 1 &&
        event.key !== " "
      ) {
        const node = mm.nodes.find((n) => n.id === selection.nodeId);
        if (node && !node.noteId) {
          event.preventDefault();
          setEditingNode(selection.nodeId, event.key);
        }
      }
    };

    const handlePaste = (event: ClipboardEvent) => {
      if (readOnly || hasActiveOverlay() || isTextInputTarget(event.target)) return;
      if (!isFocusedInsideMindmap()) return;
      const text = event.clipboardData?.getData("text/plain") ?? "";
      if (!text.trim()) return;
      event.preventDefault();
      handlePasteMarkdown(selection.mindmapId, selection.nodeId, text);
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("paste", handlePaste);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("paste", handlePaste);
    };
  }, [
    editingNodeId,
    focusNodeElement,
    handleAddChild,
    handleAddSibling,
    handleDeleteNode,
    handlePasteMarkdown,
    handleRemoveNodeOnly,
    layoutByMindmapId,
    mindmapById,
    mode,
    onRedo,
    onUndo,
    readOnly,
    renderCardBody,
    selection,
    setEditingNode,
    setSelection,
    updateMindmap,
  ]);

  const handleStandaloneWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      if (mode !== "standalone") return;
      event.preventDefault();
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;

      if (event.ctrlKey || event.metaKey) {
        const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1;
        const nextZoom = clampZoom(activeViewport.zoom * factor);
        const pointerX = event.clientX - rect.left;
        const pointerY = event.clientY - rect.top;
        const worldX = pointerX / activeViewport.zoom - activeViewport.scrollX;
        const worldY = pointerY / activeViewport.zoom - activeViewport.scrollY;
        updateStandaloneViewport({
          zoom: nextZoom,
          scrollX: pointerX / nextZoom - worldX,
          scrollY: pointerY / nextZoom - worldY,
        });
      } else {
        const zoom = Math.max(0.05, activeViewport.zoom);
        updateStandaloneViewport({
          ...activeViewport,
          scrollX: activeViewport.scrollX - event.deltaX / zoom,
          scrollY: activeViewport.scrollY - event.deltaY / zoom,
        });
      }
    },
    [activeViewport, mode, updateStandaloneViewport],
  );

  const handleStandaloneBackgroundPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (mode !== "standalone") return;
      if (event.button !== 0 && event.button !== 1) return;
      setContextMenu(null);
      setSelection(null);
      setEditingNode(null);
      setDragState({
        kind: "pan",
        startClientX: event.clientX,
        startClientY: event.clientY,
        originScrollX: activeViewport.scrollX,
        originScrollY: activeViewport.scrollY,
      });
    },
    [activeViewport.scrollX, activeViewport.scrollY, mode, setEditingNode, setSelection],
  );

  const handleFitToView = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    updateStandaloneViewport(computeFitViewport(layouts, rect.width, rect.height));
  }, [layouts, updateStandaloneViewport]);

  const handleZoomStep = useCallback(
    (factor: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      const cx = (rect?.width ?? 800) / 2;
      const cy = (rect?.height ?? 600) / 2;
      const nextZoom = clampZoom(activeViewport.zoom * factor);
      const worldX = cx / activeViewport.zoom - activeViewport.scrollX;
      const worldY = cy / activeViewport.zoom - activeViewport.scrollY;
      updateStandaloneViewport({
        zoom: nextZoom,
        scrollX: cx / nextZoom - worldX,
        scrollY: cy / nextZoom - worldY,
      });
    },
    [activeViewport, updateStandaloneViewport],
  );

  const handleResetZoom = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();
    const cx = (rect?.width ?? 800) / 2;
    const cy = (rect?.height ?? 600) / 2;
    const worldX = cx / activeViewport.zoom - activeViewport.scrollX;
    const worldY = cy / activeViewport.zoom - activeViewport.scrollY;
    updateStandaloneViewport({
      zoom: 1,
      scrollX: cx - worldX,
      scrollY: cy - worldY,
    });
  }, [activeViewport, updateStandaloneViewport]);

  const contextMenuData = useMemo(() => {
    if (!contextMenu) return null;
    const mm = mindmapById.get(contextMenu.mindmapId);
    const layout = layoutByMindmapId.get(contextMenu.mindmapId);
    const node = mm?.nodes.find((n) => n.id === contextMenu.nodeId);
    if (!mm || !layout || !node) return null;
    const preview = node.noteId ? resolveCardPreview?.(node.noteId) : undefined;
    const hasChildren = (layout.childrenByParent.get(node.id)?.length ?? 0) > 0;
    return { mm, node, preview, hasChildren };
  }, [contextMenu, layoutByMindmapId, mindmapById, resolveCardPreview]);

  const worldTransform = `translate(${activeViewport.scrollX * activeViewport.zoom}px, ${activeViewport.scrollY * activeViewport.zoom}px) scale(${activeViewport.zoom})`;

  return (
    <div
      ref={containerRef}
      data-mindmap-canvas-mode={mode}
      className={cn(
        mode === "embedded"
          ? "pointer-events-none absolute inset-0 z-[var(--z-canvas-overlay)] overflow-hidden"
          : "relative h-full w-full select-none overflow-hidden bg-canvas",
        mode === "standalone" && dragState?.kind === "pan" && "cursor-grabbing",
        mode === "standalone" && !dragState && "cursor-grab",
        className,
      )}
      style={
        mode === "standalone"
          ? {
              backgroundImage:
                "radial-gradient(circle, var(--line) 1px, transparent 1px)",
              backgroundSize: `${Math.max(12, Math.round(24 * activeViewport.zoom))}px ${Math.max(12, Math.round(24 * activeViewport.zoom))}px`,
              backgroundPosition: `${Math.round(activeViewport.scrollX * activeViewport.zoom)}px ${Math.round(activeViewport.scrollY * activeViewport.zoom)}px`,
            }
          : undefined
      }
      onWheel={handleStandaloneWheel}
      onPointerDown={handleStandaloneBackgroundPointerDown}
    >
      {/* World-space transformed stage */}
      <div
        className="pointer-events-none absolute top-0 left-0 origin-top-left"
        style={{ transform: worldTransform }}
      >
        {/* Whole-mindmap marquee / Select-All bounding boxes */}
        {selectedMindmapIds && selectedMindmapIds.size > 0 && layouts.map((layout) => (
          selectedMindmapIds.has(layout.mindmapId) ? (
            <div
              key={`sel-${layout.mindmapId}`}
              aria-hidden="true"
              data-mindmap-selected-box={layout.mindmapId}
              className="pointer-events-none absolute rounded-xl border border-accent bg-accent/5"
              style={{
                left: layout.bounds.minX - 10,
                top: layout.bounds.minY - 10,
                width: layout.bounds.width + 20,
                height: layout.bounds.height + 20,
              }}
            />
          ) : null
        ))}

        {/* Crisp SVG edges & reorder insertion lines */}
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 overflow-visible"
          width="1"
          height="1"
        >
          {layouts.map((layout) => (
            <g key={layout.mindmapId} data-mindmap-edges={layout.mindmapId}>
              {layout.edges.map((edge) => (
                <path
                  key={edge.id}
                  d={edge.path}
                  fill="none"
                  stroke={edge.color}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
            </g>
          ))}

          {/* Live sibling reorder indicator line */}
          {dragState?.kind === "node" &&
            dragState.active &&
            dragState.dropTarget?.kind === "reorder" && (
              <g data-mindmap-reorder-indicator="true">
                <line
                  x1={dragState.dropTarget.indicatorLine.x1}
                  y1={dragState.dropTarget.indicatorLine.y1}
                  x2={dragState.dropTarget.indicatorLine.x2}
                  y2={dragState.dropTarget.indicatorLine.y2}
                  stroke="var(--accent)"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                />
                <circle
                  cx={dragState.dropTarget.indicatorLine.x1}
                  cy={dragState.dropTarget.indicatorLine.y1}
                  r={3.5}
                  fill="var(--accent)"
                />
                <circle
                  cx={dragState.dropTarget.indicatorLine.x2}
                  cy={dragState.dropTarget.indicatorLine.y2}
                  r={3.5}
                  fill="var(--accent)"
                />
              </g>
            )}
        </svg>

        {/* Interactive mindmap nodes */}
        {layouts.map((layout) => {
          const mm = mindmapById.get(layout.mindmapId);
          if (!mm) return null;

          return layout.nodes.map((nodeLayout) => {
            const { node } = nodeLayout;
            const isSelected =
              selection?.mindmapId === layout.mindmapId && selection.nodeId === node.id;
            const isEditing = editingNodeId === node.id && !readOnly;
            const isDraggingThis =
              dragState?.kind === "node" &&
              dragState.active &&
              dragState.mindmapId === layout.mindmapId &&
              dragState.nodeId === node.id;
            const isInternalDropTarget =
              dragState?.kind === "node" &&
              dragState.active &&
              dragState.mindmapId === layout.mindmapId &&
              dragState.dropTarget?.kind === "reparent" &&
              dragState.dropTarget.targetNodeId === node.id;
            const isExternalDropTarget =
              externalDropTarget?.mindmapId === layout.mindmapId &&
              externalDropTarget.nodeId === node.id;

            const hasChildren = (layout.childrenByParent.get(node.id)?.length ?? 0) > 0;
            const collapsedCount = layout.collapsedCountById.get(node.id) ?? 0;
            const cardPreview = node.noteId ? resolveCardPreview?.(node.noteId) : undefined;

            const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
              event.stopPropagation();
              if (event.button !== 0) return;
              setContextMenu(null);
              if (isEditing) return;
              if (editingNodeId && editingNodeId !== node.id) {
                setEditingNode(null);
              }
              setSelection({ mindmapId: layout.mindmapId, nodeId: node.id });
              focusNodeElement(node.id);
              if (readOnly) return;

              if (node.id === mm.rootId) {
                setDragState({
                  kind: "root",
                  mindmapId: layout.mindmapId,
                  startClientX: event.clientX,
                  startClientY: event.clientY,
                  originX: mm.x,
                  originY: mm.y,
                  deltaX: 0,
                  deltaY: 0,
                  active: false,
                });
              } else {
                const label = cardPreview?.title?.trim() || node.text.trim() || "Topic";
                setDragState({
                  kind: "node",
                  mindmapId: layout.mindmapId,
                  nodeId: node.id,
                  label,
                  startClientX: event.clientX,
                  startClientY: event.clientY,
                  clientX: event.clientX,
                  clientY: event.clientY,
                  worldPoint: screenToWorld(event.clientX, event.clientY),
                  dropTarget: null,
                  active: false,
                });
              }
            };

            const handleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
              event.stopPropagation();
              if (node.noteId) {
                if (!readOnly && renderCardBody) {
                  setSelection({ mindmapId: layout.mindmapId, nodeId: node.id });
                  setEditingNode(node.id, null, {
                    clientX: event.clientX,
                    clientY: event.clientY,
                  });
                } else {
                  onOpenCard?.(node.noteId);
                }
                return;
              }
              if (!readOnly) {
                setSelection({ mindmapId: layout.mindmapId, nodeId: node.id });
                setEditingNode(node.id);
              }
            };

            const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
              event.preventDefault();
              event.stopPropagation();
              setSelection({ mindmapId: layout.mindmapId, nodeId: node.id });
              setContextMenu({
                mindmapId: layout.mindmapId,
                nodeId: node.id,
                anchor: {
                  top: event.clientY,
                  bottom: event.clientY,
                  left: event.clientX,
                },
              });
            };

            return (
              <NativeMindmapNodeView
                key={`${layout.mindmapId}:${node.id}`}
                mindmapId={layout.mindmapId}
                layoutDirection={mm.layout}
                nodeLayout={nodeLayout}
                hasChildren={hasChildren}
                collapsedCount={collapsedCount}
                cardPreview={cardPreview}
                renderCardBody={renderCardBody}
                isSelected={isSelected}
                isEditing={isEditing}
                initialEditText={isEditing ? initialEditText : null}
                editActivationPoint={isEditing ? editActivationPoint : null}
                isDragging={isDraggingThis}
                isDropTarget={isInternalDropTarget || isExternalDropTarget}
                readOnly={readOnly}
                onMeasure={(nodeId, size) => handleMeasureNode(layout.mindmapId, nodeId, size)}
                onPointerDown={handlePointerDown}
                onDoubleClick={handleDoubleClick}
                onContextMenu={handleContextMenu}
                onCommitEdit={(nextText, then) => handleCommitEdit(layout.mindmapId, node.id, nextText, then)}
                onCancelEdit={() => {
                  setEditingNode(null);
                  focusNodeElement(node.id);
                }}
                onPasteMarkdownOutline={(md) => handlePasteMarkdown(layout.mindmapId, node.id, md)}
                onAddChild={() => handleAddChild(layout.mindmapId, node.id, true)}
                onToggleCollapse={() =>
                  updateMindmap(layout.mindmapId, (m) => toggleCollapseNode(m, node.id))
                }
                onCycleLayout={() => handleCycleLayout(layout.mindmapId)}
                onCopyMarkdown={() => handleCopyMindmapMarkdown(layout.mindmapId)}
                onOpenCard={onOpenCard}
                onLocateCardInPdf={onLocateCardInPdf}
              />
            );
          });
        })}
      </div>

      {/* Floating drag ghost pill for non-root node dragging */}
      {dragState?.kind === "node" && dragState.active && (
        <div
          className="pointer-events-none fixed z-[var(--z-popover)] flex items-center gap-1.5 rounded-lg border border-accent bg-surface px-2.5 py-1 text-xs font-medium text-ink"
          style={{ left: dragState.clientX + 12, top: dragState.clientY + 12 }}
        >
          <span className="max-w-44 truncate">{dragState.label}</span>
          {dragState.dropTarget?.kind === "detach" && (
            <span className="rounded bg-tint px-1.5 py-0.5 text-2xs font-medium text-accent">
              Detach to Whiteboard
            </span>
          )}
          {dragState.dropTarget?.kind === "reparent" && dragState.dropTarget.side && (
            <span className="rounded bg-tint px-1.5 py-0.5 text-2xs font-medium text-accent">
              {dragState.dropTarget.side === "left" ? "Left side" : "Right side"}
            </span>
          )}
        </div>
      )}

      {/* Standalone mode compact bottom-right zoom pill */}
      {mode === "standalone" && showViewportControls && (
        <div
          className="pointer-events-auto absolute right-3 bottom-3 z-[var(--z-canvas-chrome)] flex items-center gap-0.5 rounded-lg border border-line bg-surface p-0.5 text-xs text-ink"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            title="Zoom out"
            aria-label="Zoom out"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
            onClick={() => handleZoomStep(1 / 1.15)}
          >
            <Minus className="size-3.5" />
          </button>
          <button
            type="button"
            title="Reset zoom to 100%"
            aria-label="Reset zoom"
            className="inline-flex h-6 min-w-11 items-center justify-center rounded-md px-1.5 text-xs font-medium text-ink transition-colors hover:bg-tint"
            onClick={handleResetZoom}
          >
            {Math.round(activeViewport.zoom * 100)}%
          </button>
          <button
            type="button"
            title="Zoom in"
            aria-label="Zoom in"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
            onClick={() => handleZoomStep(1.15)}
          >
            <Plus className="size-3.5" />
          </button>
          <div className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
          <button
            type="button"
            title="Fit mindmap to view"
            aria-label="Fit mindmap to view"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
            onClick={handleFitToView}
          >
            <Scan className="size-3.5" />
          </button>
        </div>
      )}

      {/* Node right-click context menu */}
      {contextMenu && contextMenuData && !readOnly && (
        <NativeMindmapContextMenu
          anchor={contextMenu.anchor}
          isRoot={contextMenuData.node.id === contextMenuData.mm.rootId}
          hasChildren={contextMenuData.hasChildren}
          collapsed={Boolean(contextMenuData.node.collapsed)}
          branchColor={contextMenuData.node.branchColor}
          layout={contextMenuData.mm.layout}
          edgeStyle={contextMenuData.mm.edgeStyle}
          isLinkedCard={Boolean(contextMenuData.node.noteId)}
          hasSourceLocation={Boolean(contextMenuData.preview?.sourceLocationLabel)}
          onClose={() => setContextMenu(null)}
          onEditText={() => setEditingNode(contextMenuData.node.id)}
          onAddChild={() => handleAddChild(contextMenuData.mm.id, contextMenuData.node.id, true)}
          onAddSibling={() => handleAddSibling(contextMenuData.mm.id, contextMenuData.node.id, true)}
          onToggleCollapse={() =>
            updateMindmap(contextMenuData.mm.id, (m) =>
              toggleCollapseNode(m, contextMenuData.node.id),
            )
          }
          onSelectBranchColor={(tone) =>
            updateMindmap(contextMenuData.mm.id, (m) =>
              setNodeBranchColor(m, contextMenuData.node.id, tone === "default" ? undefined : tone),
            )
          }
          onSelectLayout={(nextLayout: MindmapLayoutDirection) =>
            updateMindmap(contextMenuData.mm.id, (m) => setMindmapLayout(m, nextLayout))
          }
          onSelectEdgeStyle={(nextEdge: MindmapEdgeStyle) =>
            updateMindmap(contextMenuData.mm.id, (m) => setMindmapEdgeStyle(m, nextEdge))
          }
          onCopyMarkdown={() => handleCopyMindmapMarkdown(contextMenuData.mm.id)}
          onExportSvg={onExportSvg ? () => handleExportMindmapSvg(contextMenuData.mm.id) : undefined}
          onOpenCard={
            contextMenuData.node.noteId && onOpenCard
              ? () => onOpenCard(contextMenuData.node.noteId!)
              : undefined
          }
          onLocateCardInPdf={
            contextMenuData.node.noteId && onLocateCardInPdf
              ? () => onLocateCardInPdf(contextMenuData.node.noteId!)
              : undefined
          }
          onUnlinkCard={
            contextMenuData.node.noteId
              ? () =>
                  updateMindmap(contextMenuData.mm.id, (m) =>
                    unlinkCardFromNode(m, contextMenuData.node.id, {
                      fallbackText: contextMenuData.preview?.title || "Topic",
                    }),
                  )
              : undefined
          }
          onTurnIntoCard={
            !contextMenuData.node.noteId && onTurnNodeIntoCard
              ? () =>
                  onTurnNodeIntoCard(
                    contextMenuData.mm.id,
                    contextMenuData.node.id,
                    contextMenuData.node.text,
                  )
              : undefined
          }
          onDetachToWhiteboard={
            contextMenuData.node.id !== contextMenuData.mm.rootId && onDetachNodeToWhiteboard
              ? () => {
                  const nodeLayout = layoutByMindmapId
                    .get(contextMenuData.mm.id)
                    ?.nodeById.get(contextMenuData.node.id);
                  const del = deleteNodeSubtree(contextMenuData.mm, contextMenuData.node.id);
                  updateMindmap(contextMenuData.mm.id, () => del.mindmap);
                  setSelection(null);
                  onDetachNodeToWhiteboard({
                    mindmapId: contextMenuData.mm.id,
                    nodeId: contextMenuData.node.id,
                    node: contextMenuData.node,
                    worldPoint: {
                      x: nodeLayout?.x ?? contextMenuData.mm.x + 120,
                      y: nodeLayout?.y ?? contextMenuData.mm.y,
                    },
                  });
                }
              : undefined
          }
          onDelete={() => handleDeleteNode(contextMenuData.mm.id, contextMenuData.node.id)}
          onDeleteNodeOnly={
            contextMenuData.node.id !== contextMenuData.mm.rootId
              ? () => handleRemoveNodeOnly(contextMenuData.mm.id, contextMenuData.node.id)
              : undefined
          }
        />
      )}
    </div>
  );
}
