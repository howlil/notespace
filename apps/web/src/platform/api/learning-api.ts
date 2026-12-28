import { json, request } from "./client";

export type LearningItemKind = "recall" | "feynman" | "compare" | "apply";
export type LearningItemState = "new" | "learning" | "review" | "relearning";
export type LearningRating = 1 | 2 | 3 | 4;
export type LearningErrorKind =
  | ""
  | "retrieval_slip"
  | "conceptual_gap"
  | "application_gap"
  | "careless";

export type LearningItem = {
  id: string;
  workspaceId?: string;
  noteId: string;
  noteTitle?: string;
  blockId?: string;
  highlightId?: string;
  conceptTitle: string;
  promptText: string;
  expectedKeyPoints: string[];
  itemKind: LearningItemKind;
  state: LearningItemState;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  reps: number;
  lapses: number;
  dueAt: string;
  lastReviewAt?: string;
  deadlineAt?: string;
  suspended: boolean;
  createdAt: string;
  updatedAt: string;
  retrievability: number;
  isDue: boolean;
};

export type LearningReviewLog = {
  id: string;
  itemId: string;
  rating: LearningRating;
  errorKind?: LearningErrorKind;
  learnerResponse?: string;
  aiFeedbackSummary?: string;
  conversationId?: string;
  stabilityBefore: number;
  stabilityAfter: number;
  difficultyAfter: number;
  reviewedAt: string;
};

export type LearningPrerequisiteHint = {
  noteId: string;
  title: string;
};

export type LearningOverviewStats = {
  total: number;
  due: number;
  weak: number;
  mastered: number;
  lapsed: number;
};

export type ListLearningItemsFilter = {
  workspaceId?: string;
  noteId?: string;
  dueOnly?: boolean;
  includeSuspended?: boolean;
  limit?: number;
};

export type CreateLearningItemRequest = {
  workspaceId?: string;
  noteId: string;
  blockId?: string;
  highlightId?: string;
  conceptTitle: string;
  promptText: string;
  expectedKeyPoints?: string[];
  itemKind?: LearningItemKind;
  deadlineAt?: string;
};

export type UpdateLearningItemRequest = {
  conceptTitle?: string;
  promptText?: string;
  expectedKeyPoints?: string[];
  itemKind?: LearningItemKind;
  deadlineAt?: string;
  suspended?: boolean;
};

export type SubmitLearningReviewRequest = {
  rating: LearningRating;
  errorKind?: LearningErrorKind;
  learnerResponse?: string;
  aiFeedbackSummary?: string;
  conversationId?: string;
};

export type SubmitLearningReviewResponse = {
  item: LearningItem;
  log: LearningReviewLog;
  recommendedPrereqs?: LearningPrerequisiteHint[];
  propagatedDependents?: number;
};

export async function listLearningItems(
  filter: ListLearningItemsFilter = {},
): Promise<{ items: LearningItem[]; stats: LearningOverviewStats }> {
  const params = new URLSearchParams();
  if (filter.workspaceId) params.set("workspaceId", filter.workspaceId);
  if (filter.noteId) params.set("noteId", filter.noteId);
  if (filter.dueOnly) params.set("dueOnly", "1");
  if (filter.includeSuspended) params.set("includeSuspended", "1");
  if (filter.limit && filter.limit > 0) params.set("limit", String(filter.limit));
  const qs = params.toString();
  const data = await request<{ items: LearningItem[]; stats: LearningOverviewStats }>(
    qs ? `/api/learning/items?${qs}` : "/api/learning/items",
  );
  return {
    items: data.items ?? [],
    stats: data.stats ?? { total: 0, due: 0, weak: 0, mastered: 0, lapsed: 0 },
  };
}

export function createLearningItem(req: CreateLearningItemRequest): Promise<LearningItem> {
  return request<LearningItem>("/api/learning/items", {
    method: "POST",
    ...json(req),
  });
}

export function updateLearningItem(
  id: string,
  req: UpdateLearningItemRequest,
): Promise<LearningItem> {
  return request<LearningItem>(`/api/learning/items/${encodeURIComponent(id)}`, {
    method: "PATCH",
    ...json(req),
  });
}

export async function deleteLearningItem(id: string): Promise<void> {
  await request<void>(`/api/learning/items/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function submitLearningReview(
  id: string,
  req: SubmitLearningReviewRequest,
): Promise<SubmitLearningReviewResponse> {
  return request<SubmitLearningReviewResponse>(
    `/api/learning/items/${encodeURIComponent(id)}/review`,
    {
      method: "POST",
      ...json(req),
    },
  );
}

export async function listLearningReviewLogs(
  id: string,
  limit = 20,
): Promise<LearningReviewLog[]> {
  const data = await request<{ logs: LearningReviewLog[] }>(
    `/api/learning/items/${encodeURIComponent(id)}/logs?limit=${limit}`,
  );
  return data.logs ?? [];
}
