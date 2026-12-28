import { ArrowUpRight, CornerUpRight, ExternalLink, MoreHorizontal, Trash2 } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link } from "@tanstack/react-router";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { classifyWorkspaceTileKind, readCanvasWorkspaceShortcut } from "../../../../entities/workspace-shortcut";
import type { ExternalStore } from "../../../../shared/lib/store";
import { Input, WorkspaceEntityIcon, cn } from "../../../../shared/ui";
import { MenuActionRow, MenuDivider, MenuSectionHeader } from "../../selection/ContextMenuPrimitives";
import {
  elementIntersectsViewport,
  shouldRecomputeViewportCull,
  worldLayerTransform,
} from "../note-card/model/note-card-layout";

type ShortcutViewport = { scrollX: number; scrollY: number; zoom: number };
const DEFAULT_SHORTCUT_VIEWPORT: ShortcutViewport = { scrollX: 0, scrollY: 0, zoom: 1 };
const SHORTCUT_CULL_THRESHOLD = 100;

export type WorkspaceShortcutTileDetail = {
  workspace: {
    id: string;
    title: string;
    updatedAt?: string;
    childCount: number;
    hasCanvas?: boolean;
  };
  subWorkspaces: ReadonlyArray<{ id: string; title: string }>;
  notes: ReadonlyArray<{ id: string; label: string }>;
  editing?: boolean;
  editingTitle?: string;
  editLoading?: boolean;
  onEditingTitleChange?: (value: string) => void;
  onCommitTitle?: () => void;
  onCancelTitle?: () => void;
};

function shortcutWorldFrameStyle(element: OrderedExcalidrawElement): CSSProperties {
  const angle = element.angle ?? 0;
  const halfWidth = element.width / 2;
  const halfHeight = element.height / 2;
  const rotation = angle
    ? ` translate(${halfWidth}px, ${halfHeight}px) rotate(${angle}rad) translate(${-halfWidth}px, ${-halfHeight}px)`
    : "";
  return {
    left: 0,
    top: 0,
    width: element.width,
    height: element.height,
    transform: `translate3d(${element.x}px, ${element.y}px, 0)${rotation}`,
    transformOrigin: "0 0",
    contain: "layout style",
  };
}

