import { APIError, json, request } from "./client";

export type CLIProviderID =
  | "codex"
  | "claude"
  | "agy"
  | "gemini"
  | "copilot"
  | "pi"
  | "qodercli"
  | "opencode"
  | "cursor"
  | "local_http";

export type AIReadinessState =
  | "ready"
  | "auth_required"
  | "missing"
  | "unsupported"
  | "unknown";

export type AIThinkingEffort = "" | "low" | "medium" | "high" | "xhigh" | "max";

export type AILearningMode = "direct" | "mentor" | "simple" | "quiz" | "synthesize" | "path" | "check";

export type AIModelOption = {
  id: string;
  displayName: string;
  contextWindow?: number;
  imageInput?: boolean;
  thinkingEfforts?: string[];
  defaultThinkingEffort?: string;
};

export type AIProviderRateLimit = {
  id: string;
  label: string;
  window: string;
  usedPercent: number;
  remainingPercent: number;
  resetsAt?: string;
  group?: string;
};

export type AIProviderStatus = {
  id: CLIProviderID;
  displayName: string;
  available: boolean;
  binaryPath?: string;
  version?: string;
  reason?: string;
  readinessState?: AIReadinessState;
  recovery?: string;
  imageInput?: boolean;
  models?: AIModelOption[];
  defaultModel?: string;
  thinkingEfforts?: string[];
  defaultThinkingEffort?: string;
  rateLimits?: AIProviderRateLimit[];
  stale?: boolean;
  checkedAt?: string;
};

export type AIAttachmentInput = {
  label?: string;
  mimeType: "image/png";
  dataBase64: string;
};

export type RetrievalScopeMode = "selected" | "whiteboard" | "library" | "general" | "hybrid";

