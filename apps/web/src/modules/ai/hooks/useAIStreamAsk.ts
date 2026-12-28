import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  askAIConversationStream,
  createAIConversation,
  type AIConversation,
  type AILearningMode,
  type AIMessage,
  type AIThinkingEffort,
  type CLIProviderID,
  type EvidenceChunk,
  type RetrievalScope,
} from "../../../platform/api/ai-api";
import { createLearningItem } from "../../../platform/api/learning-api";
import { createNote } from "../../../platform/api/note-api";
import type { StagedAIAttachment } from "../components/AIComposer";
import type { AIMessageTiming } from "../components/AIMessageCard";
import {
  createInitialRunTrace,
  reduceRunTrace,
  type AIRunTrace,
  type AIRunTraceAction,
} from "../model/ai-activity";
import { buildCardDocumentFromAIMessage } from "../model/ai-card-doc";
import type { ExtractedQuizCard } from "../model/ai-quiz-extract";
import { extractStreamingAnswerPreview } from "../model/ai-stream-preview";

type Options = {
  activeConvId: string | null;
  setActiveConvId: (id: string | null) => void;
  messages: AIMessage[];
  setMessages: React.Dispatch<React.SetStateAction<AIMessage[]>>;
  setConversations: React.Dispatch<React.SetStateAction<AIConversation[]>>;
  effectiveScope: RetrievalScope;
  learningMode: AILearningMode;
  memoryPaused: boolean;
  selectedProvider: CLIProviderID | "";
  selectedModel: string;
  selectedEffort: AIThinkingEffort;
  activeWorkspaceId?: string;
  fallbackNoteId?: string | null;
  runProbeForProvider: (id: CLIProviderID, force?: boolean) => Promise<void>;
  onError: (msg: string | null) => void;
  onRestoreDraft: (text: string) => void;
  onSavedCard?: (noteId: string) => void;
  onPlaceSavedCard?: (noteId: string) => void;
  onFSRSAdded?: (addedCount: number) => void;
};

export type ExecuteAskOptions = {
  truncateFromMessageId?: string;
  restoreDraftOnError?: boolean;
  attachments?: StagedAIAttachment[];
  learningMode?: AILearningMode;
  scopeOverride?: RetrievalScope;
};

