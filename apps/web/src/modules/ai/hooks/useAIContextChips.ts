import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AILearningMode } from "../../../platform/api/ai-api";
import { resolveRetrievalScope, type AIContextChip } from "../model/ai-context";
import { isAILearningMode } from "../model/ai-learning-modes";

export type LockedNoteContext = { id: string; title: string; activePage?: number };

export type PendingAIContext = {
  noteId?: string;
  noteTitle?: string;
  quote?: string;
  prompt?: string;
  mode?: AILearningMode;
  token: number;
};

type Options = {
  activeWorkspaceId?: string;
  activeWorkspaceTitle?: string;
  selectedNoteId?: string | null;
  selectedNoteTitle?: string;
  lockedNoteContext?: LockedNoteContext;
  pendingContext?: PendingAIContext | null;
  onConsumePendingContext?: () => void;
  strictNotesOnly: boolean;
  includeLibraryWhenEmpty: boolean;
  onApplyLearningMode: (mode: AILearningMode) => void;
  onApplyDraft: (prompt: string) => void;
};

export function useAIContextChips({
  activeWorkspaceId,
  activeWorkspaceTitle,
  selectedNoteId,
  selectedNoteTitle,
  lockedNoteContext,
  pendingContext,
  onConsumePendingContext,
  strictNotesOnly,
  includeLibraryWhenEmpty,
  onApplyLearningMode,
  onApplyDraft,
}: Options) {
  const [contextChips, setContextChips] = useState<AIContextChip[]>(() =>
    lockedNoteContext
      ? [{ kind: "card", id: lockedNoteContext.id, title: lockedNoteContext.title, auto: true, locked: true }]
      : [],
  );

  const dismissedAutoKeysRef = useRef<Set<string>>(new Set());
  const lastConsumedTokenRef = useRef<number>(0);

  const effectiveScope = useMemo(
    () =>
      resolveRetrievalScope({
        chips: contextChips,
        strictNotesOnly,
        includeLibraryWhenEmpty,
        activePage: lockedNoteContext?.activePage,
      }),
    [contextChips, includeLibraryWhenEmpty, lockedNoteContext?.activePage, strictNotesOnly],
  );

  // Sync locked single-card context, or active whiteboard / card page as a removable auto chip
  useEffect(() => {
    if (lockedNoteContext) {
      setContextChips((prev) => {
        const quotes = prev.filter((c) => c.kind === "quote");
        return [
          {
            kind: "card",
            id: lockedNoteContext.id,
            title: lockedNoteContext.title,
            auto: true,
            locked: true,
          },
          ...quotes,
        ];
      });
      return;
    }

    setContextChips((prev) => {
      const manual = prev.filter((c) => c.kind === "quote" || !c.auto);
      if (activeWorkspaceId) {
        const autoKey = `wb:${activeWorkspaceId}`;
        const alreadyManual = manual.some(
          (c) => c.kind === "whiteboard" && c.id === activeWorkspaceId,
        );
        if (alreadyManual || dismissedAutoKeysRef.current.has(autoKey)) {
          return manual;
        }
        return [
          {
            kind: "whiteboard",
            id: activeWorkspaceId,
            title: activeWorkspaceTitle || "Active whiteboard",
            auto: true,
          },
          ...manual,
        ];
      }
      if (selectedNoteId && selectedNoteTitle) {
        const autoKey = `card:${selectedNoteId}`;
        const alreadyManual = manual.some(
          (c) => c.kind === "card" && c.id === selectedNoteId,
        );
        if (alreadyManual || dismissedAutoKeysRef.current.has(autoKey)) {
          return manual;
        }
        return [
          {
            kind: "card",
            id: selectedNoteId,
            title: selectedNoteTitle,
            auto: true,
          },
          ...manual,
        ];
      }
      return manual;
    });
  }, [activeWorkspaceId, activeWorkspaceTitle, lockedNoteContext, selectedNoteId, selectedNoteTitle]);

  // Consume "Ask AI" deep context from Note Selection Toolbar or Canvas
  useEffect(() => {
    if (!pendingContext || pendingContext.token <= lastConsumedTokenRef.current) return;
    lastConsumedTokenRef.current = pendingContext.token;

    if (pendingContext.mode && isAILearningMode(pendingContext.mode)) {
      onApplyLearningMode(pendingContext.mode);
    }

    setContextChips((prev) => {
      let next = [...prev];
      if (pendingContext.noteId) {
        const exists = next.some(
          (c) => c.kind === "card" && c.id === pendingContext.noteId,
        );
        if (!exists) {
          next = [
            ...next,
            {
              kind: "card",
              id: pendingContext.noteId,
              title: pendingContext.noteTitle || "Selected card",
            },
          ];
        }
      }
      const trimmedQuote = pendingContext.quote?.trim();
      if (trimmedQuote) {
        next = [
          ...next,
          {
            kind: "quote",
            id: `quote_${pendingContext.token}`,
            text: trimmedQuote,
            sourceTitle: pendingContext.noteTitle,
          },
        ];
      }
      return next;
    });

    if (pendingContext.prompt) {
      onApplyDraft(pendingContext.prompt);
    }
    onConsumePendingContext?.();
  }, [onApplyDraft, onApplyLearningMode, onConsumePendingContext, pendingContext]);

  const handleRemoveContextChip = useCallback((chip: AIContextChip) => {
    if (chip.kind !== "quote" && chip.locked) return;
    if (chip.kind === "whiteboard" && chip.auto) {
      dismissedAutoKeysRef.current.add(`wb:${chip.id}`);
    } else if (chip.kind === "card" && chip.auto) {
      dismissedAutoKeysRef.current.add(`card:${chip.id}`);
    }
    setContextChips((prev) =>
      prev.filter((c) => !(c.kind === chip.kind && c.id === chip.id)),
    );
  }, []);

  const handleToggleCardContext = useCallback((card: { id: string; title: string }) => {
    setContextChips((prev) => {
      const exists = prev.some((c) => c.kind === "card" && c.id === card.id);
      if (exists) {
        return prev.filter((c) => !(c.kind === "card" && c.id === card.id));
      }
      return [...prev, { kind: "card", id: card.id, title: card.title }];
    });
  }, []);

  const handleSelectWhiteboardContext = useCallback((board: { id: string; title: string }) => {
    setContextChips((prev) => {
      const exists = prev.some((c) => c.kind === "whiteboard" && c.id === board.id);
      const withoutBoards = prev.filter((c) => c.kind !== "whiteboard");
      if (exists) return withoutBoards;
      return [{ kind: "whiteboard", id: board.id, title: board.title }, ...withoutBoards];
    });
  }, []);

  const clearQuoteChips = useCallback(() => {
    setContextChips((prev) => prev.filter((c) => c.kind !== "quote"));
  }, []);

  return {
    contextChips,
    effectiveScope,
    handleRemoveContextChip,
    handleToggleCardContext,
    handleSelectWhiteboardContext,
    clearQuoteChips,
  };
}
