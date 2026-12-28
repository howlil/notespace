import {
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  CornerLeftUp,
  Download,
  ExternalLink,
  FilePlus2,
  GitBranch,
  LocateFixed,
  PanelRightOpen,
  Pencil,
  Plus,
  StickyNote,
  Trash2,
  Unlink,
} from "lucide-react";
import { useEffect, useRef } from "react";
import {
  FloatingRectPortal,
  MenuDivider,
  MenuItem,
  SectionLabel,
  cn,
  menuSegmentedBtnClass,
  type FloatingAnchorRect,
} from "../../shared/ui";
import {
  MINDMAP_BRANCH_PALETTE,
  MINDMAP_EDGE_STYLES,
  MINDMAP_LAYOUT_DIRECTIONS,
  type MindmapEdgeStyle,
  type MindmapLayoutDirection,
} from "./model/mindmap-types";

export type NativeMindmapContextMenuProps = {
  anchor: FloatingAnchorRect;
  isRoot: boolean;
  hasChildren: boolean;
  collapsed: boolean;
  branchColor?: string;
  layout: MindmapLayoutDirection;
  edgeStyle: MindmapEdgeStyle;
  isLinkedCard: boolean;
  hasHiddenNote?: boolean;
  hasSourceLocation: boolean;
  onClose: () => void;
  onEditText: () => void;
  onAddChild: () => void;
  onAddSibling: () => void;
  onAddSiblingBefore?: () => void;
  onInsertParent?: () => void;
  onInsertBeforeChildren?: () => void;
  onOpenHiddenNote?: () => void;
  onToggleCollapse: () => void;
  onSelectBranchColor: (tone: string) => void;
  onSelectLayout: (layout: MindmapLayoutDirection) => void;
  onSelectEdgeStyle: (edgeStyle: MindmapEdgeStyle) => void;
  onCopyMarkdown: () => void;
  onExportSvg?: () => void;
  onOpenCard?: () => void;
  onLocateCardInPdf?: () => void;
  onUnlinkCard?: () => void;
  onTurnIntoCard?: () => void;
  onDetachToWhiteboard?: () => void;
  onDelete: () => void;
  onDeleteNodeOnly?: () => void;
};

const LAYOUT_SHORT_LABELS: Record<MindmapLayoutDirection, string> = {
  right: "Right",
  balanced: "Balanced",
  left: "Left",
  down: "Down",
};

const EDGE_LABELS: Record<MindmapEdgeStyle, string> = {
  bezier: "Curve",
  elbow: "Elbow",
};

