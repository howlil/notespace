export type ExtractedQuizCard = {
  conceptTitle: string;
  promptText: string;
  expectedKeyPoints: string[];
};

const QUESTION_HEADING_RE =
  /^(?:\*{0,2}|#{1,4}\s*)?(?:pertanyaan|soal|question|q)\s*#?\s*(\d+)\s*[:.)-]\*{0,2}\s*(.+)$/i;
const NUMBERED_QUESTION_RE = /^(?:\*{0,2})(\d+)\s*[.)]\s+\*{0,2}(.+\?)\*{0,2}\s*$/;
const ANSWER_LINE_RE =
  /^(?:\*{0,2})?(?:jawaban(?:\s+singkat)?|kunci(?:\s+jawaban)?|petunjuk|hint|answer|key\s*points?)\s*[:.-]\*{0,2}\s*(.+)$/i;

function cleanMarkdownInline(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s*\[(?:E|IMG|M)\d+\]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function deriveConceptTitle(prompt: string, fallbackIdx: number): string {
  const cleaned = cleanMarkdownInline(prompt)
    .replace(/[?!.]+$/g, "")
    .trim();
  if (!cleaned) return `Quiz Card ${fallbackIdx}`;
  if (cleaned.length <= 72) return cleaned;
  const cut = cleaned.slice(0, 72);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 24 ? cut.slice(0, lastSpace) : cut).trim() + "…";
}

/**
 * Deterministically extracts structured active-recall quiz cards from an AI assistant message
 * (e.g. generated via `/quiz` mode) so learners can add them to FSRS with 1 click.
 */
export function extractQuizCardsFromText(rawText: string, maxCards = 5): ExtractedQuizCard[] {
  const src = rawText.trim();
  if (!src) return [];

  const lines = src
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const cards: ExtractedQuizCard[] = [];
  let current: ExtractedQuizCard | null = null;

  const pushCurrent = () => {
    if (!current) return;
    if (current.promptText.length >= 8) {
      cards.push(current);
    }
    current = null;
  };

  for (const line of lines) {
    // Strip leading markdown bullet ("- " or "* ")
    const stripped = line.replace(/^[-*•]\s+/, "").trim();

    const qMatch = QUESTION_HEADING_RE.exec(stripped) ?? NUMBERED_QUESTION_RE.exec(stripped);
    if (qMatch) {
      pushCurrent();
      const rawPrompt = cleanMarkdownInline(qMatch[2] ?? "");
      if (rawPrompt) {
        current = {
          conceptTitle: deriveConceptTitle(rawPrompt, cards.length + 1),
          promptText: rawPrompt,
          expectedKeyPoints: [],
        };
      }
      continue;
    }

    const ansMatch = ANSWER_LINE_RE.exec(stripped);
    if (ansMatch && current) {
      const point = cleanMarkdownInline(ansMatch[1] ?? "");
      if (point && current.expectedKeyPoints.length < 4) {
        current.expectedKeyPoints.push(point.slice(0, 220));
      }
      continue;
    }

    // Inline "Pertanyaan 1: ... Jawaban singkat: ..." on a single line (common in compact JSON claims)
    if (current && /(?:jawaban|answer|hint)\s*:/i.test(stripped)) {
      const parts = stripped.split(/(?:jawaban(?:\s+singkat)?|answer|hint)\s*:/i);
      if (parts.length >= 2) {
        const point = cleanMarkdownInline(parts[parts.length - 1] ?? "");
        if (point && current.expectedKeyPoints.length < 4) {
          current.expectedKeyPoints.push(point.slice(0, 220));
        }
      }
    }
  }
  pushCurrent();

  // Also handle inline single-line claims where Q & A were merged on the same line.
  return cards.slice(0, maxCards).map((card, idx) => {
    const inlineSplit = card.promptText.split(/\s+(?:jawaban(?:\s+singkat)?|kunci|answer|hint)\s*:\s*/i);
    if (inlineSplit.length >= 2 && inlineSplit[0].trim().length >= 8) {
      const promptOnly = inlineSplit[0].trim();
      const ans = inlineSplit.slice(1).join(" ").trim();
      const pts = ans
        ? [ans.slice(0, 220), ...card.expectedKeyPoints].slice(0, 4)
        : card.expectedKeyPoints;
      return {
        conceptTitle: deriveConceptTitle(promptOnly, idx + 1),
        promptText: promptOnly,
        expectedKeyPoints: pts,
      };
    }
    return card;
  });
}