export const CanvasWorkspaceShortcutLayer = memo(function CanvasWorkspaceShortcutLayer({
  elements,
  viewport,
  viewportStore,
  workspaceTitles,
  workspaceParents,
  currentWorkspaceId,
  workspaceTileDetails,
  subWhiteboardView = "list",
  largeTextAtSmallZoom = false,
  selectedElementId = null,
  onOpenWorkspace,
  onOpenShortcutMenu,
  onRemoveMissing,
}: {
  elements: readonly OrderedExcalidrawElement[];
  viewport?: ShortcutViewport;
  viewportStore?: ExternalStore<ShortcutViewport>;
  workspaceTitles: ReadonlyMap<string, string>;
  workspaceParents?: ReadonlyMap<string, string | null>;
  currentWorkspaceId?: string;
  workspaceTileDetails?: ReadonlyMap<string, WorkspaceShortcutTileDetail>;
  subWhiteboardView?: "list" | "preview";
  largeTextAtSmallZoom?: boolean;
  selectedElementId?: string | null;
  onOpenWorkspace: (workspaceId: string, options?: { background?: boolean }) => void;
  onOpenShortcutMenu?: (elementId: string, point: { x: number; y: number }) => void;
  onRemoveMissing?: (elementId: string) => void;
}) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const [layerSize, setLayerSize] = useState({ width: 0, height: 0 });
  const liveViewport = viewportStore ? viewportStore.getSnapshot() : (viewport ?? DEFAULT_SHORTCUT_VIEWPORT);
  const [cullViewport, setCullViewport] = useState<ShortcutViewport>(liveViewport);
  const cullViewportRef = useRef<ShortcutViewport>(cullViewport);
  cullViewportRef.current = cullViewport;

  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const nextWidth = layer.clientWidth;
      const nextHeight = layer.clientHeight;
      setLayerSize((prev) => (prev.width === nextWidth && prev.height === nextHeight ? prev : { width: nextWidth, height: nextHeight }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layer);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!viewportStore) return undefined;
    const syncViewport = () => {
      const next = viewportStore.getSnapshot();
      if (worldRef.current) {
        worldRef.current.style.transform = worldLayerTransform(next);
      }
      if (shouldRecomputeViewportCull(cullViewportRef.current, next)) {
        cullViewportRef.current = next;
        setCullViewport(next);
      }
    };
    syncViewport();
    return viewportStore.subscribe(syncViewport);
  }, [viewportStore]);

  useEffect(() => {
    if (viewportStore || !viewport) return;
    if (worldRef.current) {
      worldRef.current.style.transform = worldLayerTransform(viewport);
    }
    if (shouldRecomputeViewportCull(cullViewportRef.current, viewport)) {
      cullViewportRef.current = viewport;
      setCullViewport(viewport);
    }
  }, [viewport, viewportStore]);

  const shortcuts = useMemo(() => elements.flatMap((element) => {
    const reference = readCanvasWorkspaceShortcut(element);
    return reference ? [{ element, reference }] : [];
  }), [elements]);

  const visibleShortcuts = useMemo(() => {
    if (shortcuts.length <= SHORTCUT_CULL_THRESHOLD || layerSize.width <= 0 || layerSize.height <= 0) {
      return shortcuts;
    }
    return shortcuts.filter(({ element, reference }) => {
      if (selectedElementId === element.id || workspaceTileDetails?.get(reference.targetWorkspaceId)?.editing) {
        return true;
      }
      return elementIntersectsViewport({
        x: element.x,
        y: element.y,
        width: element.width,
        height: element.height,
        angle: element.angle,
        zoom: cullViewport.zoom,
        scrollX: cullViewport.scrollX,
        scrollY: cullViewport.scrollY,
        viewportWidth: layerSize.width,
        viewportHeight: layerSize.height,
      });
    });
  }, [
    cullViewport.scrollX,
    cullViewport.scrollY,
    cullViewport.zoom,
    layerSize.height,
    layerSize.width,
    selectedElementId,
    shortcuts,
    workspaceTileDetails,
  ]);

  if (shortcuts.length === 0) return null;

  return (
    <div ref={layerRef} className="pointer-events-none absolute inset-0 z-[var(--z-canvas-shortcut)] overflow-visible" aria-label="Workspace shortcuts">
      <div
        ref={worldRef}
        className="pointer-events-none absolute inset-0 origin-top-left will-change-transform"
        style={{ transform: worldLayerTransform(liveViewport) }}
      >
        {visibleShortcuts.map(({ element, reference }) => {
          const detail = workspaceTileDetails?.get(reference.targetWorkspaceId);
          const title = detail?.workspace.title ?? workspaceTitles.get(reference.targetWorkspaceId);
          const isAvailable = typeof title === "string";
          const isSelected = selectedElementId === element.id;
          const style = shortcutWorldFrameStyle(element);
          const tileKind = classifyWorkspaceTileKind(reference.targetWorkspaceId, currentWorkspaceId, workspaceParents);
          const isSubBoard = tileKind === "subboard";
          // The Map has no current whiteboard; on a whiteboard the detailed tile is a sub-board.
          const onWhiteboard = currentWorkspaceId !== undefined;

        if (detail) {
          // Default sub-board tiles are 112px tall: header plus one row of items still fits.
          const compactTile = element.height < 72;
          const visibleSubs = detail.subWorkspaces;
          return (
            <article
              key={element.id}
              data-workspace-shortcut-element={element.id}
              data-target-workspace-id={reference.targetWorkspaceId}
              data-map-workspace-tile={onWhiteboard ? undefined : detail.workspace.id}
              data-workspace-tile-kind={onWhiteboard ? tileKind : undefined}
              aria-label={onWhiteboard ? `${isSubBoard ? "Sub-board" : "Shortcut"} ${detail.workspace.title}` : undefined}
              style={style}
              className={cn(
                "pointer-events-none absolute flex select-none flex-col overflow-hidden rounded-lg border bg-sidebar/75 text-ink transition-colors",
                isSelected ? "border-accent/80 ring-2 ring-accent/20" : "border-line/80",
              )}
            >
              <header className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2.5 pb-1.5">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <WorkspaceEntityIcon size={14} className="shrink-0 text-accent" />
                  {detail.editing ? (
                    <Input
                      autoFocus
                      className="pointer-events-auto min-h-0 h-6 w-full rounded-md border-accent bg-surface px-1.5 py-0.5 text-nav font-semibold text-ink"
                      aria-label="Workspace title"
                      value={detail.editingTitle ?? ""}
                      disabled={detail.editLoading}
                      onPointerDown={(event) => event.stopPropagation()}
                      onDoubleClick={(event) => event.stopPropagation()}
                      onChange={(event) => detail.onEditingTitleChange?.(event.target.value)}
                      onBlur={() => detail.onCommitTitle?.()}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Enter") { event.preventDefault(); detail.onCommitTitle?.(); }
                        if (event.key === "Escape") { event.preventDefault(); detail.onCancelTitle?.(); }
                      }}
                    />
                  ) : (
                    <strong
                      className="truncate text-nav font-semibold leading-tight text-ink"
                      style={
                        largeTextAtSmallZoom && cullViewport.zoom < 0.65
                          ? { fontSize: `${Math.min(24, Math.round(13 / Math.max(0.25, cullViewport.zoom)))}px` }
                          : undefined
                      }
                    >
                      {detail.workspace.title}
                    </strong>
                  )}
                </div>
                {!detail.editing && (
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Link
                      to="/workspaces/$workspaceId"
                      params={{ workspaceId: detail.workspace.id }}
                      search={{ noteId: undefined }}
                      aria-label={`Open ${detail.workspace.title}`}
                      title={`Open ${detail.workspace.title}`}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        const background = event.ctrlKey || event.metaKey || event.altKey;
                        // On a whiteboard, opening goes through the tab history like the plain sub-board tile.
                        if (background || onWhiteboard) {
                          event.preventDefault();
                          onOpenWorkspace(detail.workspace.id, { background });
                        }
                      }}
                      className="pointer-events-auto grid size-5 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-surface hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </Link>
                    {onOpenShortcutMenu && (
                      <button
                        type="button"
                        aria-label={`More actions for ${detail.workspace.title}`}
                        title="More actions"
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          const rect = event.currentTarget.getBoundingClientRect();
                          onOpenShortcutMenu(element.id, { x: rect.left, y: rect.bottom + 4 });
                        }}
                        className="pointer-events-auto grid size-5 place-items-center rounded-md text-muted transition-colors hover:bg-surface hover:text-accent"
                      >
                        <MoreHorizontal size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}
              </header>

              {!compactTile && (
                <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-2.5 no-scrollbar">
                  {visibleSubs.length > 0 ? (
                    subWhiteboardView === "preview" ? (
                      <div className="grid grid-cols-2 gap-1.5">
                        {visibleSubs.map((sub) => (
                          <Link
                            key={`sub-${sub.id}`}
                            to="/workspaces/$workspaceId"
                            params={{ workspaceId: sub.id }}
                            search={{ noteId: undefined }}
                            title={sub.title}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => event.stopPropagation()}
                            className="pointer-events-auto flex min-w-0 items-center gap-1.5 rounded-md border border-line/70 bg-surface p-1.5 text-xs font-medium text-ink transition-colors hover:border-accent/50 hover:text-accent"
                          >
                            <WorkspaceEntityIcon size={11} className="shrink-0 text-accent/80" />
                            <span className="truncate">{sub.title}</span>
                          </Link>
                        ))}
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1">
                        {visibleSubs.map((sub) => (
                          <Link
                            key={`sub-${sub.id}`}
                            to="/workspaces/$workspaceId"
                            params={{ workspaceId: sub.id }}
                            search={{ noteId: undefined }}
                            title={sub.title}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => event.stopPropagation()}
                            className="pointer-events-auto flex min-w-0 items-center gap-1.5 rounded-md border border-line/70 bg-surface px-2 py-1 text-xs font-medium text-ink transition-colors hover:border-accent/50 hover:text-accent"
                          >
                            <WorkspaceEntityIcon size={11} className="shrink-0 text-accent/80" />
                            <span className="truncate">{sub.title}</span>
                          </Link>
                        ))}
                      </div>
                    )
                  ) : (
                    <div className="flex flex-1 items-center justify-center px-2 text-center text-xs text-muted/75">
                      No sub-boards
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        }

        return (
          <div
            key={element.id}
            data-workspace-shortcut-element={element.id}
            data-target-workspace-id={reference.targetWorkspaceId}
            data-workspace-tile-kind={tileKind}
            aria-label={isAvailable ? `Open ${isSubBoard ? "sub-board" : "shortcut"} ${title}` : "Unavailable workspace"}
            style={style}
            className={cn(
              "pointer-events-none absolute flex select-none flex-col justify-between overflow-hidden rounded-lg border text-ink outline-none",
              isSubBoard ? "bg-surface" : "bg-surface/95",
              isSelected
                ? "border-accent/70 ring-2 ring-accent/15"
                : isSubBoard ? "border-accent/35" : "border-line/80",
            )}
          >
            <div
              className={cn(
                "flex items-center justify-between gap-2 border-b px-3.5 py-2 text-xs font-medium",
                isSubBoard
                  ? "border-accent/20 bg-tint/70 text-accent"
                  : "border-line/60 bg-sidebar/55 text-muted",
              )}
            >
              <span className="inline-flex items-center gap-1.5">
                {isSubBoard
                  ? <WorkspaceEntityIcon size={13} className="text-accent" />
                  : <CornerUpRight size={13} className="text-muted" aria-hidden="true" />}
                <span>{isSubBoard ? "Sub-board" : "Shortcut"}</span>
              </span>
              <div className="flex items-center gap-0.5">
                {isAvailable && (
                  <button
                    type="button"
                    aria-label={`Open workspace ${title}`}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenWorkspace(reference.targetWorkspaceId, {
                        background: event.ctrlKey || event.metaKey || event.altKey,
                      });
                    }}
                    className="pointer-events-auto grid size-5 place-items-center rounded text-muted hover:bg-tint hover:text-accent"
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
                {onOpenShortcutMenu && (
                  <button
                    type="button"
                    aria-label={`More actions for ${title ?? "workspace shortcut"}`}
                    title="More actions"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      const rect = event.currentTarget.getBoundingClientRect();
                      onOpenShortcutMenu(element.id, { x: rect.left, y: rect.bottom + 4 });
                    }}
                    className="pointer-events-auto grid size-5 place-items-center rounded text-muted hover:bg-tint hover:text-accent"
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-1 items-center px-3.5 py-2.5">
              {isAvailable ? (
                <div className="line-clamp-2 text-base font-medium leading-snug text-ink">
                  {title}
                </div>
              ) : (
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-nav font-medium text-danger">Unavailable workspace</span>
                  <button
                    type="button"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      onRemoveMissing?.(element.id);
                    }}
                    className="pointer-events-auto rounded-md border border-line px-2 py-0.5 text-sm text-danger hover:bg-tint"
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })}
      </div>
    </div>
  );
});

export function WorkspaceShortcutContextMenu({
  title,
  isSubBoard = false,
  available = true,
  onOpen,
  onOpenInBackground,
  onRemove,
  onClose,
}: {
  title?: string;
  isSubBoard?: boolean;
  available?: boolean;
  onOpen: () => void;
  onOpenInBackground: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <div className="px-1.5 pt-1 pb-1">
        <MenuSectionHeader title={title ? `${isSubBoard ? "Sub-board" : "Shortcut"} · ${title}` : "Workspace shortcut"} />
      </div>
      {available && (
        <>
          <MenuActionRow
            icon={<ArrowUpRight className="size-3.5" />}
            label="Open"
            onClick={() => {
              onClose();
              onOpen();
            }}
          />
          <MenuActionRow
            icon={<ExternalLink className="size-3.5" />}
            label="Open in Background Tab"
            onClick={() => {
              onClose();
              onOpenInBackground();
            }}
          />
          <MenuDivider />
        </>
      )}
      <MenuActionRow
        icon={<Trash2 className="size-3.5 text-danger" />}
        label="Remove from Canvas"
        shortcut="Del"
        danger
        onClick={() => {
          onClose();
          onRemove();
        }}
      />
    </>
  );
}
