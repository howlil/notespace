import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Brain,
  GraduationCap,
  History,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  listAIConversations,
  listAIProviders,
  type AICitation,
  type AILearningMode,
  type EvidenceChunk,
} from "../../platform/api/ai-api";
import {
  listLearningItems,
  type LearningItem,
  type LearningPrerequisiteHint,
} from "../../platform/api/learning-api";
import { Button, IconButton, cn } from "../../shared/ui";
import { loadAIPrefs, saveAIPrefs, type AIPrefs } from "./ai-prefs";
import { AIActivityTrace, type AIRecoveryAction } from "./components/AIActivityTrace";
import { AIComposer, type StagedAIAttachment } from "./components/AIComposer";
import { AIEmptyState } from "./components/AIEmptyState";
import { AIEnginePopover } from "./components/AIEnginePopover";
import { AILearningDrawer } from "./components/AILearningDrawer";
import { AIMarkdownContent } from "./components/AIMarkdownContent";
import { AIMemoryDrawer } from "./components/AIMemoryDrawer";
import { AIMessageCard } from "./components/AIMessageCard";
import {
  useAIContextChips,
  type LockedNoteContext,
  type PendingAIContext,
} from "./hooks/useAIContextChips";
import { useAIConversations } from "./hooks/useAIConversations";
import { useAIProviders } from "./hooks/useAIProviders";
import { useAIStreamAsk } from "./hooks/useAIStreamAsk";
import { buildQuestionWithQuotes } from "./model/ai-context";
import { isAILearningMode, parseSlashLearningMode } from "./model/ai-learning-modes";

export type CitationOpenTarget = {
  noteId?: string;
  workspaceId?: string;
  elementId?: string;
  blockId?: string;
  page?: number;
  timestampSeconds?: number;
};

export type AIPendingContext = PendingAIContext;

export type AIPdfIndexStatus = {
  status: "idle" | "checking" | "indexing" | "indexed" | "error";
  indexedPages: number;
  totalPages: number;
  hasOutline: boolean;
  error?: string;
};

type Props = {
  activeWorkspaceId?: string;
  activeWorkspaceTitle?: string;
  selectedNoteId?: string | null;
  selectedNoteTitle?: string;
  /** When set (e.g. embedded inside a full-page PDF reader), locks retrieval strictly to this card. */
  lockedNoteContext?: LockedNoteContext;
  /** Live PDF text/TOC indexing state when embedded in a PDF reader. */
  pdfIndexStatus?: AIPdfIndexStatus;
  /** Triggers on-demand PDF text + outline extraction when embedded in a PDF reader. */
  onTriggerPdfIndex?: () => void;
  pendingContext?: AIPendingContext | null;
  onConsumePendingContext?: () => void;
  onOpenCitation: (target: CitationOpenTarget) => void;
  onSavedCard?: (noteId: string) => void;
  onPlaceSavedCard?: (noteId: string) => void;
};

const CONTINUE_STOPPED_PROMPT =
  "Continue directly from where you stopped without repeating earlier text.";

