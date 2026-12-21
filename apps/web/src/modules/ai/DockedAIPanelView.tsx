import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  History,
  Plus,
  Send,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import {
  askAIConversationStream,
  createAIConversation,
  deleteAIConversation,
  getAIConversation,
  listAIConversations,
  listAIProviders,
  type AIAskStage,
  type AICitation,
  type AIConversation,
  type AIMessage,
  type AIProviderStatus,
  type CLIProviderID,
  type EvidenceChunk,
  type RetrievalScope,
  type RetrievalScopeMode,
} from "../../platform/api/ai-api";
import { createNote } from "../../platform/api/note-api";
import { Badge, Button, IconButton, cn } from "../../shared/ui";
import { buildCardDocumentFromAIMessage, formatCitationTimestamp } from "./model/ai-card-doc";

export type CitationOpenTarget = {
  noteId?: string;
  workspaceId?: string;
  elementId?: string;
  blockId?: string;
  page?: number;
  timestampSeconds?: number;
};

type Props = {
  activeWorkspaceId?: string;
  activeWorkspaceTitle?: string;
  selectedNoteId?: string | null;
  onOpenCitation: (target: CitationOpenTarget) => void;
  onSavedCard?: (noteId: string) => void;
};

const SCOPE_OPTIONS: ReadonlyArray<{ mode: RetrievalScopeMode; label: string }> = [
  { mode: "library", label: "Library" },
  { mode: "whiteboard", label: "Whiteboard" },
  { mode: "selected", label: "Selected" },
  { mode: "hybrid", label: "Hybrid" },
  { mode: "general", label: "General" },
];

const STAGE_LABEL: Record<AIAskStage, string> = {
  retrieving: "Retrieving grounded evidence…",
  generating: "Generating via local CLI…",
  verifying: "Verifying citations & freshness…",
};

function statusBadgeLabel(status: AIMessage["status"]): { text: string; tone: "accent" | "muted" | "warning" } {
  switch (status) {
    case "supported":
      return { text: "Grounded", tone: "accent" };
    case "partial":
      return { text: "Partial evidence", tone: "warning" };
    case "insufficient":
      return { text: "Insufficient evidence", tone: "warning" };
    case "general":
      return { text: "General knowledge", tone: "muted" };
    default:
      return { text: "Error", tone: "warning" };
  }
}

