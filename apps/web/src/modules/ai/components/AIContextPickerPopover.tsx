import { useEffect, useMemo, useState, type RefObject } from "react";
import { Check } from "lucide-react";
import type { WorkspaceSummary } from "../../../entities/workspace";
import { listNotes, type NoteSummary } from "../../../platform/api/note-api";
import { fetchAllWorkspaces } from "../../../platform/api/workspace-api";
import {
  AnchoredPopover,
  CardEntityIcon,
  SearchInput,
  WorkspaceEntityIcon,
  cn,
} from "../../../shared/ui";
import type { AIContextChip } from "../model/ai-context";

type Props = {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  selectedChips: readonly AIContextChip[];
  onToggleCard: (card: { id: string; title: string }) => void;
  onSelectWhiteboard: (board: { id: string; title: string }) => void;
  onClose: () => void;
};

export function AIContextPickerPopover({
  open,
  anchorRef,
  selectedChips,
  onToggleCard,
  onSelectWhiteboard,
  onClose,
}: Props) {
  const [query, setQuery] = useState("");
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    void Promise.all([
      listNotes({ q: query.trim() || undefined, limit: 25 }).catch(() => []),
      fetchAllWorkspaces(5).catch(() => []),
    ]).then(([fetchedNotes, fetchedWorkspaces]) => {
      if (!active) return;
      setNotes(fetchedNotes);
      setWorkspaces(fetchedWorkspaces);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [open, query]);

  const filteredWorkspaces = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return workspaces.slice(0, 6);
    return workspaces.filter((w) => w.title.toLowerCase().includes(q)).slice(0, 6);
  }, [query, workspaces]);

  const selectedCardIds = useMemo(
    () =>
      new Set(
        selectedChips
          .filter((c): c is Extract<AIContextChip, { kind: "card" }> => c.kind === "card")
          .map((c) => c.id),
      ),
    [selectedChips],
  );
  const selectedBoardId = useMemo(
    () =>
      selectedChips.find(
        (c): c is Extract<AIContextChip, { kind: "whiteboard" }> => c.kind === "whiteboard",
      )?.id ?? null,
    [selectedChips],
  );

  return (
    <AnchoredPopover
      open={open}
      anchorRef={anchorRef}
      onClose={onClose}
      width={300}
      height={320}
      preferredAxis="vertical"
      horizontalAlignment="start"
      aria-label="Add cards or whiteboards to AI context"
      className="max-h-[340px] p-2"
    >
      <div className="flex flex-col gap-2">
        <SearchInput
          value={query}
          onChange={setQuery}
          clearable
          autoFocus
          placeholder="Search cards or whiteboards…"
        />

        {loading && notes.length === 0 && workspaces.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted">Loading library…</p>
        ) : (
          <div className="flex max-h-[250px] flex-col gap-2 overflow-y-auto no-scrollbar">
            {filteredWorkspaces.length > 0 && (
              <div className="flex flex-col gap-0.5">
                <span className="px-2 py-0.5 text-xs font-medium text-muted">Whiteboards</span>
                {filteredWorkspaces.map((ws) => {
                  const active = selectedBoardId === ws.id;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      onClick={() => {
                        onSelectWhiteboard({ id: ws.id, title: ws.title || "Untitled whiteboard" });
                        onClose();
                      }}
                      className={cn(
                        "flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                        active ? "bg-tint font-medium text-accent" : "text-ink hover:bg-tint",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <WorkspaceEntityIcon size={13} className="shrink-0 text-muted" />
                        <span className="truncate">{ws.title || "Untitled whiteboard"}</span>
                      </span>
                      {active && <Check size={12} className="shrink-0 text-accent" />}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex flex-col gap-0.5">
              <span className="px-2 py-0.5 text-xs font-medium text-muted">Cards</span>
              {notes.length === 0 ? (
                <p className="px-2 py-1.5 text-xs text-muted">No matching cards.</p>
              ) : (
                notes.slice(0, 15).map((note) => {
                  const title = note.label?.trim() || "Untitled card";
                  const selected = selectedCardIds.has(note.id);
                  return (
                    <button
                      key={note.id}
                      type="button"
                      onClick={() => onToggleCard({ id: note.id, title })}
                      className={cn(
                        "flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                        selected ? "bg-tint font-medium text-accent" : "text-ink hover:bg-tint",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <CardEntityIcon size={13} className="shrink-0 text-muted" />
                        <span className="truncate">{title}</span>
                      </span>
                      {selected && <Check size={12} className="shrink-0 text-accent" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </AnchoredPopover>
  );
}
