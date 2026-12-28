import type { NoteBlockNode, NoteDocument, NoteInlineNode } from "../../../entities/note";
import type { AICitation, AIMessage } from "../../../platform/api/ai-api";

let nextBlockSeq = 1;

function makeBlockId(prefix: string): string {
  const id = `${prefix}_${nextBlockSeq}`;
  nextBlockSeq += 1;
  return id;
}

/**
 * Formats seconds into MM:SS or H:MM:SS for transcript/highlight citation badges.
 */
export function formatCitationTimestamp(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/**
 * Builds a canonical Doc JSON v2 NoteDocument from a verified AI answer,
 * preserving clickable `/cards/{noteId}` links for grounded citations.
 */
export function buildCardDocumentFromAIMessage(
  question: string,
  message: AIMessage,
): NoteDocument {
  nextBlockSeq = 1;
  const citationMap = new Map<string, AICitation>();
  for (const cit of message.citations) {
    citationMap.set(cit.evidenceLabel.toUpperCase(), cit);
  }

  const content: NoteBlockNode[] = [];
  const headingText = question.trim() || "AI Note";
  content.push({
    type: "heading",
    attrs: { level: 1, blockId: makeBlockId("ai_h") },
    content: [{ type: "text", text: headingText }],
  });

  const claims = message.structured?.claims ?? [];
  for (const claim of claims) {
    const inline: NoteInlineNode[] = [{ type: "text", text: claim.text.trim() }];
    for (const label of claim.evidence) {
      const cit = citationMap.get(label.toUpperCase());
      inline.push({ type: "text", text: " " });
      if (cit?.noteId) {
        const blockHash = cit.blockIds?.[0] ? `#${cit.blockIds[0]}` : "";
        inline.push({
          type: "text",
          text: `[${label}]`,
          marks: [{ type: "link", attrs: { href: `/cards/${cit.noteId}${blockHash}` } }],
        });
      } else {
        inline.push({ type: "text", text: `[${label}]` });
      }
    }
    content.push({
      type: "paragraph",
      attrs: { blockId: makeBlockId("ai_c") },
      content: inline,
    });
  }

  const generalClaims = message.structured?.generalClaims ?? [];
  if (generalClaims.length > 0) {
    content.push({
      type: "heading",
      attrs: { level: 2, blockId: makeBlockId("ai_gh") },
      content: [{ type: "text", text: "General Knowledge (Unverified against Library)" }],
    });
    for (const gc of generalClaims) {
      if (!gc.text.trim()) continue;
      content.push({
        type: "paragraph",
        attrs: { blockId: makeBlockId("ai_g") },
        content: [{ type: "text", text: gc.text.trim() }],
      });
    }
  }

  if (message.citations.length > 0) {
    content.push({
      type: "heading",
      attrs: { level: 2, blockId: makeBlockId("ai_sh") },
      content: [{ type: "text", text: "Sources" }],
    });
    for (const cit of message.citations) {
      const suffixParts: string[] = [];
      if (cit.pageNumber && cit.pageNumber > 0) suffixParts.push(`Page ${cit.pageNumber}`);
      if (cit.startSeconds && cit.startSeconds > 0) suffixParts.push(formatCitationTimestamp(cit.startSeconds));
      const detail = suffixParts.length > 0 ? ` (${suffixParts.join(", ")})` : "";
      const labelText = `${cit.evidenceLabel} — ${cit.title || cit.sourceKind}${detail}`;
      const inline: NoteInlineNode[] = cit.noteId
        ? [
            {
              type: "text",
              text: labelText,
              marks: [
                {
                  type: "link",
                  attrs: {
                    href: `/cards/${cit.noteId}${cit.blockIds?.[0] ? `#${cit.blockIds[0]}` : ""}`,
                  },
                },
              ],
            },
          ]
        : [{ type: "text", text: labelText }];
      content.push({
        type: "paragraph",
        attrs: { blockId: makeBlockId("ai_s") },
        content: inline,
      });
    }
  }

  if (content.length === 1) {
    content.push({
      type: "paragraph",
      attrs: { blockId: makeBlockId("ai_p") },
      content: [{ type: "text", text: message.contentText.trim() || "(empty)" }],
    });
  }

  return {
    type: "doc",
    version: 2,
    content,
  };
}
