import { APIError, json, request } from "./client";

export type CLIProviderID = "codex" | "claude" | "gemini" | "copilot";

export type AIProviderStatus = {
  id: CLIProviderID;
  displayName: string;
  available: boolean;
  binaryPath?: string;
  version?: string;
  reason?: string;
};

export type RetrievalScopeMode = "selected" | "whiteboard" | "library" | "general" | "hybrid";

export type RetrievalScope = {
  mode: RetrievalScopeMode;
  workspaceId?: string;
  noteIds?: string[];
};

export type EvidenceChunk = {
  evidenceId: string;
  chunkId: string;
  sourceKind: string;
  workspaceId?: string;
  noteId?: string;
  elementId?: string;
  title: string;
  headingPath: string[];
  blockIds?: string[];
  pageNumber?: number;
  startSeconds?: number;
  endSeconds?: number;
  content: string;
  contentHash: string;
  sourceRevision: number;
  sourceSha256?: string;
  score: number;
  signals: string[];
};

export type RetrieveStats = {
  latencyMs: number;
  syncedNotes: number;
  syncedWorkspaces: number;
  candidateCount: number;
  activeChannels: string[];
};

export type RetrieveResponse = {
  query: string;
  scope: RetrievalScope;
  evidence: EvidenceChunk[];
  hasSufficientSignal: boolean;
  stats: RetrieveStats;
};

export type AIConversation = {
  id: string;
  title: string;
  scopeMode: RetrievalScopeMode;
  workspaceId?: string;
  selectedNoteIds?: string[];
  providerId?: CLIProviderID;
  modelName?: string;
  createdAt: string;
  updatedAt: string;
};

export type AIClaim = {
  text: string;
  evidence: string[];
  quote?: string;
};

export type AIGeneralClaim = {
  text: string;
};

export type AIStructuredAnswer = {
  status: "supported" | "partial" | "insufficient" | "general" | "error";
  claims: AIClaim[];
  generalClaims?: AIGeneralClaim[];
  missingInformation?: string[];
  droppedClaims?: number;
  verificationFailure?: string;
};

export type AICitation = {
  id: string;
  messageId: string;
  evidenceLabel: string;
  chunkId: string;
  sourceKind: string;
  workspaceId?: string;
  noteId?: string;
  elementId?: string;
  blockIds?: string[];
  pageNumber?: number;
  startSeconds?: number;
  title: string;
  quote?: string;
  sourceRevision: number;
  sourceSha256?: string;
  isStale?: boolean;
  isTrashed?: boolean;
};

export type AIMessage = {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  status: "supported" | "partial" | "insufficient" | "general" | "error";
  contentText: string;
  structured: AIStructuredAnswer;
  providerId?: CLIProviderID;
  modelName?: string;
  scope: RetrievalScope;
  citations: AICitation[];
  createdAt: string;
};

export type AIConversationDetail = {
  conversation: AIConversation;
  messages: AIMessage[];
};

export type AIAskRequest = {
  question: string;
  scope: RetrievalScope;
  providerId?: CLIProviderID;
  modelName?: string;
  limit?: number;
};

export type AIAskResponse = {
  conversation: AIConversation;
  userMessage: AIMessage;
  assistantMessage: AIMessage;
  evidence: EvidenceChunk[];
  retrievalStats: RetrieveStats;
  generateMs: number;
};

export type AIAskStage = "retrieving" | "generating" | "verifying";

export type AIStreamCallbacks = {
  onStage?: (stage: AIAskStage, providerId?: CLIProviderID) => void;
  onEvidence?: (evidence: EvidenceChunk[]) => void;
};

export async function listAIProviders(): Promise<AIProviderStatus[]> {
  const res = await request<{ providers: AIProviderStatus[] }>("/api/ai/providers");
  return res.providers ?? [];
}

export async function listAIConversations(): Promise<AIConversation[]> {
  const res = await request<{ conversations: AIConversation[] }>("/api/ai/conversations");
  return res.conversations ?? [];
}

export function createAIConversation(input: {
  title?: string;
  scope: RetrievalScope;
  providerId?: CLIProviderID;
  modelName?: string;
}): Promise<AIConversation> {
  return request<AIConversation>("/api/ai/conversations", {
    method: "POST",
    ...json(input),
  });
}

export function getAIConversation(conversationId: string): Promise<AIConversationDetail> {
  return request<AIConversationDetail>(`/api/ai/conversations/${encodeURIComponent(conversationId)}`);
}

export function deleteAIConversation(conversationId: string): Promise<void> {
  return request<void>(`/api/ai/conversations/${encodeURIComponent(conversationId)}`, {
    method: "DELETE",
  });
}

export function retrieveKnowledge(input: {
  query: string;
  scope: RetrievalScope;
  limit?: number;
}): Promise<RetrieveResponse> {
  return request<RetrieveResponse>("/api/knowledge/retrieve", {
    method: "POST",
    ...json(input),
  });
}

export async function askAIConversationStream(
  conversationId: string,
  input: AIAskRequest,
  callbacks: AIStreamCallbacks = {},
  signal?: AbortSignal,
): Promise<AIAskResponse> {
  const response = await globalThis.fetch(
    `/api/ai/conversations/${encodeURIComponent(conversationId)}/ask`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(input),
      signal,
    },
  );

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new APIError(
      response.status,
      body?.error || "Unable to complete AI request.",
      body?.code,
    );
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream") || !response.body) {
    return response.json() as Promise<AIAskResponse>;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finalResponse: AIAskResponse | null = null;
  let streamError: string | null = null;

  const dispatchFrame = (rawFrame: string) => {
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of rawFrame.split(/\r?\n/)) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return;
    const rawData = dataLines.join("\n");
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }
    if (eventName === "stage" && parsed && typeof parsed === "object") {
      const obj = parsed as { stage?: AIAskStage; providerId?: CLIProviderID };
      if (obj.stage) callbacks.onStage?.(obj.stage, obj.providerId);
    } else if (eventName === "evidence" && parsed && typeof parsed === "object") {
      const obj = parsed as { evidence?: EvidenceChunk[] };
      if (Array.isArray(obj.evidence)) callbacks.onEvidence?.(obj.evidence);
    } else if (eventName === "message" && parsed && typeof parsed === "object") {
      finalResponse = parsed as AIAskResponse;
    } else if (eventName === "error" && parsed && typeof parsed === "object") {
      const obj = parsed as { error?: string };
      streamError = obj.error || "AI request failed.";
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sepIndex = buffer.indexOf("\n\n");
    while (sepIndex !== -1) {
      const frame = buffer.slice(0, sepIndex);
      buffer = buffer.slice(sepIndex + 2);
      dispatchFrame(frame);
      sepIndex = buffer.indexOf("\n\n");
    }
  }
  if (buffer.trim()) {
    dispatchFrame(buffer);
  }

  if (streamError) {
    throw new APIError(503, streamError);
  }
  if (!finalResponse) {
    throw new APIError(500, "AI stream ended without a verified response.");
  }
  return finalResponse;
}
