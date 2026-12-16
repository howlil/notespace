import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  ensureNoteDocument,
  extractDocHeadings,
  toggleCollapseInDoc,
  useCanvasNoteSnapshot,
  useSharedNoteStore,
  type DocHeadingItem,
} from "../../modules/note-editor";
import { EmptyState, cn } from "../../shared/ui";

type OutlineHeadingNode = {
  item: DocHeadingItem;
  index: number;
  children: OutlineHeadingNode[];
};

function buildOutlineHeadingTree(items: readonly DocHeadingItem[]): OutlineHeadingNode[] {
  const roots: OutlineHeadingNode[] = [];
  const stack: OutlineHeadingNode[] = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const node: OutlineHeadingNode = { item, index, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.item.level >= item.level) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push(node);
  }

  return roots;
}

function OutlineHeadingBranch({
  nodes,
  depth,
  noteId,
  activeHeadingBlockId,
  collapsedHeadings,
  onToggleBranch,
  onSelectNode,
}: {
  nodes: readonly OutlineHeadingNode[];
  depth: number;
  noteId: string;
  activeHeadingBlockId: string | null;
  collapsedHeadings: Readonly<Record<string, boolean>>;
  onToggleBranch: (branchKey: string) => void;
  onSelectNode: (node: OutlineHeadingNode) => void;
}) {
  return (
    <div className="grid gap-0.5" role={depth === 0 ? "tree" : "group"}>
      {nodes.map((node) => {
        const hasChildren = node.children.length > 0;
        const branchKey = `${noteId}:${node.item.blockId}`;
        const collapsed = Boolean(collapsedHeadings[branchKey]);
        const isActive = activeHeadingBlockId === node.item.blockId;

        return (
          <div
            key={`${node.item.blockId}-${node.index}`}
            role="treeitem"
            aria-expanded={hasChildren ? !collapsed : undefined}
            aria-selected={isActive}
            className="min-w-0"
          >
            <div
              className="flex min-w-0 items-center gap-0.5"
              style={{ paddingLeft: `${depth * 12}px` }}
            >
              {hasChildren ? (
                <button
                  type="button"
                  aria-label={collapsed ? `Expand ${node.item.text}` : `Collapse ${node.item.text}`}
                  aria-expanded={!collapsed}
                  className="flex size-5 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-tint hover:text-ink"
                  onClick={() => onToggleBranch(branchKey)}
                >
                  {collapsed
                    ? <ChevronRight size={12} aria-hidden="true" />
                    : <ChevronDown size={12} aria-hidden="true" />}
                </button>
              ) : (
                <span className="size-5 shrink-0" aria-hidden="true" />
              )}
              <button
                type="button"
                data-outline-block-id={node.item.blockId}
                data-toggle-heading={node.item.isToggleHeading ? "true" : undefined}
                data-active-heading={isActive ? "true" : undefined}
                aria-current={isActive ? "location" : undefined}
                title={node.item.isToggleHeading ? `${node.item.text} (Toggle H${node.item.level})` : node.item.text}
                className={cn(
                  "min-w-0 flex-1 truncate rounded-md px-1.5 py-1 text-left text-sm transition-colors hover:bg-tint",
                  isActive ? "bg-tint font-medium text-accent" : "text-ink",
                )}
                onClick={() => onSelectNode(node)}
              >
                {node.item.text}
              </button>
            </div>
            {hasChildren && !collapsed && (
              <OutlineHeadingBranch
                nodes={node.children}
                depth={depth + 1}
                noteId={noteId}
                activeHeadingBlockId={activeHeadingBlockId}
                collapsedHeadings={collapsedHeadings}
                onToggleBranch={onToggleBranch}
                onSelectNode={onSelectNode}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

export function DockedOutlineView({
  selectedNoteId,
  onSelectHeading,
}: {
  selectedNoteId: string | null;
  onSelectHeading: (
    noteId: string,
    blockId?: string,
    headingIndex?: number,
    ancestorToggleIds?: readonly string[],
  ) => void;
}) {
  const store = useSharedNoteStore();
  const snapshot = useCanvasNoteSnapshot(store);
  const [collapsedHeadings, setCollapsedHeadings] = useState<Record<string, boolean>>({});
  const [activeHeadingBlockId, setActiveHeadingBlockId] = useState<string | null>(null);

  useEffect(() => {
    if (selectedNoteId) store.ensure([selectedNoteId]);
  }, [selectedNoteId, store]);

  useEffect(() => {
    setActiveHeadingBlockId(null);
    if (!selectedNoteId) return undefined;
    const handleActiveHeading = (event: Event) => {
      const detail = (event as CustomEvent<{ noteId?: string; blockId?: string | null }>).detail;
      if (!detail || detail.noteId !== selectedNoteId) return;
      setActiveHeadingBlockId(detail.blockId ?? null);
    };
    window.addEventListener("notespace:active-heading", handleActiveHeading);
    return () => window.removeEventListener("notespace:active-heading", handleActiveHeading);
  }, [selectedNoteId]);

  const entry = selectedNoteId ? snapshot.entries[selectedNoteId] : undefined;
  const note = entry?.status === "ready" || entry?.status === "trashed" ? entry.note : null;
  const normalizedDoc = useMemo(
    () => (note ? ensureNoteDocument(note.document) : null),
    [note],
  );
  const headings = useMemo(
    () => (normalizedDoc ? extractDocHeadings(normalizedDoc) : []),
    [normalizedDoc],
  );
  const headingTree = useMemo(
    () => buildOutlineHeadingTree(headings),
    [headings],
  );

  const handleToggleHeadingBranch = useCallback((branchKey: string) => {
    setCollapsedHeadings((prev) => ({ ...prev, [branchKey]: !prev[branchKey] }));
  }, []);

  const handleSelectHeadingNode = useCallback((node: OutlineHeadingNode) => {
    if (!selectedNoteId) return;
    if (entry?.status === "ready" && normalizedDoc && node.item.ancestorToggleIds.length > 0) {
      let nextDoc = normalizedDoc;
      for (const ancestorId of node.item.ancestorToggleIds) {
        nextDoc = toggleCollapseInDoc(nextDoc, ancestorId, true);
      }
      if (nextDoc !== normalizedDoc) {
        store.queue(selectedNoteId, nextDoc);
      }
    }
    setActiveHeadingBlockId(node.item.blockId);
    onSelectHeading(selectedNoteId, node.item.blockId, node.index, node.item.ancestorToggleIds);
  }, [entry?.status, normalizedDoc, onSelectHeading, selectedNoteId, store]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-3 no-scrollbar">
        {!selectedNoteId ? (
          <EmptyState compact message="Select a card to view its headings." />
        ) : headings.length === 0 ? (
          <EmptyState compact message="No headings in this card." />
        ) : (
          <OutlineHeadingBranch
            nodes={headingTree}
            depth={0}
            noteId={selectedNoteId}
            activeHeadingBlockId={activeHeadingBlockId}
            collapsedHeadings={collapsedHeadings}
            onToggleBranch={handleToggleHeadingBranch}
            onSelectNode={handleSelectHeadingNode}
          />
        )}
      </div>
    </div>
  );
}
