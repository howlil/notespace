import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Pause,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  approveProceduralProposal,
  consolidateAIMemories,
  createAIMemory,
  deleteAIMemory,
  getAIDiagnostics,
  listAIMemories,
  updateAIMemory,
  type AIDiagnosticsSnapshot,
  type AIMemory,
  type AIMemoryScopeKind,
  type AIMemoryTier,
  type ProceduralSkillProposal,
} from "../../../platform/api/ai-api";
import { Button, IconButton, cn } from "../../../shared/ui";

type Props = {
  activeWorkspaceId?: string;
  activeWorkspaceTitle?: string;
  memoryPaused: boolean;
  onToggleMemoryPaused: () => void;
};

const TIER_FILTERS: readonly { id: "all" | AIMemoryTier; label: string }[] = [
  { id: "all", label: "All" },
  { id: "semantic", label: "Facts" },
  { id: "procedural", label: "Rules" },
  { id: "episodic", label: "Sessions" },
];

export function AIMemoryDrawer({
  activeWorkspaceId,
  activeWorkspaceTitle,
  memoryPaused,
  onToggleMemoryPaused,
}: Props) {
  const [memories, setMemories] = useState<AIMemory[]>([]);
  const [diagnostics, setDiagnostics] = useState<AIDiagnosticsSnapshot | null>(null);
  const [dismissedProposals, setDismissedProposals] = useState<Record<string, boolean>>({});
  const [tierFilter, setTierFilter] = useState<"all" | AIMemoryTier>("all");
  const [loading, setLoading] = useState(false);
  const [consolidating, setConsolidating] = useState(false);
  const [consolidateNote, setConsolidateNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [newContent, setNewContent] = useState("");
  const [newTier, setNewTier] = useState<AIMemoryTier>("semantic");
  const [newScope, setNewScope] = useState<AIMemoryScopeKind>(
    activeWorkspaceId ? "workspace" : "global",
  );
  const [submitting, setSubmitting] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");

  const loadMemories = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [items, diag] = await Promise.all([
        listAIMemories({
          ...(activeWorkspaceId ? { scopeId: activeWorkspaceId } : {}),
          ...(tierFilter !== "all" ? { tier: tierFilter } : {}),
          status: "active",
          limit: 80,
        }),
        getAIDiagnostics().catch(() => null),
      ]);
      setMemories(items);
      if (diag) setDiagnostics(diag);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load memories.");
    } finally {
      setLoading(false);
    }
  }, [activeWorkspaceId, tierFilter]);

  useEffect(() => {
    void loadMemories();
  }, [loadMemories]);

  const handleAdd = async () => {
    const content = newContent.trim();
    if (!content || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const resolvedScope: AIMemoryScopeKind =
        newScope === "workspace" && activeWorkspaceId ? "workspace" : "global";
      await createAIMemory({
        tier: newTier,
        scopeKind: resolvedScope,
        ...(resolvedScope === "workspace" && activeWorkspaceId
          ? { scopeId: activeWorkspaceId }
          : {}),
        content,
        pinned: newTier === "procedural",
      });
      setNewContent("");
      await loadMemories();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save memory.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleConsolidate = async () => {
    if (consolidating) return;
    setConsolidating(true);
    setError(null);
    setConsolidateNote(null);
    try {
      const report = await consolidateAIMemories();
      setConsolidateNote(
        report.archivedCount > 0
          ? `Archived ${report.archivedCount} stale memories${report.digestsCreated > 0 ? ` · ${report.digestsCreated} digest` : ""}`
          : "Memory is already clean",
      );
      await loadMemories();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to consolidate memories.");
    } finally {
      setConsolidating(false);
    }
  };

  const handleApproveProposal = async (proposal: ProceduralSkillProposal) => {
    setError(null);
    try {
      await approveProceduralProposal({
        scopeKind: proposal.scopeKind,
        scopeId: proposal.scopeId,
        subjectKey: proposal.subjectKey,
        suggestedRule: proposal.suggestedRule,
        pinned: true,
      });
      await loadMemories();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve rule.");
    }
  };

  const handleTogglePin = async (mem: AIMemory) => {
    setError(null);
    try {
      const updated = await updateAIMemory(mem.id, { pinned: !mem.pinned });
      setMemories((prev) =>
        prev
          .map((item) => (item.id === mem.id ? updated : item))
          .sort((a, b) => Number(b.pinned) - Number(a.pinned)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update memory.");
    }
  };

  const handleCommitEdit = async (id: string) => {
    const trimmed = editingDraft.trim();
    if (!trimmed) return;
    setError(null);
    try {
      const updated = await updateAIMemory(id, { content: trimmed });
      setMemories((prev) => prev.map((item) => (item.id === id ? updated : item)));
      setEditingId(null);
      setEditingDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save memory edit.");
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await deleteAIMemory(id);
      setMemories((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete memory.");
    }
  };

  const visibleProposals = (diagnostics?.pendingProposals ?? []).filter(
    (p) => !dismissedProposals[p.proposalKey],
  );

  return (
    <div className="flex max-h-96 shrink-0 flex-col gap-2 border-b border-line bg-surface px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {TIER_FILTERS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setTierFilter(opt.id)}
              className={cn(
                "rounded px-1.5 py-0.5 text-2xs font-medium transition-colors",
                tierFilter === opt.id
                  ? "bg-tint text-accent"
                  : "text-muted hover:bg-tint hover:text-ink",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={consolidating}
            onClick={() => void handleConsolidate()}
            title="Run sleep-time memory consolidation (archive decayed sessions & refresh proposals)"
            className="inline-flex items-center gap-1 rounded border border-line bg-surface px-1.5 py-0.5 text-2xs font-medium text-muted transition-colors hover:text-ink disabled:opacity-50"
          >
            <RefreshCw size={10} className={cn(consolidating && "animate-spin")} />
            <span>Consolidate</span>
          </button>
          <button
            type="button"
            onClick={onToggleMemoryPaused}
            title={
              memoryPaused
                ? "Resume automatic memory learning"
                : "Pause automatic memory learning"
            }
            className={cn(
              "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-2xs font-medium transition-colors",
              memoryPaused
                ? "border-warning/40 bg-tint text-warning"
                : "border-line bg-surface text-muted hover:text-ink",
            )}
          >
            {memoryPaused ? <Play size={10} /> : <Pause size={10} />}
            <span>{memoryPaused ? "Paused" : "Learning"}</span>
          </button>
        </div>
      </div>

      {/* Compact local observability strip */}
      {diagnostics && (
        <div className="flex flex-wrap items-center justify-between gap-1 rounded bg-tint/30 px-2 py-1 text-2xs text-muted tabular-nums">
          <span>
            {diagnostics.totalChunks} chunks ({diagnostics.embeddedPercent}% emb) ·{" "}
            {diagnostics.activeMemories} mem
            {diagnostics.supersededMemories > 0 ? ` (${diagnostics.supersededMemories} hist)` : ""} ·{" "}
            {diagnostics.totalReviews} reviews
          </span>
          {consolidateNote && <span className="font-medium text-accent">{consolidateNote}</span>}
        </div>
      )}

      {/* Human-in-the-loop procedural skill promotion proposals */}
      {visibleProposals.length > 0 && (
        <div className="flex flex-col gap-1 rounded-md border border-accent/30 bg-tint/35 p-2 text-2xs">
          <div className="flex items-center gap-1 font-medium text-ink">
            <Sparkles size={11} className="text-accent" />
            <span>Suggested procedural rule</span>
          </div>
          {visibleProposals.slice(0, 2).map((prop) => (
            <div key={prop.proposalKey} className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-ink">{prop.suggestedRule}</p>
                <p className="text-muted">{prop.reason}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  onClick={() => void handleApproveProposal(prop)}
                >
                  Approve
                </Button>
                <IconButton
                  type="button"
                  size="xs"
                  aria-label="Dismiss suggestion"
                  onClick={() =>
                    setDismissedProposals((prev) => ({ ...prev, [prop.proposalKey]: true }))
                  }
                >
                  <X size={11} />
                </IconButton>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add explicit memory input */}
      <div className="flex flex-col gap-1.5 rounded-md border border-line bg-tint/25 p-1.5">
        <input
          type="text"
          value={newContent}
          onChange={(e) => setNewContent(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleAdd();
            }
          }}
          placeholder="Add a fact, rule, or preference to remember…"
          className="w-full bg-transparent px-1 text-xs text-ink placeholder:text-muted focus:outline-none"
        />
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1">
            <select
              aria-label="Memory tier"
              value={newTier}
              onChange={(e) => setNewTier(e.target.value as AIMemoryTier)}
              className="rounded border border-line bg-surface px-1.5 py-0.5 text-2xs text-ink focus:outline-none"
            >
              <option value="semantic">Fact (semantic)</option>
              <option value="procedural">Rule (procedural)</option>
              <option value="episodic">Session (episodic)</option>
            </select>
            {activeWorkspaceId && (
              <select
                aria-label="Memory scope"
                value={newScope}
                onChange={(e) => setNewScope(e.target.value as AIMemoryScopeKind)}
                className="max-w-32 truncate rounded border border-line bg-surface px-1.5 py-0.5 text-2xs text-ink focus:outline-none"
              >
                <option value="workspace">
                  {activeWorkspaceTitle ? `Board: ${activeWorkspaceTitle}` : "This workspace"}
                </option>
                <option value="global">Global</option>
              </select>
            )}
          </div>
          <Button
            type="button"
            size="xs"
            disabled={!newContent.trim() || submitting}
            onClick={() => void handleAdd()}
          >
            <Plus size={11} />
            <span>Remember</span>
          </Button>
        </div>
      </div>

      {error && <p className="text-2xs text-danger">{error}</p>}

      <div className="min-h-0 flex-1 overflow-y-auto no-scrollbar">
        {loading ? (
          <p className="px-1 py-2 text-2xs text-muted">Loading memories…</p>
        ) : memories.length === 0 ? (
          <p className="px-1 py-2 text-2xs text-muted">
            No active memories yet. Say &ldquo;Remember that…&rdquo; in chat or add one above.
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            {memories.map((mem) => (
              <div
                key={mem.id}
                className="group flex items-start justify-between gap-2 rounded-md border border-line/70 bg-surface px-2 py-1.5 text-xs"
              >
                <div className="min-w-0 flex-1">
                  {editingId === mem.id ? (
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        value={editingDraft}
                        onChange={(e) => setEditingDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleCommitEdit(mem.id);
                          } else if (e.key === "Escape") {
                            setEditingId(null);
                          }
                        }}
                        className="min-w-0 flex-1 rounded border border-line bg-tint/30 px-1.5 py-0.5 text-xs text-ink focus:outline-none"
                      />
                      <IconButton
                        type="button"
                        size="xs"
                        aria-label="Save memory"
                        onClick={() => void handleCommitEdit(mem.id)}
                      >
                        <Check size={11} />
                      </IconButton>
                      <IconButton
                        type="button"
                        size="xs"
                        aria-label="Cancel edit"
                        onClick={() => setEditingId(null)}
                      >
                        <X size={11} />
                      </IconButton>
                    </div>
                  ) : (
                    <>
                      <p className="break-words text-ink">{mem.content}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-2xs text-muted">
                        <span className="rounded bg-tint px-1 py-0.5 font-medium capitalize">
                          {mem.tier}
                        </span>
                        <span className="capitalize">{mem.scopeKind}</span>
                        {mem.pinned && <span className="font-medium text-accent">Pinned</span>}
                        {mem.accessCount > 0 && (
                          <span className="tabular-nums">Used {mem.accessCount}×</span>
                        )}
                      </div>
                    </>
                  )}
                </div>

                {editingId !== mem.id && (
                  <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
                    <IconButton
                      type="button"
                      size="xs"
                      aria-label={mem.pinned ? "Unpin memory" : "Pin memory"}
                      title={mem.pinned ? "Unpin memory" : "Pin memory"}
                      onClick={() => void handleTogglePin(mem)}
                      className={cn(mem.pinned && "text-accent")}
                    >
                      <Pin size={11} />
                    </IconButton>
                    <IconButton
                      type="button"
                      size="xs"
                      aria-label="Edit memory"
                      title="Edit memory"
                      onClick={() => {
                        setEditingId(mem.id);
                        setEditingDraft(mem.content);
                      }}
                    >
                      <Pencil size={11} />
                    </IconButton>
                    <IconButton
                      type="button"
                      size="xs"
                      aria-label="Delete memory"
                      title="Delete memory"
                      onClick={() => void handleDelete(mem.id)}
                    >
                      <Trash2 size={11} />
                    </IconButton>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
