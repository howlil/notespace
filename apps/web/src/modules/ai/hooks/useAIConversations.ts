import { useCallback, useMemo, useState } from "react";
import {
  deleteAIConversation,
  forkAIConversation,
  getAIConversation,
  type AIConversation,
  type AIMessage,
} from "../../../platform/api/ai-api";

type Options = {
  lockedNoteId?: string;
  isRunning: boolean;
  onError: (msg: string | null) => void;
  onBeforeSwitch?: () => void;
};

export function useAIConversations({
  lockedNoteId,
  isRunning,
  onError,
  onBeforeSwitch,
}: Options) {
  const [conversations, setConversations] = useState<AIConversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AIMessage[]>([]);
  const [searchQuery, setSearchQuery] = useState("");

  const visibleConversations = useMemo(() => {
    if (!lockedNoteId) return conversations;
    return conversations.filter((c) => c.selectedNoteIds?.includes(lockedNoteId));
  }, [conversations, lockedNoteId]);

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const visibleMessages = useMemo(() => {
    if (!normalizedSearch) {
      return messages.map((msg, idx) => ({ msg, idx }));
    }
    return messages
      .map((msg, idx) => ({ msg, idx }))
      .filter(({ msg }) => msg.contentText.toLowerCase().includes(normalizedSearch));
  }, [messages, normalizedSearch]);

  const lastAssistantId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "assistant") return messages[i].id;
    }
    return null;
  }, [messages]);

  const selectConversation = useCallback(
    async (id: string) => {
      onError(null);
      onBeforeSwitch?.();
      try {
        const detail = await getAIConversation(id);
        setActiveConvId(detail.conversation.id);
        setMessages(detail.messages);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Failed to load conversation.");
      }
    },
    [onBeforeSwitch, onError],
  );

  const deleteConversationById = useCallback(
    async (id: string) => {
      try {
        await deleteAIConversation(id);
        setConversations((prev) => prev.filter((c) => c.id !== id));
        if (activeConvId === id) {
          setActiveConvId(null);
          setMessages([]);
        }
      } catch (err) {
        onError(err instanceof Error ? err.message : "Failed to delete conversation.");
      }
    },
    [activeConvId, onError],
  );

  const forkAtMessage = useCallback(
    async (messageId: string) => {
      if (!activeConvId || isRunning) return;
      onError(null);
      try {
        const forked = await forkAIConversation(activeConvId, messageId);
        setActiveConvId(forked.conversation.id);
        setMessages(forked.messages);
        setConversations((prev) => [forked.conversation, ...prev]);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Failed to fork conversation.");
      }
    },
    [activeConvId, isRunning, onError],
  );

  const resetActiveThread = useCallback(() => {
    setActiveConvId(null);
    setMessages([]);
  }, []);

  return {
    conversations,
    setConversations,
    activeConvId,
    setActiveConvId,
    messages,
    setMessages,
    searchQuery,
    setSearchQuery,
    visibleConversations,
    visibleMessages,
    lastAssistantId,
    selectConversation,
    deleteConversationById,
    forkAtMessage,
    resetActiveThread,
  };
}
