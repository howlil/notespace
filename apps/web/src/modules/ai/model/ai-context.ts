import type { RetrievalScope } from "../../../platform/api/ai-api";

export type AIContextChip =
  | { kind: "whiteboard"; id: string; title: string; auto?: boolean; locked?: boolean }
  | { kind: "card"; id: string; title: string; auto?: boolean; locked?: boolean }
  | { kind: "quote"; id: string; text: string; sourceTitle?: string };

export function resolveRetrievalScope(params: {
  chips: readonly AIContextChip[];
  strictNotesOnly: boolean;
  includeLibraryWhenEmpty: boolean;
  activePage?: number;
}): RetrievalScope {
  const cardIds = Array.from(
    new Set(
      params.chips
        .filter((c): c is Extract<AIContextChip, { kind: "card" }> => c.kind === "card")
        .map((c) => c.id),
    ),
  );
  const board = params.chips.find(
    (c): c is Extract<AIContextChip, { kind: "whiteboard" }> => c.kind === "whiteboard",
  );
  const activePagePatch =
    cardIds.length === 1 && params.activePage && params.activePage > 0
      ? { activePage: Math.floor(params.activePage) }
      : {};

  if (cardIds.length > 0) {
    return params.strictNotesOnly
      ? { mode: "selected", noteIds: cardIds, ...activePagePatch }
      : {
          mode: "hybrid",
          noteIds: cardIds,
          ...(board ? { workspaceId: board.id } : {}),
          ...activePagePatch,
        };
  }
  if (board) {
    return params.strictNotesOnly
      ? { mode: "whiteboard", workspaceId: board.id }
      : { mode: "hybrid", workspaceId: board.id };
  }
  if (params.includeLibraryWhenEmpty) {
    return params.strictNotesOnly ? { mode: "library" } : { mode: "hybrid" };
  }
  return { mode: "general" };
}

export function buildQuestionWithQuotes(
  question: string,
  chips: readonly AIContextChip[],
): string {
  const quotes = chips.filter(
    (c): c is Extract<AIContextChip, { kind: "quote" }> => c.kind === "quote",
  );
  if (quotes.length === 0) return question.trim();
  const blocks = quotes.map((q) => {
    const header = q.sourceTitle ? `Excerpt from "${q.sourceTitle}":` : "Selected excerpt:";
    return `${header}\n> ${q.text.trim().replace(/\n/g, "\n> ")}`;
  });
  return `${blocks.join("\n\n")}\n\n${question.trim()}`;
}
