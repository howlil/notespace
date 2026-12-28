import { marked, type Token, type Tokens } from "marked";

export type MarkdownSegment =
  | { kind: "markdown"; tokens: Token[] }
  | { kind: "math_block"; latex: string };

export type InlineSegment =
  | { kind: "text"; text: string }
  | { kind: "math_inline"; latex: string };

/**
 * Splits display math blocks (`$$...$$`) outside fenced code blocks, then lexes
 * each markdown chunk via `marked.lexer` without producing unsafe raw HTML.
 */
export function parseMarkdownWithMath(input: string): MarkdownSegment[] {
  const normalized = input.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const segments: MarkdownSegment[] = [];
  const mdLines: string[] = [];

  const flushMarkdown = () => {
    const raw = mdLines.join("\n").trim();
    mdLines.length = 0;
    if (!raw) return;
    const tokens = marked.lexer(raw, { gfm: true, breaks: false });
    if (tokens.length > 0) {
      segments.push({ kind: "markdown", tokens });
    }
  };

  let inCodeFence = false;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (trimmed.startsWith("```")) {
      inCodeFence = !inCodeFence;
      mdLines.push(line);
      i += 1;
      continue;
    }

    if (!inCodeFence) {
      // Single-line display math: $$ ... $$
      const singleLine = /^\$\$(.+?)\$\$$/.exec(trimmed);
      if (singleLine && singleLine[1].trim()) {
        flushMarkdown();
        segments.push({ kind: "math_block", latex: singleLine[1].trim() });
        i += 1;
        continue;
      }

      // Multi-line display math block starting with $$
      if (trimmed === "$$") {
        let j = i + 1;
        const mathLines: string[] = [];
        while (j < lines.length && (lines[j] ?? "").trim() !== "$$") {
          mathLines.push(lines[j] ?? "");
          j += 1;
        }
        if (j < lines.length) {
          flushMarkdown();
          const latex = mathLines.join("\n").trim();
          if (latex) {
            segments.push({ kind: "math_block", latex });
          }
          i = j + 1;
          continue;
        }
      }
    }

    mdLines.push(line);
    i += 1;
  }

  flushMarkdown();
  return segments;
}

/**
 * Splits inline LaTeX `$...$` out of plain text while ignoring escaped `\$` and
 * currency-like `$100` tokens.
 */
export function splitInlineMath(text: string): InlineSegment[] {
  if (!text.includes("$")) {
    return [{ kind: "text", text }];
  }
  const out: InlineSegment[] = [];
  let cursor = 0;
  let i = 0;

  while (i < text.length) {
    if (text[i] === "\\" && text[i + 1] === "$") {
      i += 2;
      continue;
    }
    if (text[i] === "$" && text[i + 1] !== "$") {
      const nextChar = text[i + 1];
      if (!nextChar || nextChar === " " || nextChar === "\t" || nextChar === "\n") {
        i += 1;
        continue;
      }
      let end = i + 1;
      while (end < text.length) {
        if (text[end] === "\\" && text[end + 1] === "$") {
          end += 2;
          continue;
        }
        if (text[end] === "\n") {
          end = -1;
          break;
        }
        if (text[end] === "$" && text[end - 1] !== " ") {
          break;
        }
        end += 1;
      }
      if (end > i + 1 && end < text.length && text[end] === "$") {
        const latex = text.slice(i + 1, end).trim();
        // Avoid treating plain dollar amounts like "$5 and $10" as math.
        const looksLikeCurrency = /^\d+(\.\d+)?$/.test(latex) && text[end + 1] !== "$";
        if (latex && !looksLikeCurrency) {
          if (i > cursor) {
            out.push({ kind: "text", text: text.slice(cursor, i) });
          }
          out.push({ kind: "math_inline", latex });
          cursor = end + 1;
          i = end + 1;
          continue;
        }
      }
    }
    i += 1;
  }

  if (cursor < text.length) {
    out.push({ kind: "text", text: text.slice(cursor) });
  }
  return out.length > 0 ? out : [{ kind: "text", text }];
}

export type { Token, Tokens };