export function DockedAIPanelView({
  activeWorkspaceId,
  activeWorkspaceTitle,
  selectedNoteId,
  onOpenCitation,
  onSavedCard,
}: Props) {
  const [providers, setProviders] = useState<AIProviderStatus[]>([]);
  const [selectedProvider, setSelectedProvider] = useState<CLIProviderID | "">("");
  const [scopeMode, setScopeMode] = useState<RetrievalScopeMode>("library");
  const [conversations, setConversations] = useState<AIConversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AIMessage[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  const [draft, setDraft] = useState("");
  const [runningStage, setRunningStage] = useState<AIAskStage | null>(null);
  const [liveEvidence, setLiveEvidence] = useState<EvidenceChunk[]>([]);
  const [lastEvidenceByMsg, setLastEvidenceByMsg] = useState<Record<string, EvidenceChunk[]>>({});
  const [expandedEvidenceMsgId, setExpandedEvidenceMsgId] = useState<string | null>(null);
  const [savingMsgId, setSavingMsgId] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);

  const availableProviders = useMemo(
    () => providers.filter((p) => p.available),
    [providers],
  );

  // If active workspace or selected card disappears, fall back safely to Library.
  const effectiveScopeMode: RetrievalScopeMode = useMemo(() => {
    if (scopeMode === "whiteboard" && !activeWorkspaceId) return "library";
    if (scopeMode === "selected" && !selectedNoteId) return "library";
    return scopeMode;
  }, [activeWorkspaceId, scopeMode, selectedNoteId]);

  const buildScope = useCallback((): RetrievalScope => {
    if (effectiveScopeMode === "whiteboard" && activeWorkspaceId) {
      return { mode: "whiteboard", workspaceId: activeWorkspaceId };
    }
    if (effectiveScopeMode === "selected" && selectedNoteId) {
      return { mode: "selected", noteIds: [selectedNoteId] };
    }
    if (effectiveScopeMode === "hybrid" && activeWorkspaceId) {
      return { mode: "hybrid", workspaceId: activeWorkspaceId };
    }
    return { mode: effectiveScopeMode };
  }, [activeWorkspaceId, effectiveScopeMode, selectedNoteId]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [detected, convs] = await Promise.all([
          listAIProviders(),
          listAIConversations(),
        ]);
        if (!active) return;
        setProviders(detected);
        const firstReady = detected.find((p) => p.available);
        if (firstReady) {
          setSelectedProvider((prev) => prev || firstReady.id);
        }
        setConversations(convs);
        if (convs.length > 0) {
          const detail = await getAIConversation(convs[0].id);
          if (!active) return;
          setActiveConvId(detail.conversation.id);
          setMessages(detail.messages);
        }
      } catch (err) {
        if (!active) return;
        setErrorText(err instanceof Error ? err.message : "Failed to initialize AI panel.");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [messages.length, runningStage]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const handleSelectConversation = async (id: string) => {
    setErrorText(null);
    setShowHistory(false);
    try {
      const detail = await getAIConversation(id);
      setActiveConvId(detail.conversation.id);
      setMessages(detail.messages);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Failed to load conversation.");
    }
  };

  const handleNewConversation = () => {
    abortRef.current?.abort();
    setRunningStage(null);
    setActiveConvId(null);
    setMessages([]);
    setLiveEvidence([]);
    setErrorText(null);
    setShowHistory(false);
  };

  const handleDeleteConversation = async (id: string) => {
    try {
      await deleteAIConversation(id);
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (activeConvId === id) {
        setActiveConvId(null);
        setMessages([]);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Failed to delete conversation.");
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunningStage(null);
  };

  const handleSend = async () => {
    const question = draft.trim();
    if (!question || runningStage) return;
    setErrorText(null);
    setLiveEvidence([]);

    const scope = buildScope();
    const controller = new AbortController();
    abortRef.current = controller;
    setRunningStage("retrieving");

    try {
      let convId = activeConvId;
      if (!convId) {
        const created = await createAIConversation({
          scope,
          ...(selectedProvider ? { providerId: selectedProvider } : {}),
        });
        convId = created.id;
        setActiveConvId(created.id);
        setConversations((prev) => [created, ...prev]);
      }

      setDraft("");
      const res = await askAIConversationStream(
        convId,
        {
          question,
          scope,
          ...(selectedProvider ? { providerId: selectedProvider } : {}),
        },
        {
          onStage: (stage) => setRunningStage(stage),
          onEvidence: (ev) => setLiveEvidence(ev),
        },
        controller.signal,
      );

      setMessages((prev) => [...prev, res.userMessage, res.assistantMessage]);
      setLastEvidenceByMsg((prev) => ({
        ...prev,
        [res.assistantMessage.id]: res.evidence ?? [],
      }));
      setConversations((prev) => {
        const rest = prev.filter((c) => c.id !== res.conversation.id);
        return [res.conversation, ...rest];
      });
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      setDraft(question);
      setErrorText(err instanceof Error ? err.message : "AI request failed.");
    } finally {
      abortRef.current = null;
      setRunningStage(null);
      setLiveEvidence([]);
    }
  };

  const handleSaveAsCard = async (assistantMsg: AIMessage, index: number) => {
    if (savingMsgId) return;
    setSavingMsgId(assistantMsg.id);
    setErrorText(null);
    try {
      const priorUser = index > 0 && messages[index - 1]?.role === "user"
        ? messages[index - 1].contentText
        : "AI Answer";
      const doc = buildCardDocumentFromAIMessage(priorUser, assistantMsg);
      const created = await createNote(doc, { kind: "note" });
      onSavedCard?.(created.id);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Failed to save answer as card.");
    } finally {
      setSavingMsgId(null);
    }
  };

  const openCitation = (cit: AICitation) => {
    onOpenCitation({
      noteId: cit.noteId || undefined,
      workspaceId: cit.workspaceId || undefined,
      elementId: cit.elementId || undefined,
      blockId: cit.blockIds?.[0],
      page: cit.pageNumber && cit.pageNumber > 0 ? cit.pageNumber : undefined,
      timestampSeconds: cit.startSeconds && cit.startSeconds > 0 ? cit.startSeconds : undefined,
    });
  };

  const openEvidenceChunk = (ev: EvidenceChunk) => {
    onOpenCitation({
      noteId: ev.noteId || undefined,
      workspaceId: ev.workspaceId || undefined,
      elementId: ev.elementId || undefined,
      blockId: ev.blockIds?.[0],
      page: ev.pageNumber && ev.pageNumber > 0 ? ev.pageNumber : undefined,
      timestampSeconds: ev.startSeconds && ev.startSeconds > 0 ? ev.startSeconds : undefined,
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface text-ink">
      {/* Compact top controls: Scope + CLI provider + History/New */}
      <div className="flex shrink-0 flex-col gap-2 border-b border-line px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Sparkles size={13} className="shrink-0 text-accent" aria-hidden="true" />
            <span className="truncate text-xs font-medium text-ink">Grounded AI</span>
          </div>
          <div className="flex items-center gap-1">
            <select
              aria-label="Local CLI provider"
              value={selectedProvider}
              onChange={(e) => setSelectedProvider(e.target.value as CLIProviderID | "")}
              className="h-6 max-w-[132px] rounded-md border border-line bg-surface px-1.5 text-2xs text-ink focus-visible:outline-2 focus-visible:outline-accent"
            >
              {availableProviders.length === 0 ? (
                <option value="">No CLI detected</option>
              ) : (
                availableProviders.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))
              )}
            </select>
            <IconButton
              type="button"
              size="xs"
              aria-label="Conversation history"
              title="Conversation history"
              onClick={() => setShowHistory((v) => !v)}
              className={cn(showHistory && "bg-tint text-accent")}
            >
              <History size={13} />
            </IconButton>
            <IconButton
              type="button"
              size="xs"
              aria-label="New conversation"
              title="New conversation"
              onClick={handleNewConversation}
            >
              <Plus size={13} />
            </IconButton>
          </div>
        </div>

        {/* Scope pills */}
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Knowledge scope">
          {SCOPE_OPTIONS.map((opt) => {
            const disabled =
              (opt.mode === "whiteboard" && !activeWorkspaceId)
              || (opt.mode === "selected" && !selectedNoteId);
            const active = effectiveScopeMode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                disabled={disabled}
                aria-pressed={active}
                onClick={() => setScopeMode(opt.mode)}
                className={cn(
                  "h-6 rounded-md border px-2 text-2xs font-medium transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-accent",
                  active
                    ? "border-accent/40 bg-tint text-accent"
                    : "border-line bg-surface text-muted hover:bg-tint hover:text-ink",
                  disabled && "cursor-not-allowed opacity-40",
                )}
                title={
                  opt.mode === "whiteboard" && activeWorkspaceTitle
                    ? `Active whiteboard: ${activeWorkspaceTitle}`
                    : opt.label
                }
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Collapsible local history drawer */}
      {showHistory && (
        <div className="max-h-48 shrink-0 overflow-y-auto border-b border-line bg-surface px-2.5 py-2 no-scrollbar">
          {conversations.length === 0 ? (
            <p className="px-1 py-2 text-xs text-muted">No saved conversations yet.</p>
          ) : (
            <div className="flex flex-col gap-1">
              {conversations.map((conv) => (
                <div
                  key={conv.id}
                  className={cn(
                    "group flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs",
                    conv.id === activeConvId ? "bg-tint text-accent" : "text-ink hover:bg-tint",
                  )}
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left"
                    onClick={() => void handleSelectConversation(conv.id)}
                  >
                    {conv.title}
                  </button>
                  <IconButton
                    type="button"
                    size="xs"
                    aria-label="Delete conversation"
                    onClick={() => void handleDeleteConversation(conv.id)}
                    className="opacity-0 group-hover:opacity-100"
                  >
                    <Trash2 size={12} />
                  </IconButton>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Messages area */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 no-scrollbar">
        {messages.length === 0 && !runningStage && (
          <div className="flex flex-col gap-2 py-4 text-xs text-muted">
            <p className="font-medium text-ink">Ask your Notespace knowledge base</p>
            <p>
              Answers stay grounded strictly inside the selected scope ({effectiveScopeMode}).
              When evidence is missing, Notespace abstains instead of guessing.
            </p>
            {availableProviders.length === 0 && (
              <div className="rounded-lg border border-line bg-tint p-2.5 text-2xs text-muted">
                No local CLI provider (`codex`, `claude`, `gemini`, or `copilot`) detected on PATH.
                Retrieval and pre-LLM abstention still work locally; install and sign in to a supported CLI to generate answers.
              </div>
            )}
          </div>
        )}

        <div className="flex flex-col gap-3">
          {messages.map((msg, idx) => {
            if (msg.role === "user") {
              return (
                <div
                  key={msg.id}
                  className="self-end max-w-[92%] rounded-lg border border-line bg-tint px-2.5 py-2 text-xs text-ink"
                >
                  <p className="whitespace-pre-wrap break-words">{msg.contentText}</p>
                </div>
              );
            }

            const badge = statusBadgeLabel(msg.status);
            const citationByLabel = new Map(
              msg.citations.map((c) => [c.evidenceLabel.toUpperCase(), c]),
            );
            const retrievedList = lastEvidenceByMsg[msg.id] ?? [];
            const evidenceExpanded = expandedEvidenceMsgId === msg.id;

            return (
              <article
                key={msg.id}
                className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Badge variant={badge.tone === "accent" ? "accent" : "neutral"}>
                      {badge.text}
                    </Badge>
                    {msg.providerId && (
                      <span className="text-2xs text-muted">{msg.providerId}</span>
                    )}
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={savingMsgId === msg.id}
                    onClick={() => void handleSaveAsCard(msg, idx)}
                    title="Save verified answer as a new Card"
                  >
                    <BookmarkPlus size={12} />
                    <span>{savingMsgId === msg.id ? "Saving…" : "Save as Card"}</span>
                  </Button>
                </div>

                {/* Verified grounded claims */}
                {msg.structured?.claims && msg.structured.claims.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    {msg.structured.claims.map((claim, cIdx) => (
                      <p key={cIdx} className="leading-relaxed text-ink">
                        <span>{claim.text}</span>
                        {" "}
                        {claim.evidence.map((label) => {
                          const cit = citationByLabel.get(label.toUpperCase());
                          const locParts = [
                            cit?.title || cit?.sourceKind || label,
                            cit?.pageNumber ? `p.${cit.pageNumber}` : "",
                            cit?.startSeconds ? formatCitationTimestamp(cit.startSeconds) : "",
                            cit?.isTrashed ? "(trashed)" : cit?.isStale ? "(edited since answer)" : "",
                          ].filter(Boolean);
                          return (
                            <button
                              key={label}
                              type="button"
                              onClick={() => cit && openCitation(cit)}
                              title={locParts.join(" · ")}
                              className={cn(
                                "ml-1 inline-flex items-center rounded border px-1 py-0.5 text-2xs font-medium transition-colors",
                                cit?.isStale
                                  ? "border-line bg-tint text-muted"
                                  : "border-accent/40 bg-tint text-accent hover:bg-accent/15",
                              )}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </p>
                    ))}
                  </div>
                )}

                {/* Separate labeled General Knowledge block (Hybrid / General only) */}
                {msg.structured?.generalClaims && msg.structured.generalClaims.length > 0 && (
                  <div className="flex flex-col gap-1 rounded-md border border-line bg-tint/60 p-2">
                    <span className="text-2xs font-medium text-muted">
                      Model General Knowledge (not verified against your library)
                    </span>
                    {msg.structured.generalClaims.map((gc, gIdx) => (
                      <p key={gIdx} className="leading-relaxed text-ink">
                        {gc.text}
                      </p>
                    ))}
                  </div>
                )}

                {/* Missing information / abstention explanation */}
                {msg.structured?.missingInformation && msg.structured.missingInformation.length > 0 && (
                  <div className="flex items-start gap-1.5 rounded-md border border-line bg-tint p-2 text-2xs text-muted">
                    <AlertCircle size={13} className="mt-0.5 shrink-0 text-muted" />
                    <div className="flex flex-col gap-1">
                      {msg.structured.missingInformation.map((gap, mIdx) => (
                        <p key={mIdx}>{gap}</p>
                      ))}
                    </div>
                  </div>
                )}

                {/* Citations footer */}
                {msg.citations.length > 0 && (
                  <div className="flex flex-col gap-1 border-t border-line pt-2">
                    <span className="text-2xs font-medium text-muted">Citations</span>
                    {msg.citations.map((cit) => (
                      <button
                        key={cit.id}
                        type="button"
                        onClick={() => openCitation(cit)}
                        className="flex items-center justify-between gap-2 rounded px-1.5 py-1 text-left text-2xs text-ink hover:bg-tint"
                      >
                        <span className="truncate">
                          <span className="font-medium text-accent">[{cit.evidenceLabel}]</span>{" "}
                          {cit.title || cit.sourceKind}
                          {cit.pageNumber ? ` · p.${cit.pageNumber}` : ""}
                          {cit.startSeconds ? ` · ${formatCitationTimestamp(cit.startSeconds)}` : ""}
                        </span>
                        {cit.isTrashed ? (
                          <span className="shrink-0 text-2xs text-muted">Trashed</span>
                        ) : cit.isStale ? (
                          <span className="shrink-0 text-2xs text-muted">Edited</span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                )}

                {/* Retrieved excerpts toggle (especially helpful on abstention) */}
                {retrievedList.length > 0 && (
                  <div className="border-t border-line pt-1.5">
                    <button
                      type="button"
                      onClick={() => setExpandedEvidenceMsgId(evidenceExpanded ? null : msg.id)}
                      className="flex items-center gap-1 text-2xs font-medium text-muted hover:text-ink"
                    >
                      {evidenceExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      <span>Retrieved excerpts ({retrievedList.length})</span>
                    </button>
                    {evidenceExpanded && (
                      <div className="mt-1.5 flex flex-col gap-1.5">
                        {retrievedList.map((ev) => (
                          <button
                            key={ev.chunkId}
                            type="button"
                            onClick={() => openEvidenceChunk(ev)}
                            className="rounded border border-line p-1.5 text-left text-2xs hover:bg-tint"
                          >
                            <div className="font-medium text-ink">
                              [{ev.evidenceId}] {ev.title || ev.sourceKind}
                              {ev.pageNumber ? ` · p.${ev.pageNumber}` : ""}
                            </div>
                            <p className="mt-0.5 line-clamp-3 text-muted">{ev.content}</p>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}

          {runningStage && (
            <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-tint p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">{STAGE_LABEL[runningStage]}</span>
                <Button type="button" size="xs" variant="ghost" onClick={handleStop}>
                  <Square size={11} />
                  <span>Stop</span>
                </Button>
              </div>
              {liveEvidence.length > 0 && (
                <span className="text-2xs text-muted">
                  Found {liveEvidence.length} candidate chunk(s) in {effectiveScopeMode} scope.
                </span>
              )}
            </div>
          )}

          {errorText && (
            <div className="flex items-start gap-1.5 rounded-lg border border-line bg-tint p-2.5 text-2xs text-ink">
              <AlertCircle size={13} className="mt-0.5 shrink-0 text-accent" />
              <span>{errorText}</span>
            </div>
          )}

          <div ref={listEndRef} />
        </div>
      </div>

      {/* Prompt composer */}
      <form
        className="shrink-0 border-t border-line bg-surface p-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
      >
        <div className="flex items-end gap-1.5 rounded-lg border border-line bg-surface p-1.5 focus-within:border-accent/60">
          <textarea
            rows={2}
            value={draft}
            disabled={Boolean(runningStage)}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={`Ask in ${effectiveScopeMode} scope…`}
            className="min-h-[40px] max-h-28 flex-1 resize-none bg-transparent px-1 py-0.5 text-xs text-ink placeholder:text-muted focus:outline-none"
          />
          <IconButton
            type="submit"
            size="xs"
            disabled={!draft.trim() || Boolean(runningStage)}
            aria-label="Send question"
            title="Send (Enter)"
            className="bg-button text-button-text disabled:opacity-40"
          >
            <Send size={13} />
          </IconButton>
        </div>
      </form>
    </div>
  );
}
