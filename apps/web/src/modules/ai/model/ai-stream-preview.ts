export type StreamingAnswerPreview = {
  /** Extracted grounded claim prose segments (completed + currently streaming). */
  claims: string[];
  /** Extracted general-knowledge prose segments (completed + currently streaming). */
  generalClaims: string[];
  /** Extracted missing-information notes if the model is reporting gaps. */
  missingInformation: string[];
  /** True when at least one readable prose character has been extracted. */
  hasContent: boolean;
  /** True when the raw payload looked like structured JSON (vs plain general-mode text). */
  isStructured: boolean;
};

type SectionKey = "claims" | "generalClaims" | "missingInformation" | null;

type StringReadResult = {
  value: string;
  nextIndex: number;
  closed: boolean;
};

/**
 * Decodes a JSON string literal starting at `quoteIndex` (which must point to `"`).
 * Safely handles partial/truncated strings mid-stream (including trailing `\` or incomplete `\uXXXX`).
 */
function readPartialJsonString(src: string, quoteIndex: number): StringReadResult {
  let out = "";
  let i = quoteIndex + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\"") {
      return { value: out, nextIndex: i + 1, closed: true };
    }
    if (ch === "\\") {
      if (i + 1 >= src.length) {
        // Incomplete escape sequence at stream boundary — stop cleanly before emitting a dangling backslash.
        return { value: out, nextIndex: src.length, closed: false };
      }
      const esc = src[i + 1];
      switch (esc) {
        case "\"":
          out += "\"";
          i += 2;
          break;
        case "\\":
          out += "\\";
          i += 2;
          break;
        case "/":
          out += "/";
          i += 2;
          break;
        case "b":
          out += "\b";
          i += 2;
          break;
        case "f":
          out += "\f";
          i += 2;
          break;
        case "n":
          out += "\n";
          i += 2;
          break;
        case "r":
          out += "\r";
          i += 2;
          break;
        case "t":
          out += "\t";
          i += 2;
          break;
        case "u": {
          if (i + 6 > src.length) {
            return { value: out, nextIndex: src.length, closed: false };
          }
          const hex = src.slice(i + 2, i + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(Number.parseInt(hex, 16));
            i += 6;
          } else {
            out += esc;
            i += 2;
          }
          break;
        }
        default:
          out += esc;
          i += 2;
          break;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return { value: out, nextIndex: src.length, closed: false };
}

function skipWhitespace(src: string, idx: number): number {
  let i = idx;
  while (i < src.length && (src[i] === " " || src[i] === "\n" || src[i] === "\r" || src[i] === "\t")) {
    i += 1;
  }
  return i;
}

/**
 * Incrementally extracts human-readable prose from Notespace's grounded JSON answer stream
 * (`{"status":...,"claims":[{"text":"..."}],"generalClaims":[{"text":"..."}],"missingInformation":["..."]}`)
 * before the closing brace arrives, so users see answers flowing live instead of a bare char count.
 */
export function extractStreamingAnswerPreview(
  rawText: string,
  mode: "grounded" | "general" = "grounded",
): StreamingAnswerPreview {
  const empty: StreamingAnswerPreview = {
    claims: [],
    generalClaims: [],
    missingInformation: [],
    hasContent: false,
    isStructured: false,
  };
  if (!rawText) return empty;

  let trimmed = rawText.trimStart();
  if (trimmed.startsWith("```")) {
    const firstNewline = trimmed.indexOf("\n");
    if (firstNewline === -1) return empty;
    trimmed = trimmed.slice(firstNewline + 1).trimStart();
  }

  if (!trimmed.startsWith("{")) {
    if (mode === "general") {
      const cleaned = rawText.trim();
      return {
        claims: [],
        generalClaims: cleaned ? [cleaned] : [],
        missingInformation: [],
        hasContent: cleaned.length > 0,
        isStructured: false,
      };
    }
    return empty;
  }

  const claims: string[] = [];
  const generalClaims: string[] = [];
  const missingInformation: string[] = [];

  let i = 1; // right after root `{`
  let braceDepth = 1;
  let bracketDepth = 0;
  let currentSection: SectionKey = null;
  let pendingKey: string | null = null;
  let expectingValue = false;

  while (i < trimmed.length) {
    i = skipWhitespace(trimmed, i);
    if (i >= trimmed.length) break;
    const ch = trimmed[i];

    if (ch === "{") {
      braceDepth += 1;
      pendingKey = null;
      expectingValue = false;
      i += 1;
      continue;
    }
    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      pendingKey = null;
      expectingValue = false;
      if (braceDepth === 0) break;
      i += 1;
      continue;
    }
    if (ch === "[") {
      bracketDepth += 1;
      if (braceDepth === 1 && bracketDepth === 1 && expectingValue) {
        if (pendingKey === "claims" || pendingKey === "generalClaims" || pendingKey === "missingInformation") {
          currentSection = pendingKey;
        } else {
          currentSection = null;
        }
      }
      pendingKey = null;
      expectingValue = false;
      i += 1;
      continue;
    }
    if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      if (braceDepth === 1 && bracketDepth === 0) {
        currentSection = null;
      }
      pendingKey = null;
      expectingValue = false;
      i += 1;
      continue;
    }
    if (ch === ":") {
      expectingValue = true;
      i += 1;
      continue;
    }
    if (ch === ",") {
      pendingKey = null;
      expectingValue = false;
      i += 1;
      continue;
    }
    if (ch === "\"") {
      const str = readPartialJsonString(trimmed, i);
      i = str.nextIndex;

      if (expectingValue) {
        const val = str.value.trim();
        if (
          braceDepth === 2
          && bracketDepth === 1
          && pendingKey === "text"
          && val.length > 0
        ) {
          if (currentSection === "claims") {
            claims.push(str.value);
          } else if (currentSection === "generalClaims") {
            generalClaims.push(str.value);
          }
        }
        pendingKey = null;
        expectingValue = false;
      } else if (
        braceDepth === 1
        && bracketDepth === 1
        && currentSection === "missingInformation"
      ) {
        if (str.value.trim().length > 0) {
          missingInformation.push(str.value);
        }
      } else {
        // Object key (only accept key once closed, or ignore partial keys).
        pendingKey = str.closed ? str.value : null;
      }
      if (!str.closed) break;
      continue;
    }

    // Primitive literal (true/false/null/number) — skip until delimiter.
    while (i < trimmed.length && !/[\s,}\]:[]/.test(trimmed[i])) {
      i += 1;
    }
    if (expectingValue) {
      pendingKey = null;
      expectingValue = false;
    }
  }

  return {
    claims,
    generalClaims,
    missingInformation,
    hasContent: claims.length > 0 || generalClaims.length > 0 || missingInformation.length > 0,
    isStructured: true,
  };
}