export function useAIStreamAsk({
  activeConvId,
  setActiveConvId,
  messages,
  setMessages,
  setConversations,
  effectiveScope,
  learningMode,
  memoryPaused,
  selectedProvider,
  selectedModel,
  selectedEffort,
  activeWorkspaceId,
  fallbackNoteId,
  runProbeForProvider,
  onError,
  onRestoreDraft,
  onSavedCard,
  onPlaceSavedCard,
  onFSRSAdded,
}: Options) {
  const [queuedFollowup, setQueuedFollowup] = useState<string | null>(null);
  const [activeTrace, setActiveTrace] = useState<AIRunTrace | null>(null);
  const [abortedTrace, setAbortedTrace] = useState<AIRunTrace | null>(null);
  const [traceByMsg, setTraceByMsg] = useState<Record<string, AIRunTrace>>({});
  const [streamText, setStreamText] = useState("");
  const [stoppedPartial, setStoppedPartial] = useState<string | null>(null);
  const [lastEvidenceByMsg, setLastEvidenceByMsg] = useState<Record<string, EvidenceChunk[]>>({});
  const [timingByMsg, setTimingByMsg] = useState<Record<string, AIMessageTiming>>({});
  const [savingMsgId, setSavingMsgId] = useState<string | null>(null);
  const [savedFeedbackByMsg, setSavedFeedbackByMsg] = useState<
    Record<string, "card" | "whiteboard">
  >({});
  const [fsrsFeedbackByMsg, setFsrsFeedbackByMsg] = useState<Record<string, number>>({});

  const abortRef = useRef<AbortController | null>(null);
  const queuedRef = useRef<string | null>(null);
  const streamTextRef = useRef("");
  const activeTraceRef = useRef<AIRunTrace | null>(null);
  const pendingThoughtRef = useRef("");
  const pendingDeltaLenRef = useRef(0);
  const streamRafRef = useRef<number | null>(null);

  const isRunning = activeTrace?.status === "running";

  const dispatchTrace = useCallback((action: AIRunTraceAction) => {
    const cur = activeTraceRef.current;
    if (!cur) return;
    const next = reduceRunTrace(cur, action);
    activeTraceRef.current = next;
    setActiveTrace(next);
  }, []);

  const flushBufferedStream = useCallback(() => {
    if (streamRafRef.current !== null) {
      window.cancelAnimationFrame(streamRafRef.current);
      streamRafRef.current = null;
    }
    const nowMs = Date.now();
    let cur = activeTraceRef.current;
    let changed = false;
    if (pendingThoughtRef.current && cur) {
      cur = reduceRunTrace(cur, { type: "thought", text: pendingThoughtRef.current, nowMs });
      pendingThoughtRef.current = "";
      changed = true;
    }
    if (pendingDeltaLenRef.current > 0 && cur) {
      cur = reduceRunTrace(cur, { type: "delta", lengthDelta: pendingDeltaLenRef.current, nowMs });
      pendingDeltaLenRef.current = 0;
      changed = true;
    }
    if (changed && cur) {
      activeTraceRef.current = cur;
      setActiveTrace(cur);
    }
    setStreamText(streamTextRef.current);
  }, []);

  const scheduleStreamFlush = useCallback(() => {
    if (streamRafRef.current !== null) return;
    streamRafRef.current = window.requestAnimationFrame(() => {
      streamRafRef.current = null;
      flushBufferedStream();
    });
  }, [flushBufferedStream]);

  useEffect(() => () => {
    if (streamRafRef.current !== null) {
      window.cancelAnimationFrame(streamRafRef.current);
      streamRafRef.current = null;
    }
    abortRef.current?.abort();
  }, []);

  const clearQueued = useCallback(() => {
    queuedRef.current = null;
    setQueuedFollowup(null);
  }, []);

  const queueNextQuestion = useCallback((fullQuestion: string, displayQuestion: string) => {
    queuedRef.current = fullQuestion;
    setQueuedFollowup(displayQuestion);
  }, []);

  const resetStreamForNewThread = useCallback(() => {
    abortRef.current?.abort();
    if (streamRafRef.current !== null) {
      window.cancelAnimationFrame(streamRafRef.current);
      streamRafRef.current = null;
    }
    pendingThoughtRef.current = "";
    pendingDeltaLenRef.current = 0;
    clearQueued();
    activeTraceRef.current = null;
    setActiveTrace(null);
    setAbortedTrace(null);
    setStreamText("");
    streamTextRef.current = "";
    setStoppedPartial(null);
  }, [clearQueued]);

  const handleStop = useCallback(() => {
    clearQueued();
    flushBufferedStream();
    const partial = streamTextRef.current.trim();
    if (partial) {
      setStoppedPartial(partial);
    }
    if (activeTraceRef.current) {
      const stopped = reduceRunTrace(activeTraceRef.current, { type: "stop", nowMs: Date.now() });
      setAbortedTrace(stopped);
    }
    abortRef.current?.abort();
    abortRef.current = null;
    activeTraceRef.current = null;
    setActiveTrace(null);
    setStreamText("");
    streamTextRef.current = "";
  }, [clearQueued, flushBufferedStream]);

  const executeAsk = useCallback(
    async (question: string, options?: ExecuteAskOptions) => {
      onError(null);
      setAbortedTrace(null);
      setStreamText("");
      streamTextRef.current = "";
      pendingThoughtRef.current = "";
      pendingDeltaLenRef.current = 0;
      setStoppedPartial(null);

      const scope = options?.scopeOverride ?? effectiveScope;
      const modeToSend = options?.learningMode ?? learningMode;
      const controller = new AbortController();
      abortRef.current = controller;

      const initialTrace = createInitialRunTrace({
        scopeMode: scope.mode,
        nowMs: Date.now(),
      });
      activeTraceRef.current = initialTrace;
      setActiveTrace(initialTrace);

      let succeeded = false;
      try {
        const trimmedModel = selectedModel.trim();
        let convId = activeConvId;
        if (!convId) {
          const created = await createAIConversation({
            scope,
            ...(selectedProvider ? { providerId: selectedProvider } : {}),
            ...(trimmedModel ? { modelName: trimmedModel } : {}),
          });
          convId = created.id;
          setActiveConvId(created.id);
          setConversations((prev) => [created, ...prev]);
        }

        const res = await askAIConversationStream(
          convId,
          {
            question,
            scope,
            learningMode: modeToSend,
            ...(memoryPaused ? { memoryPaused: true } : {}),
            ...(selectedProvider ? { providerId: selectedProvider } : {}),
            ...(trimmedModel ? { modelName: trimmedModel } : {}),
            ...(selectedEffort ? { thinkingEffort: selectedEffort } : {}),
            ...(options?.truncateFromMessageId
              ? { truncateFromMessageId: options.truncateFromMessageId }
              : {}),
            ...(options?.attachments && options.attachments.length > 0
              ? {
                  attachments: options.attachments.map(({ label, mimeType, dataBase64 }) => ({
                    label,
                    mimeType,
                    dataBase64,
                  })),
                }
              : {}),
          },
          {
            onStage: (stage) => {
              flushBufferedStream();
              dispatchTrace({ type: "stage", stage, nowMs: Date.now() });
            },
            onStep: (step) => {
              flushBufferedStream();
              dispatchTrace({ type: "step", step, nowMs: Date.now() });
            },
            onEvidence: (ev, meta) => {
              flushBufferedStream();
              dispatchTrace({
                type: "evidence",
                evidence: ev,
                stats: meta?.stats,
                hasSufficientSignal: meta?.hasSufficientSignal,
                nowMs: Date.now(),
              });
            },
            onThought: (text) => {
              pendingThoughtRef.current += text;
              scheduleStreamFlush();
            },
            onActivity: (label) => {
              dispatchTrace({ type: "activity", label, nowMs: Date.now() });
            },
            onDelta: (chunk) => {
              streamTextRef.current += chunk;
              pendingDeltaLenRef.current += chunk.length;
              scheduleStreamFlush();
            },
            onUsage: (usage) => {
              dispatchTrace({ type: "usage", usage });
            },
          },
          controller.signal,
        );

        flushBufferedStream();
        succeeded = true;
        const settledTrace = activeTraceRef.current
          ? reduceRunTrace(activeTraceRef.current, {
              type: "complete",
              nowMs: Date.now(),
              evidence: res.evidence,
              retrievalStats: res.retrievalStats,
              ttftMs: res.ttftMs,
              usage: res.usage,
              verifiedClaims: res.assistantMessage.structured?.claims?.length ?? 0,
              droppedClaims: res.assistantMessage.structured?.droppedClaims ?? 0,
              answerStatus: res.assistantMessage.status,
            })
          : null;

        setMessages((prev) => {
          if (options?.truncateFromMessageId) {
            const cutIdx = prev.findIndex((m) => m.id === options.truncateFromMessageId);
            const prefix = cutIdx >= 0 ? prev.slice(0, cutIdx) : prev;
            return [...prefix, res.userMessage, res.assistantMessage];
          }
          return [...prev, res.userMessage, res.assistantMessage];
        });
        setLastEvidenceByMsg((prev) => ({
          ...prev,
          [res.assistantMessage.id]: res.evidence ?? [],
        }));
        if (settledTrace) {
          setTraceByMsg((prev) => ({
            ...prev,
            [res.assistantMessage.id]: settledTrace,
          }));
        }
        setTimingByMsg((prev) => ({
          ...prev,
          [res.assistantMessage.id]: {
            generateMs: res.generateMs,
            ttftMs: res.ttftMs,
          },
        }));
        setConversations((prev) => {
          const rest = prev.filter((c) => c.id !== res.conversation.id);
          return [res.conversation, ...rest];
        });
      } catch (err) {
        if (controller.signal.aborted) {
          return;
        }
        if (options?.restoreDraftOnError) {
          onRestoreDraft(question);
        }
        const message = err instanceof Error ? err.message : "AI request failed.";
        if (activeTraceRef.current) {
          setAbortedTrace(
            reduceRunTrace(activeTraceRef.current, {
              type: "fail",
              error: message,
              nowMs: Date.now(),
            }),
          );
        }
        onError(message);
        if (selectedProvider && /sign-in|login|auth/i.test(message)) {
          void runProbeForProvider(selectedProvider, true);
        }
      } finally {
        if (streamRafRef.current !== null) {
          window.cancelAnimationFrame(streamRafRef.current);
          streamRafRef.current = null;
        }
        pendingThoughtRef.current = "";
        pendingDeltaLenRef.current = 0;
        abortRef.current = null;
        activeTraceRef.current = null;
        setActiveTrace(null);
        setStreamText("");
        streamTextRef.current = "";
        if (succeeded && queuedRef.current) {
          const nextQuestion = queuedRef.current;
          queuedRef.current = null;
          setQueuedFollowup(null);
          window.setTimeout(() => {
            void executeAsk(nextQuestion, { restoreDraftOnError: true });
          }, 0);
        }
      }
    },
    [
      activeConvId,
      dispatchTrace,
      effectiveScope,
      flushBufferedStream,
      learningMode,
      memoryPaused,
      onError,
      onRestoreDraft,
      runProbeForProvider,
      scheduleStreamFlush,
      selectedEffort,
      selectedModel,
      selectedProvider,
      setActiveConvId,
      setConversations,
      setMessages,
    ],
  );

  const handleSaveAsCard = useCallback(
    async (assistantMsg: AIMessage, index: number, placeOnWhiteboard: boolean) => {
      if (savingMsgId) return;
      setSavingMsgId(assistantMsg.id);
      onError(null);
      try {
        const priorUser = index > 0 && messages[index - 1]?.role === "user"
          ? messages[index - 1].contentText
          : "AI Answer";
        const doc = buildCardDocumentFromAIMessage(priorUser, assistantMsg);
        const created = await createNote(doc, { kind: "note" });
        if (placeOnWhiteboard && onPlaceSavedCard) {
          onPlaceSavedCard(created.id);
        } else {
          onSavedCard?.(created.id);
        }
        const feedbackKind = placeOnWhiteboard ? "whiteboard" : "card";
        setSavedFeedbackByMsg((prev) => ({ ...prev, [assistantMsg.id]: feedbackKind }));
        window.setTimeout(() => {
          setSavedFeedbackByMsg((prev) => {
            if (prev[assistantMsg.id] !== feedbackKind) return prev;
            const copy = { ...prev };
            delete copy[assistantMsg.id];
            return copy;
          });
        }, 2200);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Failed to save answer as card.");
      } finally {
        setSavingMsgId(null);
      }
    },
    [messages, onError, onPlaceSavedCard, onSavedCard, savingMsgId],
  );

  const handleAddQuizToFSRS = useCallback(
    async (assistantMsg: AIMessage, cards: ExtractedQuizCard[]) => {
      if (cards.length === 0 || savingMsgId) return;
      const citedNoteId =
        assistantMsg.citations.find((c) => c.noteId)?.noteId
        ?? fallbackNoteId
        ?? "";
      if (!citedNoteId) {
        onError("Open or cite a source Card first to save quiz items to FSRS.");
        return;
      }
      setSavingMsgId(assistantMsg.id);
      onError(null);
      try {
        let added = 0;
        for (const card of cards) {
          await createLearningItem({
            ...(activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
            noteId: citedNoteId,
            conceptTitle: card.conceptTitle,
            promptText: card.promptText,
            expectedKeyPoints: card.expectedKeyPoints,
            itemKind: "recall",
          });
          added++;
        }
        setFsrsFeedbackByMsg((prev) => ({ ...prev, [assistantMsg.id]: added }));
        onFSRSAdded?.(added);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Failed to add quiz cards to FSRS.");
      } finally {
        setSavingMsgId(null);
      }
    },
    [activeWorkspaceId, fallbackNoteId, onError, onFSRSAdded, savingMsgId],
  );

  const streamingPreview = useMemo(
    () =>
      streamText
        ? extractStreamingAnswerPreview(
            streamText,
            effectiveScope.mode === "general" ? "general" : "grounded",
          )
        : null,
    [effectiveScope.mode, streamText],
  );

  return {
    isRunning,
    queuedFollowup,
    activeTrace,
    abortedTrace,
    traceByMsg,
    streamText,
    stoppedPartial,
    setStoppedPartial,
    lastEvidenceByMsg,
    timingByMsg,
    savingMsgId,
    savedFeedbackByMsg,
    fsrsFeedbackByMsg,
    streamingPreview,
    clearQueued,
    queueNextQuestion,
    resetStreamForNewThread,
    handleStop,
    executeAsk,
    handleSaveAsCard,
    handleAddQuizToFSRS,
  };
}