export function NativeMindmapContextMenu({
  anchor,
  isRoot,
  hasChildren,
  collapsed,
  branchColor,
  layout,
  edgeStyle,
  isLinkedCard,
  hasHiddenNote = false,
  hasSourceLocation,
  onClose,
  onEditText,
  onAddChild,
  onAddSibling,
  onAddSiblingBefore,
  onInsertParent,
  onInsertBeforeChildren,
  onOpenHiddenNote,
  onToggleCollapse,
  onSelectBranchColor,
  onSelectLayout,
  onSelectEdgeStyle,
  onCopyMarkdown,
  onExportSvg,
  onOpenCard,
  onLocateCardInPdf,
  onUnlinkCard,
  onTurnIntoCard,
  onDetachToWhiteboard,
  onDelete,
  onDeleteNodeOnly,
}: NativeMindmapContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose]);

  return (
    <FloatingRectPortal
      rect={anchor}
      width={276}
      height={520}
      placement="below"
      gap={4}
      role="menu"
      ariaLabel={isRoot ? "Mindmap root actions" : "Mindmap node actions"}
      className="z-[var(--z-context-menu)] w-[276px] overflow-hidden rounded-xl border border-line bg-surface p-1.5 text-ink"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div ref={menuRef} className="grid min-w-0 gap-0.5">
        {/* Branch color palette */}
        <div className="grid gap-1.5 px-1.5 pt-0.5 pb-1.5">
          <SectionLabel title={isRoot ? "Mindmap root" : "Branch color"} />
          <div className="flex items-center justify-between gap-1" role="group" aria-label="Branch color">
            {MINDMAP_BRANCH_PALETTE.map((entry) => {
              const active = (branchColor ?? "default") === entry.tone || branchColor === entry.stroke;
              return (
                <button
                  key={entry.tone}
                  type="button"
                  title={entry.label}
                  aria-label={`Branch color ${entry.label}`}
                  aria-pressed={active}
                  style={{ backgroundColor: entry.stroke }}
                  className={cn(
                    "size-5 shrink-0 rounded-full border border-line transition-transform hover:scale-105",
                    active && "ring-2 ring-accent ring-offset-1 ring-offset-surface",
                  )}
                  onClick={() => {
                    onSelectBranchColor(entry.tone);
                    onClose();
                  }}
                />
              );
            })}
          </div>
        </div>

        <MenuDivider />

        {/* Node tree actions */}
        <MenuItem
          icon={<Pencil className="size-3.5" />}
          label={isLinkedCard ? "Edit card" : "Edit label"}
          shortcut="F2"
          onClick={() => {
            onClose();
            onEditText();
          }}
        />
        <MenuItem
          icon={<GitBranch className="size-3.5" />}
          label="Add child"
          shortcut="Tab"
          onClick={() => {
            onClose();
            onAddChild();
          }}
        />
        {!isRoot && (
          <MenuItem
            icon={<Plus className="size-3.5" />}
            label="Add sibling below"
            shortcut="Enter"
            onClick={() => {
              onClose();
              onAddSibling();
            }}
          />
        )}
        {!isRoot && onAddSiblingBefore && (
          <MenuItem
            icon={<Plus className="size-3.5" />}
            label="Add sibling above"
            shortcut="Shift+Enter"
            onClick={() => {
              onClose();
              onAddSiblingBefore();
            }}
          />
        )}
        {!isRoot && onInsertParent && (
          <MenuItem
            icon={<CornerLeftUp className="size-3.5" />}
            label="Insert parent"
            shortcut="Shift+Tab"
            onClick={() => {
              onClose();
              onInsertParent();
            }}
          />
        )}
        {hasChildren && onInsertBeforeChildren && (
          <MenuItem
            icon={<GitBranch className="size-3.5" />}
            label="Insert before children"
            shortcut={isRoot ? "Shift+Tab" : "Alt+Shift+Tab"}
            onClick={() => {
              onClose();
              onInsertBeforeChildren();
            }}
          />
        )}
        {!isLinkedCard && onOpenHiddenNote && (
          <MenuItem
            icon={<StickyNote className="size-3.5" />}
            label={hasHiddenNote ? "Edit hidden note" : "Add hidden note"}
            shortcut="Alt+N"
            onClick={() => {
              onClose();
              onOpenHiddenNote();
            }}
          />
        )}
        {hasChildren && (
          <MenuItem
            icon={collapsed ? <ChevronsUpDown className="size-3.5" /> : <ChevronsDownUp className="size-3.5" />}
            label={collapsed ? "Expand branch" : "Collapse branch"}
            shortcut="Space"
            onClick={() => {
              onClose();
              onToggleCollapse();
            }}
          />
        )}

        <MenuDivider />

        {/* Inline Layout & Edge Style selectors */}
        <div className="grid gap-1.5 px-1.5 py-1">
          <SectionLabel title="Layout" />
          <div className="grid grid-cols-4 gap-1" role="group" aria-label="Mindmap layout">
            {MINDMAP_LAYOUT_DIRECTIONS.map((dir) => {
              const active = layout === dir;
              const label = LAYOUT_SHORT_LABELS[dir];
              return (
                <button
                  key={dir}
                  type="button"
                  title={label}
                  aria-label={`Layout: ${label}`}
                  aria-pressed={active}
                  className={cn(
                    menuSegmentedBtnClass,
                    "h-7 px-1",
                    active
                      ? "border-accent bg-tint text-accent"
                      : "border-line bg-canvas text-muted hover:bg-tint hover:text-ink",
                  )}
                  onClick={() => {
                    onSelectLayout(dir);
                    onClose();
                  }}
                >
                  <svg viewBox="0 0 18 14" className="h-3.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    {dir === "right" && (
                      <>
                        <circle cx="3" cy="7" r="1.5" fill="currentColor" stroke="none" />
                        <path d="M5 7h4m0-4h6M9 3v8m0 0h6" />
                      </>
                    )}
                    {dir === "left" && (
                      <>
                        <circle cx="15" cy="7" r="1.5" fill="currentColor" stroke="none" />
                        <path d="M13 7H9m0-4H3m6 0v8m0 0H3" />
                      </>
                    )}
                    {dir === "balanced" && (
                      <>
                        <circle cx="9" cy="7" r="1.6" fill="currentColor" stroke="none" />
                        <path d="M7 7H5m0-3.5H2M5 3.5v7M5 10.5H2M11 7h2m0-3.5h3M13 3.5v7m0 0h3" />
                      </>
                    )}
                    {dir === "down" && (
                      <>
                        <circle cx="9" cy="2.5" r="1.5" fill="currentColor" stroke="none" />
                        <path d="M9 4.5V7m-5 0h10M4 7v4.5M14 7v4.5" />
                      </>
                    )}
                  </svg>
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-1" role="group" aria-label="Connector style">
            {MINDMAP_EDGE_STYLES.map((style) => {
              const active = edgeStyle === style;
              const label = EDGE_LABELS[style];
              return (
                <button
                  key={style}
                  type="button"
                  title={label}
                  aria-label={`Connector: ${label}`}
                  aria-pressed={active}
                  className={cn(
                    menuSegmentedBtnClass,
                    "h-7",
                    active
                      ? "border-accent bg-tint text-accent"
                      : "border-line bg-canvas text-muted hover:bg-tint hover:text-ink",
                  )}
                  onClick={() => {
                    onSelectEdgeStyle(style);
                    onClose();
                  }}
                >
                  <svg viewBox="0 0 24 14" className="h-3.5 w-6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    {style === "bezier" ? (
                      <path d="M3 11 C10 11, 14 3, 21 3" />
                    ) : (
                      <path d="M3 11 H12 V3 H21" />
                    )}
                  </svg>
                </button>
              );
            })}
          </div>
        </div>

        <MenuDivider />

        {/* Card & PDF actions */}
        {isLinkedCard ? (
          <>
            {onOpenCard && (
              <MenuItem
                icon={<PanelRightOpen className="size-3.5" />}
                label="Open in Side Cards"
                onClick={() => {
                  onClose();
                  onOpenCard();
                }}
              />
            )}
            {hasSourceLocation && onLocateCardInPdf && (
              <MenuItem
                icon={<LocateFixed className="size-3.5" />}
                label="Locate in PDF"
                onClick={() => {
                  onClose();
                  onLocateCardInPdf();
                }}
              />
            )}
            {onUnlinkCard && (
              <MenuItem
                icon={<Unlink className="size-3.5" />}
                label="Unlink card"
                onClick={() => {
                  onClose();
                  onUnlinkCard();
                }}
              />
            )}
          </>
        ) : (
          onTurnIntoCard && (
            <MenuItem
              icon={<FilePlus2 className="size-3.5" />}
              label="Turn into new card"
              onClick={() => {
                onClose();
                onTurnIntoCard();
              }}
            />
          )
        )}

        <MenuItem
          icon={<Copy className="size-3.5" />}
          label="Copy as Markdown"
          onClick={() => {
            onClose();
            onCopyMarkdown();
          }}
        />
        {onExportSvg && (
          <MenuItem
            icon={<Download className="size-3.5" />}
            label="Export SVG"
            onClick={() => {
              onClose();
              onExportSvg();
            }}
          />
        )}
        {!isRoot && onDetachToWhiteboard && (
          <MenuItem
            icon={<ExternalLink className="size-3.5" />}
            label="Detach to Whiteboard"
            onClick={() => {
              onClose();
              onDetachToWhiteboard();
            }}
          />
        )}

        <MenuDivider />

        {onDeleteNodeOnly && hasChildren ? (
          <MenuItem
            icon={<Trash2 className="size-3.5" />}
            label="Delete node, keep children"
            shortcut="Alt+Del"
            danger
            onClick={() => {
              onClose();
              onDeleteNodeOnly();
            }}
          />
        ) : null}
        <MenuItem
          icon={<Trash2 className="size-3.5" />}
          label={isRoot ? "Delete mindmap" : "Delete branch"}
          shortcut="Del"
          danger
          onClick={() => {
            onClose();
            onDelete();
          }}
        />
      </div>
    </FloatingRectPortal>
  );
}