export function DockedAIPanelView({
  activeWorkspaceId,
  activeWorkspaceTitle,
  selectedNoteId,
  selectedNoteTitle,
  lockedNoteContext,
  pdfIndexStatus,
  onTriggerPdfIndex,
  pendingContext,
  onConsumePendingContext,
  onOpenCitation,
  onSavedCard,
  onPlaceSavedCard,
}: Props) {
  const [prefs, setPrefs] = useState<AIPrefs>(() => loadAIPrefs());
  const [learningMode, setLearningMode] = useState<AILearningMode>(
    () => (isAILearningMode(prefs.learningMode) ? prefs.learningMode : "direct"),
  );
  const [strictNotesOnly, setStrictNotesOnly] = useState<boolean>(
    () => (lockedNoteContext ? true : (prefs.strictNotesOnly ?? false)),
  );
  const [includeLibraryWhenEmpty, setIncludeLibraryWhenEmpty] = useState(true);
  const [showHistory, setShowHistory] = useState(false);
  const [showMemory, setShowMemory] = useState(false);
  const [showLearning, setShowLearning] = useState(false);
  const [dueReviewCount, setDueReviewCount] = useState(0);
  const [memoryPaused, setMemoryPaused] = useState<boolean>(() => prefs.memoryPaused ?? false);
  const [showSearch, setShowSearch] = useState(false);
  const [draft, setDraft] = useState("");
  const [stagedAttachments, setStagedAttachments] = useState<StagedAIAttachment[]>([]);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);

  const listEndRef = useRef<HTMLDivElement | null>(null);

  const updatePrefs = useCallback((updater: (prev: AIPrefs) => AIPrefs) => {
    setPrefs((prev) => {
      const next = updater(prev);
      saveAIPrefs(next);
      return next;
    });
  }, []);

  const handleLearningModeChange = useCallback(
    (mode: AILearningMode) => {
      setLearningMode(mode);
      updatePrefs((prev) => ({ ...prev, learningMode: mode }));
    },
    [updatePrefs],
  );

  const handleStrictNotesOnlyChange = useCallback(
    (strict: boolean) => {
      setStrictNotesOnly(strict);
      updatePrefs((prev) => ({ ...prev, strictNotesOnly: strict }));
    },
    [updatePrefs],
  );

  const clearAttachmentsOnProviderSwitch = useCallback(() => {
    setStagedAttachments([]);
  }, []);

  const providerState = useAIProviders({
    prefs,
    updatePrefs,
    onProviderChanged: clearAttachmentsOnProviderSwitch,
    onError: setErrorText,
  });

  const contextState = useAIContextChips({
    activeWorkspaceId,
    activeWorkspaceTitle,
    selectedNoteId,
    selectedNoteTitle,
    lockedNoteContext,
    pendingContext,
    onConsumePendingContext,
    strictNotesOnly,
    includeLibraryWhenEmpty,
    onApplyLearningMode: handleLearningModeChange,
    onApplyDraft: setDraft,
  });

  const isRunningRef = useRef(false);

  const convState = useAIConversations({
    lockedNoteId: lockedNoteContext?.id,
    isRunning: isRunningRef.current,
    onError: setErrorText,
    onBeforeSwitch: useCallback(() => {
      setShowHistory(false);
      setEditingMsgId(null);
    }, []),
  });

  const refreshDueReviewCount = useCallback(() => {
    void listLearningItems({
      ...(activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
      dueOnly: true,
      limit: 1,
    })
      .then((res) => setDueReviewCount(res.stats.due))
      .catch(() => {});
  }, [activeWorkspaceId]);

  useEffect(() => {
    refreshDueReviewCount();
  }, [refreshDueReviewCount]);

  const streamState = useAIStreamAsk({
    activeConvId: convState.activeConvId,
    setActiveConvId: convState.setActiveConvId,
    messages: convState.messages,
    setMessages: convState.setMessages,
    setConversations: convState.setConversations,
    effectiveScope: contextState.effectiveScope,
    learningMode,
    memoryPaused,
    selectedProvider: providerState.selectedProvider,
    selectedModel: providerState.selectedModel,
    selectedEffort: providerState.selectedEffort,
    activeWorkspaceId,
    fallbackNoteId: lockedNoteContext?.id ?? selectedNoteId,
    runProbeForProvider: providerState.runProbeForProvider,
    onError: setErrorText,
    onRestoreDraft: setDraft,
    onSavedCard,
    onPlaceSavedCard,
    onFSRSAdded: refreshDueReviewCount,
  });

  isRunningRef.current = streamState.isRunning;

  // Load initial providers, diagnostics & conversation list
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [detected, convs] = await Promise.all([
          listAIProviders(),
          listAIConversations(),
        ]);
        if (!active) return;
        providerState.syncProviderSelection(detected);
        convState.setConversations(convs);
        providerState.refreshDiagnostics();
      } catch (err) {
        if (!active) return;
        setErrorText(err instanceof Error ? err.message : "Failed to initialize AI panel.");
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [
    convState.messages.length,
    streamState.activeTrace?.currentPhase,
    streamState.activeTrace?.steps.length,
    streamState.streamText.length,
  ]);

  const handleNewConversation = () => {
    streamState.resetStreamForNewThread();
    setEditingMsgId(null);
    convState.resetActiveThread();
    setErrorText(null);
    setShowHistory(false);
  };

  const handleSubmitComposer = () => {
    const raw = draft.trim();
    if (!raw) return;

    const slashParsed = parseSlashLearningMode(raw);
    let questionText = raw;
    let overrideMode: AILearningMode | undefined;
    if (slashParsed) {
      handleLearningModeChange(slashParsed.mode);
      overrideMode = slashParsed.mode;
      if (!slashParsed.remainder) {
        setDraft("");
        return;
      }
      questionText = slashParsed.remainder;
    }

    const questionWithQuotes = buildQuestionWithQuotes(questionText, contextState.contextChips);

    if (streamState.isRunning) {
      streamState.queueNextQuestion(questionWithQuotes, questionText);
      setDraft("");
      contextState.clearQuoteChips();
      return;
    }

    const outgoingAttachments = stagedAttachments;
    setDraft("");
    setStagedAttachments([]);
    contextState.clearQuoteChips();
    void streamState.executeAsk(questionWithQuotes, {
      restoreDraftOnError: true,
      attachments: outgoingAttachments,
      learningMode: overrideMode,
    });
  };

  const handleRetryAssistantAt = (assistantIndex: number) => {
    if (streamState.isRunning) return;
    const priorUser = assistantIndex > 0 ? convState.messages[assistantIndex - 1] : null;
    if (!priorUser || priorUser.role !== "user") return;
    void streamState.executeAsk(priorUser.contentText, { truncateFromMessageId: priorUser.id });
  };

  const handleCommitEdit = (userMsgId: string) => {
    const edited = editingDraft.trim();
    if (!edited || streamState.isRunning) return;
    setEditingMsgId(null);
    setEditingDraft("");
    void streamState.executeAsk(edited, { truncateFromMessageId: userMsgId });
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

  const openMemoryDrawer = () => {
    setShowMemory(true);
    setShowHistory(false);
    setShowLearning(false);
  };

  const needsAuthBanner = Boolean(
    providerState.activeProviderStatus?.available
    && (providerState.activeProviderStatus.readinessState === "auth_required"
      || providerState.activeProviderStatus.readinessState === "unsupported"),
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface text-ink">
      {/* Minimal 1-row header: Engine Popover on left, Search/Study/Memory/History/New on right */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line px-2.5">
        <AIEnginePopover
          providers={providerState.providers}
          selectedProvider={providerState.selectedProvider}
          activeProvider={providerState.activeProviderStatus}
          selectedModel={providerState.selectedModel}
          selectedEffort={providerState.selectedEffort}
          rateLimits={providerState.activeRateLimits}
          diagnostics={providerState.diagnostics}
          refreshing={providerState.refreshingProviders}
          probingProviderId={providerState.probingProviderId}
          disabled={streamState.isRunning}
          onSelectProvider={providerState.handleSelectProvider}
          onSelectModel={providerState.handleModelChange}
          onSelectEffort={providerState.handleEffortChange}
          onRefreshProviders={() => void providerState.handleRefreshProviders()}
          onRetryProbe={(id) => void providerState.runProbeForProvider(id, true)}
          onOpenPopover={providerState.refreshDiagnostics}
        />

        <div className="flex shrink-0 items-center gap-0.5">
          {convState.messages.length > 0 && (
            <IconButton
              type="button"
              size="xs"
              aria-label="Search transcript"
              title="Search messages"
              onClick={() => {
                setShowSearch((v) => !v);
                if (showSearch) convState.setSearchQuery("");
              }}
              className={cn(showSearch && "bg-tint text-accent")}
            >
              <Search size={13} />
            </IconButton>
          )}
          <IconButton
            type="button"
            size="xs"
            aria-label="Study review queue"
            title={dueReviewCount > 0 ? `Study queue (${dueReviewCount} due)` : "Study review queue"}
            onClick={() => {
              setShowLearning((v) => !v);
              if (!showLearning) {
                setShowMemory(false);
                setShowHistory(false);
              }
            }}
            className={cn("relative", showLearning && "bg-tint text-accent")}
          >
            <GraduationCap size={13} />
            {dueReviewCount > 0 && (
              <span
                className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-0.5 text-2xs font-semibold leading-none text-surface tabular-nums"
                aria-hidden="true"
              >
                {dueReviewCount > 9 ? "9+" : dueReviewCount}
              </span>
            )}
          </IconButton>
          <IconButton
            type="button"
            size="xs"
            aria-label="AI Memory"
            title="Inspect & manage AI memory"
            onClick={() => {
              setShowMemory((v) => !v);
              if (!showMemory) {
                setShowHistory(false);
                setShowLearning(false);
              }
            }}
            className={cn(showMemory && "bg-tint text-accent")}
          >
            <Brain size={13} />
          </IconButton>
          <IconButton
            type="button"
            size="xs"
            aria-label="Conversation history"
            title="Conversation history"
            onClick={() => {
              setShowHistory((v) => !v);
              if (!showHistory) {
                setShowMemory(false);
                setShowLearning(false);
              }
            }}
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
            <Plus size={14} />
          </IconButton>
        </div>
      </div>

      {/* Document Readiness strip when embedded in a PDF reader */}
      {lockedNoteContext && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-tint/35 px-3 py-1.5 text-2xs text-muted">
          <div className="flex min-w-0 items-center gap-1.5">
            {pdfIndexStatus?.status === "indexing" ? (
              <>
                <span
                  className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span className="truncate font-medium tabular-nums text-ink">
                  Indexing PDF… {pdfIndexStatus.indexedPages}/{pdfIndexStatus.totalPages}p
                </span>
              </>
            ) : pdfIndexStatus?.status === "indexed" ? (
              <>
                <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
                <span className="truncate tabular-nums">
                  Indexed{pdfIndexStatus.totalPages > 0 ? ` · ${pdfIndexStatus.totalPages}p` : ""}
                  {pdfIndexStatus.hasOutline ? " · TOC" : ""}
                </span>
              </>
            ) : pdfIndexStatus?.status === "error" ? (
              <>
                <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />
                <span
                  className="truncate text-warning"
                  title={pdfIndexStatus.error || "PDF index failed"}
                >
                  {pdfIndexStatus.error
                    ? `PDF index failed · ${pdfIndexStatus.error}`
                    : "PDF index failed"}
                </span>
              </>
            ) : (
              <>
                <span className="size-1.5 shrink-0 rounded-full bg-line" aria-hidden="true" />
                <span className="truncate">
                  {pdfIndexStatus?.status === "checking" ? "Checking PDF index…" : "PDF ready"}
                </span>
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {lockedNoteContext.activePage && lockedNoteContext.activePage > 0 && (
              <span className="rounded border border-line bg-surface px-1.5 py-0.5 font-medium tabular-nums text-ink">
                p.{lockedNoteContext.activePage}
              </span>
            )}
            {pdfIndexStatus?.status === "indexing" && pdfIndexStatus.totalPages > 0 && (
              <div className="h-1 w-14 overflow-hidden rounded-full bg-line/70" aria-hidden="true">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-150 motion-reduce:transition-none"
                  style={{
                    width: `${Math.min(100, Math.round((pdfIndexStatus.indexedPages / pdfIndexStatus.totalPages) * 100))}%`,
                  }}
                />
              </div>
            )}
            {onTriggerPdfIndex && pdfIndexStatus && pdfIndexStatus.status !== "indexing" && pdfIndexStatus.status !== "indexed" && (
              <button
                type="button"
                onClick={onTriggerPdfIndex}
                className="rounded border border-line bg-surface px-1.5 py-0.5 font-medium text-ink transition-colors hover:border-accent/40 hover:bg-tint focus-visible:outline-2 focus-visible:outline-accent"
              >
                {pdfIndexStatus.status === "error" ? "Retry index" : "Index now"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Collapsible transcript search */}
      {showSearch && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-line bg-surface px-3 py-1.5">
          <Search size={12} className="shrink-0 text-muted" />
          <input
            type="text"
            value={convState.searchQuery}
            onChange={(e) => convState.setSearchQuery(e.target.value)}
            placeholder="Filter messages in this thread…"
            className="min-w-0 flex-1 bg-transparent text-xs text-ink placeholder:text-muted focus:outline-none"
          />
          {convState.searchQuery && (
            <IconButton
              type="button"
              size="xs"
              aria-label="Clear search"
              onClick={() => convState.setSearchQuery("")}
            >
              <X size={11} />
            </IconButton>
          )}
        </div>
      )}

      {/* Collapsible FSRS Study Review Queue drawer */}
      {showLearning && (
        <AILearningDrawer
          activeWorkspaceId={activeWorkspaceId}
          activeNoteId={lockedNoteContext?.id ?? selectedNoteId}
          activeNoteTitle={lockedNoteContext?.title ?? selectedNoteTitle}
          onOpenNote={(noteId, blockId) => onOpenCitation({ noteId, blockId })}
          onStatsChange={(st) => setDueReviewCount(st.due)}
          onCoachWithMentor={(item: LearningItem, prereqs: LearningPrerequisiteHint[]) => {
            setShowLearning(false);
            handleLearningModeChange("mentor");
            const prereqText =
              prereqs.length > 0
                ? ` Also check prerequisite card(s): ${prereqs.map((p) => p.title).join(", ")}.`
                : "";
            void streamState.executeAsk(
              `Coach me step by step on "${item.conceptTitle}" (${item.promptText}).${prereqText}`,
              { learningMode: "mentor" },
            );
          }}
          onCheckWithAI={(item: LearningItem, learnerAnswer: string) => {
            setShowLearning(false);
            handleLearningModeChange("check");
            const expectedBlock =
              item.expectedKeyPoints.length > 0
                ? ` Expected key points: ${item.expectedKeyPoints.join("; ")}.`
                : "";
            void streamState.executeAsk(
              `Check my recall answer for "${item.conceptTitle}". Question: ${item.promptText} My answer: "${learnerAnswer}".${expectedBlock} Tell me what is accurate, any misconception or gap, and suggest whether I should rate Again, Hard, Good, or Easy.`,
              {
                learningMode: "check",
                scopeOverride: { mode: "selected", noteIds: [item.noteId] },
              },
            );
          }}
        />
      )}

      {/* Collapsible inspectable AI memory drawer */}
      {showMemory && (
        <AIMemoryDrawer
          activeWorkspaceId={activeWorkspaceId}
          activeWorkspaceTitle={activeWorkspaceTitle}
          memoryPaused={memoryPaused}
          onToggleMemoryPaused={() => {
            setMemoryPaused((prev) => {
              const next = !prev;
              updatePrefs((p) => ({ ...p, memoryPaused: next }));
              return next;
            });
          }}
        />
      )}

      {/* Collapsible local history drawer */}
      {showHistory && (
        <div className="max-h-52 shrink-0 overflow-y-auto border-b border-line bg-surface px-2.5 py-2 no-scrollbar">
          {convState.visibleConversations.length === 0 ? (
            <p className="px-1 py-2 text-xs text-muted">
              {lockedNoteContext ? "No conversations for this PDF yet." : "No saved conversations yet."}
            </p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {convState.visibleConversations.map((conv) => (
                <div
                  key={conv.id}
                  className={cn(
                    "group flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs",
                    conv.id === convState.activeConvId
                      ? "bg-tint font-medium text-accent"
                      : "text-ink hover:bg-tint",
                  )}
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left"
                    onClick={() => {
                      streamState.setStoppedPartial(null);
                      void convState.selectConversation(conv.id);
                    }}
                  >
                    {conv.title}
                  </button>
                  <IconButton
                    type="button"
                    size="xs"
                    aria-label="Delete conversation"
                    onClick={() => void convState.deleteConversationById(conv.id)}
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

      {/* Main conversation canvas */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3 no-scrollbar">
        {convState.messages.length === 0 && !streamState.isRunning && !streamState.abortedTrace && (
          <AIEmptyState
            activeWorkspaceTitle={lockedNoteContext?.title ?? activeWorkspaceTitle}
            recentConversations={convState.visibleConversations}
            hasAvailableProvider={providerState.availableProviders.length > 0}
            providerIdsLabel={
              providerState.providers.map((p) => p.id).join(", ") || "codex, claude, agy, gemini"
            }
            onSelectStarter={(mode, prompt, autoSend) => {
              handleLearningModeChange(mode);
              if (autoSend) {
                void streamState.executeAsk(prompt, { learningMode: mode });
              } else {
                setDraft(prompt);
              }
            }}
            onSelectConversation={(id) => {
              streamState.setStoppedPartial(null);
              void convState.selectConversation(id);
            }}
          />
        )}

        <div className="flex flex-col gap-4">
          {convState.visibleMessages.map(({ msg, idx }) => {
            if (msg.role === "user") {
              const isEditing = editingMsgId === msg.id;
              return (
                <div
                  key={msg.id}
                  className="group flex max-w-[92%] flex-col gap-1 self-end rounded-xl border border-line bg-tint px-3 py-2 text-nav leading-[1.5] text-ink"
                >
                  {isEditing ? (
                    <div className="flex flex-col gap-1.5">
                      <textarea
                        rows={2}
                        value={editingDraft}
                        onChange={(e) => setEditingDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            handleCommitEdit(msg.id);
                          } else if (e.key === "Escape") {
                            setEditingMsgId(null);
                          }
                        }}
                        className="min-w-[180px] resize-none rounded border border-line bg-surface p-1.5 text-nav text-ink focus:outline-none focus-visible:outline-2 focus-visible:outline-accent"
                      />
                      <div className="flex justify-end gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => setEditingMsgId(null)}
                        >
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          onClick={() => handleCommitEdit(msg.id)}
                        >
                          Save & Rerun
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start gap-1.5">
                      <p className="whitespace-pre-wrap break-words">{msg.contentText}</p>
                      {!streamState.isRunning && (
                        <IconButton
                          type="button"
                          size="xs"
                          aria-label="Edit and rerun prompt"
                          title="Edit & rerun from here"
                          onClick={() => {
                            setEditingMsgId(msg.id);
                            setEditingDraft(msg.contentText);
                          }}
                          className="shrink-0 opacity-0 group-hover:opacity-100"
                        >
                          <Pencil size={11} />
                        </IconButton>
                      )}
                    </div>
                  )}
                </div>
              );
            }

            const canRetry = idx > 0 && convState.messages[idx - 1]?.role === "user";
            const msgTrace = streamState.traceByMsg[msg.id];
            const recoveryActions: AIRecoveryAction[] = [];
            if (
              msgTrace
              && msgTrace.scopeMode !== "general"
              && msgTrace.evidence.length === 0
              && !streamState.isRunning
            ) {
              const isPdfUnindexed =
                msgTrace.retrievalStats?.retrievalStrategy === "pdf_not_indexed"
                || (Boolean(lockedNoteContext) && pdfIndexStatus && pdfIndexStatus.status !== "indexed");
              if (isPdfUnindexed && onTriggerPdfIndex) {
                recoveryActions.push({
                  id: "index-pdf",
                  label: pdfIndexStatus?.status === "indexing" ? "Indexing PDF…" : "Index PDF now",
                  disabled: pdfIndexStatus?.status === "indexing",
                  onClick: onTriggerPdfIndex,
                });
              }
              if (lockedNoteContext?.activePage && lockedNoteContext.activePage > 0) {
                const pg = lockedNoteContext.activePage;
                recoveryActions.push({
                  id: "ask-active-page",
                  label: `Ask about p.${pg}`,
                  onClick: () => {
                    void streamState.executeAsk(`Jelaskan isi halaman ${pg} di dokumen ini.`);
                  },
                });
              }
              if (strictNotesOnly && canRetry) {
                recoveryActions.push({
                  id: "allow-general",
                  label: "Include general context",
                  onClick: () => handleStrictNotesOnlyChange(false),
                });
              }
            }
            return (
              <AIMessageCard
                key={msg.id}
                message={msg}
                isLatest={msg.id === convState.lastAssistantId}
                retrievedList={streamState.lastEvidenceByMsg[msg.id] ?? []}
                timing={streamState.timingByMsg[msg.id]}
                trace={msgTrace}
                recoveryActions={recoveryActions.length > 0 ? recoveryActions : undefined}
                saving={streamState.savingMsgId === msg.id}
                savedFeedback={streamState.savedFeedbackByMsg[msg.id] ?? null}
                fsrsAddedCount={streamState.fsrsFeedbackByMsg[msg.id]}
                disabledActions={streamState.isRunning}
                canRetry={canRetry}
                canPlaceOnWhiteboard={Boolean(activeWorkspaceId && onPlaceSavedCard)}
                onOpenCitation={openCitation}
                onOpenMemory={openMemoryDrawer}
                onOpenEvidenceChunk={openEvidenceChunk}
                onSaveAsCard={(placeOnWhiteboard) =>
                  void streamState.handleSaveAsCard(msg, idx, placeOnWhiteboard)}
                onAddQuizToFSRS={(cards) => void streamState.handleAddQuizToFSRS(msg, cards)}
                onRetry={() => handleRetryAssistantAt(idx)}
                onFork={() => void convState.forkAtMessage(msg.id)}
                onFollowupChip={(mode, prompt) => {
                  handleLearningModeChange(mode);
                  void streamState.executeAsk(prompt, { learningMode: mode });
                }}
              />
            );
          })}

          {/* Structured live activity trace + incremental streaming answer preview */}
          {streamState.activeTrace && (
            <div className="flex flex-col gap-2.5 py-1 text-nav">
              <AIActivityTrace
                variant="live"
                trace={streamState.activeTrace}
                onStop={streamState.handleStop}
                onOpenEvidenceChunk={openEvidenceChunk}
              />
              {streamState.streamingPreview?.hasContent && (
                <div className="flex flex-col gap-2 text-ink">
                  {streamState.streamingPreview.claims.map((claimText, idx) => (
                    <AIMarkdownContent key={`draft-claim-${idx}`} text={claimText} />
                  ))}
                  {streamState.streamingPreview.generalClaims.map((gcText, idx) => (
                    <AIMarkdownContent key={`draft-general-${idx}`} text={gcText} />
                  ))}
                  {streamState.streamingPreview.missingInformation.length > 0 && (
                    <div className="rounded-lg border border-line bg-tint/70 px-2.5 py-1.5 text-xs text-muted">
                      {streamState.streamingPreview.missingInformation.join(" ")}
                    </div>
                  )}
                  {contextState.effectiveScope.mode !== "general" && (
                    <span className="text-2xs text-muted">
                      Drafting · citations will be verified automatically
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {!streamState.activeTrace && streamState.abortedTrace && (
            <AIActivityTrace
              variant="settled"
              trace={streamState.abortedTrace}
              onOpenEvidenceChunk={openEvidenceChunk}
            />
          )}

          {errorText && (
            <div className="flex items-start gap-2 rounded-lg border border-line bg-tint p-2.5 text-xs text-ink">
              <AlertCircle size={14} className="mt-0.5 shrink-0 text-danger" />
              <span className="leading-relaxed">{errorText}</span>
            </div>
          )}

          <div ref={listEndRef} />
        </div>
      </div>

      {/* Compact auth-required banner only when active CLI needs login */}
      {needsAuthBanner && providerState.activeProviderStatus && (
        <div className="mx-3 mb-1.5 flex items-start justify-between gap-2 rounded-md border border-line bg-tint px-2.5 py-1.5 text-xs text-muted">
          <div className="flex items-start gap-1.5">
            <AlertCircle size={13} className="mt-0.5 shrink-0 text-danger" />
            <div className="flex flex-col gap-0.5">
              <span className="font-medium text-ink">
                {providerState.activeProviderStatus.reason
                  || `${providerState.activeProviderStatus.displayName} needs sign-in`}
              </span>
              {providerState.activeProviderStatus.recovery && (
                <span>{providerState.activeProviderStatus.recovery}</span>
              )}
            </div>
          </div>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={providerState.probingProviderId === providerState.activeProviderStatus.id}
            onClick={() =>
              void providerState.runProbeForProvider(providerState.activeProviderStatus!.id, true)}
          >
            {providerState.probingProviderId === providerState.activeProviderStatus.id
              ? "Checking…"
              : "Retry"}
          </Button>
        </div>
      )}

      {/* Prompt composer with Context Chips, Learning Modes, /slash, @context & vision */}
      <AIComposer
        draft={draft}
        learningMode={learningMode}
        strictNotesOnly={strictNotesOnly}
        includeLibraryWhenEmpty={includeLibraryWhenEmpty}
        lockedContext={Boolean(lockedNoteContext)}
        contextChips={contextState.contextChips}
        running={streamState.isRunning}
        queuedFollowup={streamState.queuedFollowup}
        canContinueStopped={
          Boolean(streamState.stoppedPartial) && contextState.effectiveScope.mode === "general"
        }
        supportsImages={providerState.supportsImages}
        attachments={stagedAttachments}
        onDraftChange={setDraft}
        onLearningModeChange={handleLearningModeChange}
        onStrictNotesOnlyChange={handleStrictNotesOnlyChange}
        onToggleLibraryFallback={() => setIncludeLibraryWhenEmpty((v) => !v)}
        onRemoveContextChip={contextState.handleRemoveContextChip}
        onToggleCardContext={contextState.handleToggleCardContext}
        onSelectWhiteboardContext={contextState.handleSelectWhiteboardContext}
        onAddAttachment={(att) => {
          setErrorText(null);
          setStagedAttachments((prev) => [...prev, att]);
        }}
        onRemoveAttachment={(id) =>
          setStagedAttachments((prev) => prev.filter((item) => item.id !== id))
        }
        onAttachmentError={(msg) => setErrorText(msg)}
        onSubmit={handleSubmitComposer}
        onStop={streamState.handleStop}
        onClearQueued={streamState.clearQueued}
        onContinueStopped={() => {
          if (streamState.isRunning) return;
          streamState.setStoppedPartial(null);
          void streamState.executeAsk(CONTINUE_STOPPED_PROMPT);
        }}
      />
    </div>
  );
}