export type RetrievalScope = {
  mode: RetrievalScopeMode;
  workspaceId?: string;
  noteIds?: string[];
  activePage?: number;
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
  retrievalStrategy?: string;
  effectiveQuery?: string;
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

export type AIUsageSnapshot = {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
  ttftMs?: number;
};

export type AIAccuracyMode = "standard" | "high";

export type AIAskRequest = {
  question: string;
  scope: RetrievalScope;
  providerId?: CLIProviderID;
  modelName?: string;
  thinkingEffort?: AIThinkingEffort;
  learningMode?: AILearningMode;
  accuracyMode?: AIAccuracyMode;
  limit?: number;
  truncateFromMessageId?: string;
  attachments?: AIAttachmentInput[];
  memoryPaused?: boolean;
};

export type AIMemoryTier = "episodic" | "semantic" | "procedural";
export type AIMemoryScopeKind = "global" | "workspace" | "note";
export type AIMemoryStatus = "active" | "superseded" | "retracted";

export type AIMemory = {
  id: string;
  tier: AIMemoryTier;
  scopeKind: AIMemoryScopeKind;
  scopeId?: string;
  subjectKey?: string;
  content: string;
  confidence: number;
  importance: number;
  stability: number;
  pinned: boolean;
  status: AIMemoryStatus;
  supersededBy?: string;
  validFrom: string;
  validTo?: string;
  sourceConversationId?: string;
  sourceMessageId?: string;
  sourceNoteId?: string;
  accessCount: number;
  lastAccessedAt?: string;
  createdAt: string;
  updatedAt: string;
};

export type CreateAIMemoryRequest = {
  tier?: AIMemoryTier;
  scopeKind?: AIMemoryScopeKind;
  scopeId?: string;
  subjectKey?: string;
  content: string;
  confidence?: number;
  importance?: number;
  pinned?: boolean;
};

export type UpdateAIMemoryRequest = {
  content?: string;
  subjectKey?: string;
  tier?: AIMemoryTier;
  pinned?: boolean;
  importance?: number;
};

export type ListAIMemoriesFilter = {
  scopeKind?: AIMemoryScopeKind;
  scopeId?: string;
  tier?: AIMemoryTier;
  status?: AIMemoryStatus | "all";
  q?: string;
  limit?: number;
};

export type ProceduralSkillProposal = {
  proposalKey: string;
  scopeKind: AIMemoryScopeKind;
  scopeId?: string;
  subjectKey: string;
  suggestedRule: string;
  reason: string;
  sourceMemoryIds: string[];
};

export type ApproveProceduralProposalRequest = {
  scopeKind?: AIMemoryScopeKind;
  scopeId?: string;
  subjectKey: string;
  suggestedRule: string;
  pinned?: boolean;
};

export type ConsolidationReport = {
  archivedCount: number;
  digestsCreated: number;
  proposals: ProceduralSkillProposal[];
  ranAt: string;
};

export type AIDiagnosticsSnapshot = {
  totalChunks: number;
  embeddedChunks: number;
  embeddedPercent: number;
  syncedNotes: number;
  syncedWorkspaces: number;
  activeMemories: number;
  pinnedMemories: number;
  supersededMemories: number;
  retractedMemories: number;
  memoriesByTier: Record<string, number>;
  compactedConversations: number;
  learningStats: {
    total: number;
    due: number;
    weak: number;
    mastered: number;
    lapsed: number;
  };
  totalReviews: number;
  pendingProposals: ProceduralSkillProposal[];
};

export type AIAskResponse = {
  conversation: AIConversation;
  userMessage: AIMessage;
  assistantMessage: AIMessage;
  evidence: EvidenceChunk[];
  retrievalStats: RetrieveStats;
  generateMs: number;
  ttftMs?: number;
  usage?: AIUsageSnapshot;
};

export type AIAskStage = "retrieving" | "generating" | "verifying";

export type AIRunPhase =
  | "preparing"
  | "syncing"
  | "retrieving"
  | "reranking"
  | "abstained_pre_llm"
  | "connecting"
  | "reasoning"
  | "drafting"
  | "verifying"
  | "repairing"
  | "critiquing";

export type AIStepStatus = "active" | "done" | "skipped" | "warning" | "error";

export type AIActivityStepMeta = {
  channels?: string[];
  strategy?: string;
  effectiveQuery?: string;
  syncedNotes?: number;
  syncedWorkspaces?: number;
  candidateCount?: number;
  selectedCount?: number;
  verifiedClaims?: number;
  droppedClaims?: number;
  status?: string;
  providerId?: CLIProviderID;
  modelName?: string;
};

export type AIActivityStepEvent = {
  id: string;
  phase: AIRunPhase;
  status: AIStepStatus;
  label: string;
  detail?: string;
  durationMs?: number;
  meta?: AIActivityStepMeta;
};

export type AIEvidenceStreamMeta = {
  stats?: RetrieveStats;
  hasSufficientSignal?: boolean;
};

export type AIStreamCallbacks = {
  onStage?: (stage: AIAskStage, providerId?: CLIProviderID) => void;
  onStep?: (step: AIActivityStepEvent) => void;
  onEvidence?: (evidence: EvidenceChunk[], meta?: AIEvidenceStreamMeta) => void;
  onThought?: (text: string) => void;
  onDelta?: (text: string) => void;
  onActivity?: (label: string) => void;
  onUsage?: (usage: AIUsageSnapshot) => void;
};

export async function listAIProviders(options?: { refresh?: boolean }): Promise<AIProviderStatus[]> {
  const query = options?.refresh ? "?refresh=1" : "";
  const res = await request<{ providers: AIProviderStatus[] }>(`/api/ai/providers${query}`);
  return res.providers ?? [];
}

export function probeAIProvider(
  providerId: CLIProviderID,
  options?: { force?: boolean },
): Promise<AIProviderStatus> {
  const query = options?.force ? "?force=1" : "";
  return request<AIProviderStatus>(
    `/api/ai/providers/${encodeURIComponent(providerId)}/probe${query}`,
    { method: "POST" },
  );
}

export function warmAIProvider(providerId: CLIProviderID): Promise<void> {
  return request<void>(
    `/api/ai/providers/${encodeURIComponent(providerId)}/warm`,
    { method: "POST" },
  );
}

export async function getAIProviderLimits(providerId: CLIProviderID): Promise<AIProviderRateLimit[]> {
  const res = await request<{ limits: AIProviderRateLimit[] }>(
    `/api/ai/providers/${encodeURIComponent(providerId)}/limits`,
  );
  return res.limits ?? [];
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

export function forkAIConversation(
  conversationId: string,
  upToMessageId?: string,
): Promise<AIConversationDetail> {
  return request<AIConversationDetail>(
    `/api/ai/conversations/${encodeURIComponent(conversationId)}/fork`,
    {
      method: "POST",
      ...json(upToMessageId ? { upToMessageId } : {}),
    },
  );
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
    } else if (eventName === "step" && parsed && typeof parsed === "object") {
      const obj = parsed as Partial<AIActivityStepEvent>;
      if (obj.id && obj.phase && obj.status && obj.label) {
        callbacks.onStep?.(obj as AIActivityStepEvent);
      }
    } else if (eventName === "evidence" && parsed && typeof parsed === "object") {
      const obj = parsed as {
        evidence?: EvidenceChunk[];
        stats?: RetrieveStats;
        hasSufficientSignal?: boolean;
      };
      if (Array.isArray(obj.evidence)) {
        callbacks.onEvidence?.(obj.evidence, {
          stats: obj.stats,
          hasSufficientSignal: obj.hasSufficientSignal,
        });
      }
    } else if (eventName === "thought" && parsed && typeof parsed === "object") {
      const obj = parsed as { text?: string };
      if (typeof obj.text === "string" && obj.text.length > 0) callbacks.onThought?.(obj.text);
    } else if (eventName === "delta" && parsed && typeof parsed === "object") {
      const obj = parsed as { text?: string };
      if (typeof obj.text === "string" && obj.text.length > 0) callbacks.onDelta?.(obj.text);
    } else if (eventName === "activity" && parsed && typeof parsed === "object") {
      const obj = parsed as { label?: string };
      if (typeof obj.label === "string" && obj.label.length > 0) callbacks.onActivity?.(obj.label);
    } else if (eventName === "usage" && parsed && typeof parsed === "object") {
      callbacks.onUsage?.(parsed as AIUsageSnapshot);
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

export async function listAIMemories(filter: ListAIMemoriesFilter = {}): Promise<AIMemory[]> {
  const params = new URLSearchParams();
  if (filter.scopeKind) params.set("scopeKind", filter.scopeKind);
  if (filter.scopeId) params.set("scopeId", filter.scopeId);
  if (filter.tier) params.set("tier", filter.tier);
  if (filter.status) params.set("status", filter.status);
  if (filter.q) params.set("q", filter.q);
  if (filter.limit && filter.limit > 0) params.set("limit", String(filter.limit));
  const qs = params.toString();
  const data = await request<{ memories: AIMemory[] }>(
    qs ? `/api/ai/memories?${qs}` : "/api/ai/memories",
  );
  return data.memories ?? [];
}

export function createAIMemory(req: CreateAIMemoryRequest): Promise<AIMemory> {
  return request<AIMemory>("/api/ai/memories", {
    method: "POST",
    ...json(req),
  });
}

export function updateAIMemory(id: string, req: UpdateAIMemoryRequest): Promise<AIMemory> {
  return request<AIMemory>(`/api/ai/memories/${encodeURIComponent(id)}`, {
    method: "PATCH",
    ...json(req),
  });
}

export async function deleteAIMemory(id: string): Promise<void> {
  await request<void>(`/api/ai/memories/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function getAIDiagnostics(): Promise<AIDiagnosticsSnapshot> {
  return request<AIDiagnosticsSnapshot>("/api/ai/diagnostics");
}

export function consolidateAIMemories(): Promise<ConsolidationReport> {
  return request<ConsolidationReport>("/api/ai/memories/consolidate", {
    method: "POST",
  });
}

export function approveProceduralProposal(
  req: ApproveProceduralProposalRequest,
): Promise<AIMemory> {
  return request<AIMemory>("/api/ai/memories/proposals/approve", {
    method: "POST",
    ...json(req),
  });
}
