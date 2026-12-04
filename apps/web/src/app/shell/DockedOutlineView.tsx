import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, GitBranch, Link2 } from "lucide-react";
import type { Workspace } from "../../entities/workspace";
import {
  ensureNoteDocument,
  extractDocHeadings,
  toggleCollapseInDoc,
  useCanvasNoteSnapshot,
  useSharedNoteStore,
  type DocHeadingItem,
} from "../../modules/note-editor";
import { useStore } from "../../shared/lib/use-store";
import { EmptyState, IconButton, SegmentedControl, cn } from "../../shared/ui";
import {
  activeWorkspaceStore,
  requestFocusElementOnActiveCanvas,
  type ActiveCanvasOutlineSection,
} from "./active-workspace-store";

type OutlineScope = "workspace" | "note";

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

function OutlineSectionBranch({
  section,
  depth,
  workspaceId,
  selectedNoteId,
  collapsedSections,
  copiedSectionId,
  onToggleSection,
  onCopySectionLink,
}: {
  section: ActiveCanvasOutlineSection;
  depth: number;
  workspaceId: string;
  selectedNoteId: string | null;
  collapsedSections: Readonly<Record<string, boolean>>;
  copiedSectionId: string | null;
  onToggleSection: (elementId: string) => void;
  onCopySectionLink: (elementId: string, workspaceId: string) => void;
}) {
  const collapsed = Boolean(collapsedSections[section.elementId]);
  const nestedSections = section.childrenSections ?? [];
  const hasContent = section.children.length > 0 || nestedSections.length > 0;

  return (
    <div
      className={cn(
        "min-w-0 rounded-md border border-line/70 p-1",
        depth === 0 ? "bg-canvas/40" : "bg-surface/80",
      )}
    >
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1 rounded px-1.5 py-1 text-left text-sm font-semibold text-ink hover:bg-tint"
          onClick={() => onToggleSection(section.elementId)}
        >
          {collapsed
            ? <ChevronRight size={12} className="shrink-0 text-muted" aria-hidden="true" />
            : <ChevronDown size={12} className="shrink-0 text-muted" aria-hidden="true" />}
          <span className="truncate">{section.label}</span>
        </button>
        <button
          type="button"
          className="shrink-0 rounded px-1.5 py-0.5 text-2xs text-muted hover:bg-tint hover:text-accent"
          onClick={() => requestFocusElementOnActiveCanvas(section.elementId)}
        >
          Focus
        </button>
        <IconButton
          type="button"
          size="xs"
          aria-label={`Copy link to ${section.label}`}
          title={copiedSectionId === section.elementId ? "Copied!" : "Copy section link"}
          onClick={() => onCopySectionLink(section.elementId, workspaceId)}
        >
          <Link2 size={11} aria-hidden="true" />
        </IconButton>
      </div>
      {!collapsed && hasContent && (
        <div className="mt-1 grid gap-1 pl-3.5">
          {section.children.length > 0 && (
            <div className="grid gap-0.5">
              {section.children.map((child) => (
                <button
                  key={child.elementId}
                  type="button"
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-sm hover:bg-tint",
                    child.noteId && child.noteId === selectedNoteId ? "bg-tint font-medium text-accent" : "text-ink",
                  )}
                  onClick={() => requestFocusElementOnActiveCanvas(child.elementId)}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {child.kind === "mindmap" && (
                      <GitBranch size={13} className="shrink-0 text-muted" aria-hidden="true" />
                    )}
                    <span className="truncate">{child.label}</span>
                  </span>
                  <span className="shrink-0 text-2xs uppercase tracking-wider text-muted">{child.kind}</span>
                </button>
              ))}
            </div>
          )}
          {nestedSections.length > 0 && (
            <div className="grid gap-1.5">
              {nestedSections.map((childSection) => (
                <OutlineSectionBranch
                  key={childSection.elementId}
                  section={childSection}
                  depth={depth + 1}
                  workspaceId={workspaceId}
                  selectedNoteId={selectedNoteId}
                  collapsedSections={collapsedSections}
                  copiedSectionId={copiedSectionId}
                  onToggleSection={onToggleSection}
                  onCopySectionLink={onCopySectionLink}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function DockedOutlineView({
  activeWorkspace,
  selectedNoteId,
  onSelectHeading,
}: {
  activeWorkspace?: Workspace;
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
  const outlineTree = useStore(activeWorkspaceStore, (s) => s.outlineTree);
  const [scope, setScope] = useState<OutlineScope>(activeWorkspace ? "workspace" : "note");
  const userScopeChoiceRef = useRef<{ workspaceId: string; scope: OutlineScope } | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [collapsedHeadings, setCollapsedHeadings] = useState<Record<string, boolean>>({});
  const [activeHeadingBlockId, setActiveHeadingBlockId] = useState<string | null>(null);
  const [copiedSectionId, setCopiedSectionId] = useState<string | null>(null);

  const activeWorkspaceId = activeWorkspace?.id;

  useEffect(() => {
    if (!activeWorkspaceId) {
      setScope("note");
      return;
    }
    const explicitChoice = userScopeChoiceRef.current;
    if (explicitChoice && explicitChoice.workspaceId === activeWorkspaceId) {
      setScope(explicitChoice.scope);
    } else {
      setScope("workspace");
    }
  }, [activeWorkspaceId]);

  const handleScopeChange = useCallback((nextScope: OutlineScope) => {
    setScope(nextScope);
    if (activeWorkspaceId) {
      userScopeChoiceRef.current = { workspaceId: activeWorkspaceId, scope: nextScope };
    }
  }, [activeWorkspaceId]);

  const handleToggleSection = useCallback((elementId: string) => {
    setCollapsedSections((prev) => ({ ...prev, [elementId]: !prev[elementId] }));
  }, []);

  const handleCopySectionLink = useCallback((elementId: string, workspaceId: string) => {
    const url = `${window.location.origin}/workspaces/${encodeURIComponent(workspaceId)}?sectionId=${encodeURIComponent(elementId)}`;
    void navigator.clipboard?.writeText(url);
    setCopiedSectionId(elementId);
    window.setTimeout(() => setCopiedSectionId(null), 1500);
  }, []);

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
      {activeWorkspace && (
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-line/70 bg-surface px-3">
          <h2 className="m-0 text-xs font-semibold text-muted">Outline</h2>
          <SegmentedControl
            aria-label="Outline scope"
            variant="tabs"
            options={[{ value: "workspace" as const, label: "Workspace" }, { value: "note" as const, label: "Headings" }]}
            value={scope}
            onChange={handleScopeChange}
          />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 no-scrollbar">
        {scope === "workspace" && activeWorkspace ? (
          outlineTree.sections.length === 0 && outlineTree.ungrouped.length === 0 ? (
            <EmptyState compact message="No sections, cards, mindmaps, or shortcuts in this workspace yet." />
          ) : (
            <div className="grid min-w-0 grid-cols-1 gap-2">
              {outlineTree.sections.map((section) => (
                <OutlineSectionBranch
                  key={section.elementId}
                  section={section}
                  depth={0}
                  workspaceId={activeWorkspace.id}
                  selectedNoteId={selectedNoteId}
                  collapsedSections={collapsedSections}
                  copiedSectionId={copiedSectionId}
                  onToggleSection={handleToggleSection}
                  onCopySectionLink={handleCopySectionLink}
                />
              ))}
              {outlineTree.ungrouped.length > 0 && (
                <div className="grid min-w-0 grid-cols-1 gap-0.5">
                  {outlineTree.sections.length > 0 && (
                    <div className="px-1.5 pt-1 text-2xs font-semibold uppercase tracking-wider text-muted">
                      Ungrouped
                    </div>
                  )}
                  {outlineTree.ungrouped.map((item) => (
                    <button
                      key={item.elementId}
                      type="button"
                      className={cn(
                        "flex w-full min-w-0 items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-tint",
                        item.noteId && item.noteId === selectedNoteId ? "bg-tint font-medium text-accent" : "text-ink",
                      )}
                      onClick={() => requestFocusElementOnActiveCanvas(item.elementId)}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-1.5">
                        {item.kind === "mindmap" && (
                          <GitBranch size={13} className="shrink-0 text-muted" aria-hidden="true" />
                        )}
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      </span>
                      <span className="shrink-0 text-2xs uppercase tracking-wider text-muted">{item.kind}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        ) : !selectedNoteId ? (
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
