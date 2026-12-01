import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Link2 } from "lucide-react";
import type { Workspace } from "../../entities/workspace";
import {
  extractMarkdownHeadings,
  useCanvasNoteSnapshot,
  useSharedNoteStore,
} from "../../modules/note-editor";
import { useStore } from "../../shared/lib/use-store";
import { EmptyState, IconButton, SegmentedControl, cn } from "../../shared/ui";
import {
  activeWorkspaceStore,
  requestFocusElementOnActiveCanvas,
} from "./active-workspace-store";

type OutlineScope = "workspace" | "note";

export function DockedOutlineView({
  activeWorkspace,
  selectedNoteId,
  onSelectHeading,
}: {
  activeWorkspace?: Workspace;
  selectedNoteId: string | null;
  onSelectHeading: (noteId: string, blockId?: string, headingIndex?: number) => void;
}) {
  const store = useSharedNoteStore();
  const snapshot = useCanvasNoteSnapshot(store);
  const outlineTree = useStore(activeWorkspaceStore, (s) => s.outlineTree);
  const [scope, setScope] = useState<OutlineScope>(activeWorkspace ? "workspace" : "note");
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [copiedSectionId, setCopiedSectionId] = useState<string | null>(null);

  useEffect(() => {
    if (!activeWorkspace && scope === "workspace") setScope("note");
  }, [activeWorkspace, scope]);

  useEffect(() => {
    if (selectedNoteId) store.ensure([selectedNoteId]);
  }, [selectedNoteId, store]);

  const entry = selectedNoteId ? snapshot.entries[selectedNoteId] : undefined;
  const note = entry?.status === "ready" || entry?.status === "trashed" ? entry.note : null;
  const headings = note ? extractMarkdownHeadings(note.document) : [];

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
            onChange={setScope}
          />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 no-scrollbar">
        {scope === "workspace" && activeWorkspace ? (
          outlineTree.sections.length === 0 && outlineTree.ungrouped.length === 0 ? (
            <EmptyState compact message="No sections, cards, or shortcuts in this workspace yet." />
          ) : (
            <div className="grid min-w-0 grid-cols-1 gap-2">
              {outlineTree.sections.map((section) => {
                const collapsed = Boolean(collapsedSections[section.elementId]);
                return (
                  <div key={section.elementId} className="min-w-0 rounded-md border border-line/70 bg-canvas/40 p-1">
                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-1 rounded px-1.5 py-1 text-left text-sm font-semibold text-ink hover:bg-tint"
                        onClick={() => setCollapsedSections((prev) => ({ ...prev, [section.elementId]: !prev[section.elementId] }))}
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
                        onClick={() => {
                          const url = `${window.location.origin}/workspaces/${encodeURIComponent(activeWorkspace.id)}?sectionId=${encodeURIComponent(section.elementId)}`;
                          void navigator.clipboard?.writeText(url);
                          setCopiedSectionId(section.elementId);
                          window.setTimeout(() => setCopiedSectionId(null), 1500);
                        }}
                      >
                        <Link2 size={11} aria-hidden="true" />
                      </IconButton>
                    </div>
                    {!collapsed && section.children.length > 0 && (
                      <div className="mt-1 grid gap-0.5 pl-4">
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
                            <span className="truncate">{child.label}</span>
                            <span className="shrink-0 text-2xs uppercase tracking-wider text-muted">{child.kind}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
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
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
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
          <EmptyState compact message="No H1–H3 headings in this card." />
        ) : (
          <div className="grid gap-0.5">
            {headings.map((h, idx) => (
              <button
                key={`${idx}-${h.text}`}
                type="button"
                className="w-full truncate rounded-md py-1.5 pr-2 text-left text-sm text-ink transition-colors hover:bg-tint"
                style={{ paddingLeft: `${8 + (h.depth - 1) * 12}px` }}
                onClick={() => onSelectHeading(selectedNoteId, h.blockId ?? `heading:${idx}`, idx)}
              >
                {h.text}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
