import type { NoteHighlightValue, NoteTextColorValue } from "../../../entities/note.ts";

export type TextSelectionResult = {
  text: string;
  from: number;
  to: number;
};

export type ListEnterResult =
  | { action: "continue"; insert: string }
  | { action: "exit"; lineLength: number };

export type SlashTrigger = {
  query: string;
  from: number;
  to: number;
};

export type SlashCommand = {
  id: string;
  label: string;
  description: string;
  keywords: readonly string[];
  insert: string;
  cursorOffset?: number;
  inline?: boolean;
};

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    id: "text",
    label: "Text",
    description: "Plain paragraph",
    keywords: ["text", "paragraph", "plain", "p"],
    insert: "",
  },
  {
    id: "h1",
    label: "Heading 1",
    description: "Large section heading",
    keywords: ["h1", "heading", "title"],
    insert: "# ",
  },
  {
    id: "h2",
    label: "Heading 2",
    description: "Medium section heading",
    keywords: ["h2", "heading", "subtitle"],
    insert: "## ",
  },
  {
    id: "h3",
    label: "Heading 3",
    description: "Small section heading",
    keywords: ["h3", "heading"],
    insert: "### ",
  },
  {
    id: "card",
    label: "Card",
    description: "Link or embed a card",
    keywords: ["card", "note", "mention", "link"],
    insert: "",
    inline: true,
  },
  {
    id: "whiteboard",
    label: "Whiteboard",
    description: "Link to a whiteboard",
    keywords: ["whiteboard", "board", "workspace", "canvas"],
    insert: "",
    inline: true,
  },
  {
    id: "highlight",
    label: "Highlight",
    description: "Insert a PDF/media highlight",
    keywords: ["highlight", "quote", "excerpt", "pdf"],
    insert: "",
    inline: true,
  },
  {
    id: "date",
    label: "Date",
    description: "Insert a journal date chip",
    keywords: ["date", "day", "calendar", "journal"],
    insert: "",
    inline: true,
  },
  {
    id: "now",
    label: "Now",
    description: "Insert current date and time",
    keywords: ["now", "time", "today", "timestamp"],
    insert: "",
    inline: true,
  },
  {
    id: "task",
    label: "Todo list",
    description: "Trackable checklist item",
    keywords: ["todo", "task", "task list", "checkbox", "checklist"],
    insert: "- [ ] ",
  },
  {
    id: "bullet",
    label: "Bullet list",
    description: "Unordered list item",
    keywords: ["ul", "bullet", "list"],
    insert: "- ",
  },
  {
    id: "numbered",
    label: "Number list",
    description: "Ordered list item",
    keywords: ["ol", "number", "numbered", "ordered", "list"],
    insert: "1. ",
  },
  {
    id: "toggle",
    label: "Toggle list",
    description: "Collapsible toggle block",
    keywords: ["toggle", "details", "collapse", "accordion"],
    insert: "<details open><summary>Toggle</summary>\n\n</details>",
    cursorOffset: "<details open><summary>Toggle</summary>\n".length,
  },
  {
    id: "table",
    label: "Table",
    description: "2x2 grid table",
    keywords: ["table", "grid", "columns"],
    insert: "| Column 1 | Column 2 |\n| --- | --- |\n|  |  |",
    cursorOffset: 2,
  },
  {
    id: "image",
    label: "Image",
    description: "Upload an image",
    keywords: ["image", "picture", "photo", "png", "jpg"],
    insert: "",
  },
  {
    id: "video",
    label: "Video",
    description: "Paste a link or upload a video",
    keywords: ["video", "youtube", "mp4", "webm", "movie"],
    insert: "[video-placeholder]()\n",
  },
  {
    id: "audio",
    label: "Audio",
    description: "Paste a link or upload an audio",
    keywords: ["audio", "mp3", "wav", "podcast", "voice"],
    insert: "[audio-placeholder]()\n",
  },
  {
    id: "file",
    label: "File",
    description: "Upload a file attachment",
    keywords: ["file", "attachment", "upload"],
    insert: "",
  },
  {
    id: "pdf",
    label: "PDF",
    description: "Upload PDF as a linked PDF Card",
    keywords: ["pdf", "document", "paper"],
    insert: "",
  },
  {
    id: "divider",
    label: "Divider",
    description: "Horizontal rule separator",
    keywords: ["divider", "hr", "rule", "separator"],
    insert: "---\n",
  },
  {
    id: "quote",
    label: "Quote",
    description: "Blockquote",
    keywords: ["quote", "blockquote", "citation"],
    insert: "> ",
  },
  {
    id: "code",
    label: "Code block",
    description: "Fenced code or Mermaid diagram",
    keywords: ["code", "fence", "pre", "snippet", "mermaid"],
    insert: "```\n\n```",
    cursorOffset: 4,
  },
  {
    id: "math",
    label: "Math block",
    description: "Display LaTeX equation",
    keywords: ["math", "latex", "katex", "equation"],
    insert: "$$\n\n$$",
    cursorOffset: 3,
  },
  {
    id: "inline_math",
    label: "Inline math",
    description: "Inline KaTeX formula",
    keywords: ["inline", "math", "latex", "formula"],
    insert: "$$",
    cursorOffset: 1,
    inline: true,
  },
  {
    id: "toggle_h1",
    label: "Toggle heading 1",
    description: "Collapsible H1 section",
    keywords: ["toggle", "h1", "heading"],
    insert: "<details open><summary># Heading 1</summary>\n\n</details>",
    cursorOffset: "<details open><summary># Heading 1</summary>\n".length,
  },
  {
    id: "toggle_h2",
    label: "Toggle heading 2",
    description: "Collapsible H2 section",
    keywords: ["toggle", "h2", "heading"],
    insert: "<details open><summary>## Heading 2</summary>\n\n</details>",
    cursorOffset: "<details open><summary>## Heading 2</summary>\n".length,
  },
  {
    id: "toggle_h3",
    label: "Toggle heading 3",
    description: "Collapsible H3 section",
    keywords: ["toggle", "h3", "heading"],
    insert: "<details open><summary>### Heading 3</summary>\n\n</details>",
    cursorOffset: "<details open><summary>### Heading 3</summary>\n".length,
  },
  {
    id: "template",
    label: "Template",
    description: "Insert from #template cards",
    keywords: ["template", "snippet", "literature", "meeting"],
    insert: "",
  },
];

/**
 * Applies a `/` slash insertion: inline commands replace `[trigger.from, trigger.to]` in place;
 * block commands convert an empty paragraph in place or insert on a new line below non-empty text.
 */
export function applySlashInsertion(
  docText: string,
  trigger: SlashTrigger,
  insert: string,
  options?: { cursorOffset?: number; inline?: boolean },
): TextSelectionResult {
  const from = Math.max(0, Math.min(trigger.from, docText.length));
  const to = Math.max(from, Math.min(trigger.to, docText.length));
  if (options?.inline) {
    const nextText = docText.slice(0, from) + insert + docText.slice(to);
    const cursor = from + (options.cursorOffset ?? insert.length);
    return { text: nextText, from: cursor, to: cursor };
  }

  const lineStart = docText.lastIndexOf("\n", from - 1) + 1;
  const lineEndIdx = docText.indexOf("\n", to);
  const lineEnd = lineEndIdx === -1 ? docText.length : lineEndIdx;
  const beforeTrigger = docText.slice(lineStart, from);

  if (beforeTrigger.trim() === "") {
    const nextText = docText.slice(0, lineStart) + insert + docText.slice(to);
    const cursor = lineStart + (options?.cursorOffset ?? insert.length);
    return { text: nextText, from: cursor, to: cursor };
  }

  const trimBefore = beforeTrigger.endsWith(" ") ? from - 1 : from;
  const cleanedLine = docText.slice(lineStart, trimBefore) + docText.slice(to, lineEnd);
  const prefix = docText.slice(0, lineStart) + cleanedLine;
  const suffix = docText.slice(lineEnd);
  const nextText = `${prefix}\n${insert}${suffix}`;
  const cursor = prefix.length + 1 + (options?.cursorOffset ?? insert.length);
  return { text: nextText, from: cursor, to: cursor };
}

function isStrongNotItalic(before: string, after: string, prefix: string, suffix: string): boolean {
  if (prefix !== "*" || suffix !== "*") return false;
  return before.endsWith("**") && after.startsWith("**") && !(before.endsWith("***") && after.startsWith("***"));
}

/**
 * Toggles inline Markdown/HTML wrapper around `[from, to]`.
 * Unwraps if immediately surrounded by `prefix`/`suffix` or if the selection itself
 * starts with `prefix` and ends with `suffix`; otherwise wraps the selection.
 */
export function toggleInlineWrap(
  text: string,
  from: number,
  to: number,
  prefix: string,
  suffix = prefix,
): TextSelectionResult {
  const start = Math.max(0, Math.min(from, to, text.length));
  const end = Math.max(start, Math.min(Math.max(from, to), text.length));
  const before = text.slice(0, start);
  const after = text.slice(end);

  if (
    before.endsWith(prefix) &&
    after.startsWith(suffix) &&
    !isStrongNotItalic(before, after, prefix, suffix)
  ) {
    const nextText =
      text.slice(0, start - prefix.length) +
      text.slice(start, end) +
      text.slice(end + suffix.length);
    return {
      text: nextText,
      from: start - prefix.length,
      to: end - prefix.length,
    };
  }

  const selected = text.slice(start, end);
  if (
    selected.length >= prefix.length + suffix.length &&
    selected.startsWith(prefix) &&
    selected.endsWith(suffix) &&
    !(
      prefix === "*" &&
      suffix === "*" &&
      selected.startsWith("**") &&
      selected.endsWith("**") &&
      !selected.startsWith("***")
    )
  ) {
    const inner = selected.slice(prefix.length, selected.length - suffix.length);
    const nextText = text.slice(0, start) + inner + text.slice(end);
    return {
      text: nextText,
      from: start,
      to: start + inner.length,
    };
  }

  const nextText = before + prefix + selected + suffix + after;
  return {
    text: nextText,
    from: start + prefix.length,
    to: end + prefix.length,
  };
}

/**
 * Wraps the selected text in `[selected](https://)` (or `[](https://)` if empty)
 * and selects `https://` for immediate replacement.
 */
export function insertMarkdownLink(text: string, from: number, to: number): TextSelectionResult {
  const start = Math.max(0, Math.min(from, to, text.length));
  const end = Math.max(start, Math.min(Math.max(from, to), text.length));
  const selected = text.slice(start, end);
  const placeholderUrl = "https://";
  const replacement = `[${selected}](${placeholderUrl})`;
  const nextText = text.slice(0, start) + replacement + text.slice(end);
  const urlStart = start + selected.length + 3;
  return {
    text: nextText,
    from: urlStart,
    to: urlStart + placeholderUrl.length,
  };
}

/**
 * Determines smart list continuation or exit when pressing Enter on `lineText`.
 * Returns `null` when the line is not a list item.
 */
export function continueListOnEnter(lineText: string): ListEnterResult | null {
  const taskMatch = /^([ \t]*)([-*+])\s+\[[ xX]\]\s(.*)$/.exec(lineText);
  if (taskMatch) {
    if (taskMatch[3].trim() === "") {
      return { action: "exit", lineLength: lineText.length };
    }
    return { action: "continue", insert: `\n${taskMatch[1]}${taskMatch[2]} [ ] ` };
  }

  const unorderedMatch = /^([ \t]*)([-*+])\s(.*)$/.exec(lineText);
  if (unorderedMatch) {
    if (unorderedMatch[3].trim() === "") {
      return { action: "exit", lineLength: lineText.length };
    }
    return { action: "continue", insert: `\n${unorderedMatch[1]}${unorderedMatch[2]} ` };
  }

  const orderedMatch = /^([ \t]*)(\d+)\.\s(.*)$/.exec(lineText);
  if (orderedMatch) {
    if (orderedMatch[3].trim() === "") {
      return { action: "exit", lineLength: lineText.length };
    }
    const nextNumber = Number.parseInt(orderedMatch[2], 10) + 1;
    return { action: "continue", insert: `\n${orderedMatch[1]}${nextNumber}. ` };
  }

  return null;
}

const LIST_LINE_RE = /^[ \t]*(?:[-*+]|\d+\.)\s/;

function adjustListLineIndentation(
  text: string,
  from: number,
  to: number,
  mode: "indent" | "outdent",
): TextSelectionResult | null {
  const start = Math.max(0, Math.min(from, to, text.length));
  const end = Math.max(start, Math.min(Math.max(from, to), text.length));
  const blockStart = text.lastIndexOf("\n", start - 1) + 1;
  const effectiveEnd = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const nextNewline = text.indexOf("\n", effectiveEnd);
  const blockEnd = nextNewline === -1 ? text.length : nextNewline;

  const block = text.slice(blockStart, blockEnd);
  const lines = block.split("\n");
  if (!lines.some((line) => LIST_LINE_RE.test(line))) {
    return null;
  }

  let cursor = blockStart;
  let deltaForFrom = 0;
  let deltaForTo = 0;
  const nextLines = lines.map((line) => {
    const lineStart = cursor;
    cursor += line.length + 1;

    if (!LIST_LINE_RE.test(line)) {
      return line;
    }

    let delta = 0;
    let updated = line;
    if (mode === "indent") {
      updated = `  ${line}`;
      delta = 2;
    } else {
      const leadingSpaces = /^( {1,2}|\t)/.exec(line);
      if (leadingSpaces) {
        const removeLen = leadingSpaces[1].length;
        updated = line.slice(removeLen);
        delta = -removeLen;
      }
    }

    if (lineStart <= start) {
      deltaForFrom += delta;
    }
    if (lineStart <= effectiveEnd) {
      deltaForTo += delta;
    }
    return updated;
  });

  const nextText = text.slice(0, blockStart) + nextLines.join("\n") + text.slice(blockEnd);
  const nextFrom = Math.max(blockStart, start + deltaForFrom);
  const nextTo = Math.max(nextFrom, end + deltaForTo);
  return {
    text: nextText,
    from: from <= to ? nextFrom : nextTo,
    to: from <= to ? nextTo : nextFrom,
  };
}

/**
 * Indents list lines in the selection by 2 spaces.
 * Returns `null` if no selected line is a list item.
 */
export function indentListLines(text: string, from: number, to: number): TextSelectionResult | null {
  return adjustListLineIndentation(text, from, to, "indent");
}

/**
 * Outdents list lines in the selection by up to 2 spaces.
 * Returns `null` if no selected line is a list item.
 */
export function outdentListLines(text: string, from: number, to: number): TextSelectionResult | null {
  return adjustListLineIndentation(text, from, to, "outdent");
}

function isInsideFencedCode(docText: string, offset: number): boolean {
  const prefix = docText.slice(0, offset);
  const lines = prefix.split(/\r?\n/);
  let fenceChar: "`" | "~" | null = null;
  let fenceLength = 0;

  for (let i = 0; i < lines.length - 1; i += 1) {
    const trimmed = lines[i].trimStart();
    const match = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (!match) continue;
    const marker = match[1];
    const char = marker[0] as "`" | "~";
    const len = marker.length;
    if (fenceChar === null) {
      fenceChar = char;
      fenceLength = len;
    } else if (char === fenceChar && len >= fenceLength && match[2].trim() === "") {
      fenceChar = null;
      fenceLength = 0;
    }
  }

  return fenceChar !== null;
}

function isInsideInlineCode(lineBeforeCursor: string): boolean {
  let activeFenceLen = 0;
  let i = 0;
  while (i < lineBeforeCursor.length) {
    if (lineBeforeCursor[i] !== "`") {
      i += 1;
      continue;
    }
    let run = 0;
    while (i + run < lineBeforeCursor.length && lineBeforeCursor[i + run] === "`") {
      run += 1;
    }
    if (activeFenceLen === 0) {
      activeFenceLen = run;
    } else if (run === activeFenceLen) {
      activeFenceLen = 0;
    }
    i += run;
  }
  return activeFenceLen > 0;
}

/**
 * Detects an active `/` slash command trigger at line start or after whitespace,
 * outside fenced/inline code, while the query contains no whitespace or newlines.
 */
export function detectSlashTrigger(docText: string, cursorOffset: number): SlashTrigger | null {
  if (cursorOffset < 0 || cursorOffset > docText.length) return null;
  if (isInsideFencedCode(docText, cursorOffset)) return null;

  const lineStart = docText.lastIndexOf("\n", cursorOffset - 1) + 1;
  const beforeCursor = docText.slice(lineStart, cursorOffset);
  if (isInsideInlineCode(beforeCursor)) return null;

  const slashIdx = beforeCursor.lastIndexOf("/");
  if (slashIdx === -1) return null;

  const validBoundary = slashIdx === 0 || /\s/.test(beforeCursor[slashIdx - 1]);
  if (!validBoundary) return null;

  const query = beforeCursor.slice(slashIdx + 1);
  if (/[\s\r\n]/.test(query)) return null;

  return {
    query,
    from: lineStart + slashIdx,
    to: cursorOffset,
  };
}

/** Filters `SLASH_COMMANDS` by label, description, or keywords. */
export function filterSlashCommands(query: string): readonly SlashCommand[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter(
    (command) =>
      command.label.toLowerCase().includes(normalized) ||
      command.description.toLowerCase().includes(normalized) ||
      command.keywords.some((keyword) => keyword.includes(normalized)),
  );
}

export type BlockTransformKind =
  | "text"
  | "h1"
  | "h2"
  | "h3"
  | "task"
  | "bullet"
  | "numbered"
  | "toggle"
  | "quote"
  | "code"
  | "math"
  | "toggle_h1"
  | "toggle_h2"
  | "toggle_h3";

type HtmlAttributeSpan = {
  fullFrom: number;
  fullTo: number;
  contentFrom: number;
  contentTo: number;
  attrValue: string;
  innerText: string;
};

export type InlineHighlightSpan = {
  fullFrom: number;
  fullTo: number;
  contentFrom: number;
  contentTo: number;
  tone: string;
  innerText: string;
};

function findFencedCodeRanges(text: string): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLength = 0;
  let fenceStart = 0;
  let pos = 0;

  while (pos <= text.length) {
    const nlIdx = text.indexOf("\n", pos);
    const lineEnd = nlIdx === -1 ? text.length : nlIdx;
    const rawLine = text.slice(pos, lineEnd).replace(/\r$/, "");
    const trimmed = rawLine.trimStart();
    const match = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);

    if (match) {
      const marker = match[1];
      const char = marker[0] as "`" | "~";
      const len = marker.length;
      if (fenceChar === null) {
        fenceChar = char;
        fenceLength = len;
        fenceStart = pos;
      } else if (char === fenceChar && len >= fenceLength && match[2].trim() === "") {
        ranges.push({ from: fenceStart, to: lineEnd });
        fenceChar = null;
        fenceLength = 0;
      }
    }

    if (nlIdx === -1) break;
    pos = nlIdx + 1;
  }

  if (fenceChar !== null) {
    ranges.push({ from: fenceStart, to: text.length });
  }
  return ranges;
}

function isOffsetInInlineCodeSpan(text: string, offset: number): boolean {
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  const nlIdx = text.indexOf("\n", offset);
  const lineEnd = nlIdx === -1 ? text.length : nlIdx;
  const line = text.slice(lineStart, lineEnd);
  const target = offset - lineStart;

  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      i += 1;
      continue;
    }
    let openLen = 0;
    while (i + openLen < line.length && line[i + openLen] === "`") {
      openLen += 1;
    }
    let j = i + openLen;
    let closedAt = -1;
    while (j < line.length) {
      if (line[j] !== "`") {
        j += 1;
        continue;
      }
      let runLen = 0;
      while (j + runLen < line.length && line[j + runLen] === "`") {
        runLen += 1;
      }
      if (runLen === openLen) {
        closedAt = j + runLen;
        break;
      }
      j += runLen;
    }
    if (closedAt !== -1) {
      if (target >= i && target < closedAt) {
        return true;
      }
      i = closedAt;
    } else {
      i += openLen;
    }
  }
  return false;
}

function findHtmlAttributeSpans(
  text: string,
  tagName: "mark" | "span",
  attrName: "data-tone" | "data-color",
  options?: { skipCode?: boolean },
): HtmlAttributeSpan[] {
  const skipCode = options?.skipCode ?? false;
  const fencedRanges = skipCode ? findFencedCodeRanges(text) : [];
  const isInsideFenced = (offset: number) =>
    fencedRanges.some((range) => offset >= range.from && offset < range.to);

  const tagRe = tagName === "mark"
    ? /<mark(?:\s+data-tone="([^"<>]{0,32})")?>([\s\S]*?)<\/mark>/gi
    : new RegExp(`<${tagName}\\s+${attrName}="([^"<>]{0,32})">([\\s\\S]*?)<\\/${tagName}>`, "gi");

  const closeTagLen = tagName.length + 3;
  const spans: HtmlAttributeSpan[] = [];
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(text)) !== null) {
    const fullFrom = match.index;
    if (skipCode && (isInsideFenced(fullFrom) || isOffsetInInlineCodeSpan(text, fullFrom))) {
      continue;
    }
    const raw = match[0];
    const fullTo = fullFrom + raw.length;
    const openLen = raw.indexOf(">") + 1;
    const contentFrom = fullFrom + openLen;
    const contentTo = fullTo - closeTagLen;
    const attrValue = tagName === "mark"
      ? (match[1]?.trim() || "yellow")
      : (match[1] ?? "");
    spans.push({
      fullFrom,
      fullTo,
      contentFrom,
      contentTo,
      attrValue,
      innerText: match[2],
    });
  }
  return spans;
}

function wrapHtmlAttributeTag(
  text: string,
  from: number,
  to: number,
  tagName: "mark" | "span",
  attrName: "data-tone" | "data-color",
  value: string | null,
): TextSelectionResult {
  const start = Math.max(0, Math.min(from, to, text.length));
  const end = Math.max(start, Math.min(Math.max(from, to), text.length));
  const closeTag = `</${tagName}>`;
  const makeOpen = (attrVal: string) => `<${tagName} ${attrName}="${attrVal}">`;
  const spans = findHtmlAttributeSpans(text, tagName, attrName);

  if (start === end) {
    const containing = spans.find((span) => start >= span.contentFrom && start <= span.contentTo);
    if (containing) {
      const innerOffset = start - containing.contentFrom;
      if (value === null) {
        const nextText = text.slice(0, containing.fullFrom) + containing.innerText + text.slice(containing.fullTo);
        const cursor = containing.fullFrom + innerOffset;
        return { text: nextText, from: cursor, to: cursor };
      }
      const newOpen = makeOpen(value);
      const nextText = text.slice(0, containing.fullFrom) + newOpen + containing.innerText + closeTag + text.slice(containing.fullTo);
      const cursor = containing.fullFrom + newOpen.length + innerOffset;
      return { text: nextText, from: cursor, to: cursor };
    }
    if (value === null) {
      return { text, from: start, to: end };
    }
    const openTag = makeOpen(value);
    return {
      text: text.slice(0, start) + openTag + closeTag + text.slice(end),
      from: start + openTag.length,
      to: start + openTag.length,
    };
  }

  const overlapping = spans.filter((span) => span.fullFrom < end && span.fullTo > start);

  if (overlapping.length === 0) {
    if (value === null) {
      return { text, from: start, to: end };
    }
    const selected = text.slice(start, end);
    const openTag = makeOpen(value);
    return {
      text: text.slice(0, start) + openTag + selected + closeTag + text.slice(end),
      from: start + openTag.length,
      to: end + openTag.length,
    };
  }

  const first = overlapping[0];
  const last = overlapping[overlapping.length - 1];
  const regionFrom = Math.min(start, first.fullFrom);
  const regionTo = Math.max(end, last.fullTo);

  const leftContent = start > first.contentFrom
    ? text.slice(first.contentFrom, Math.min(start, first.contentTo))
    : "";
  const rightContent = end < last.contentTo
    ? text.slice(Math.max(end, last.contentFrom), last.contentTo)
    : "";

  let selectedPlain = "";
  let cursor = start;
  for (const span of overlapping) {
    const tagIntervals: Array<[number, number]> = [
      [span.fullFrom, span.contentFrom],
      [span.contentTo, span.fullTo],
    ];
    for (const [tagStart, tagEnd] of tagIntervals) {
      if (tagEnd <= cursor) continue;
      if (tagStart >= end) break;
      if (tagStart > cursor) {
        selectedPlain += text.slice(cursor, Math.min(tagStart, end));
      }
      cursor = Math.max(cursor, Math.min(tagEnd, end));
    }
  }
  if (cursor < end) {
    selectedPlain += text.slice(cursor, end);
  }
  if (tagName === "mark") {
    selectedPlain = selectedPlain.replace(/<\/?mark(?:\s+data-tone="[^"<>]{0,32}")?>/gi, "");
  }

  if (selectedPlain.length === 0) {
    return { text, from: start, to: end };
  }

  const beforeRegion = text.slice(0, regionFrom);
  const afterRegion = text.slice(regionTo);

  if (value === null) {
    const leftPart = leftContent ? `${makeOpen(first.attrValue)}${leftContent}${closeTag}` : "";
    const rightPart = rightContent ? `${makeOpen(last.attrValue)}${rightContent}${closeTag}` : "";
    const replacement = leftPart + selectedPlain + rightPart;
    const nextFrom = regionFrom + leftPart.length;
    return {
      text: beforeRegion + replacement + afterRegion,
      from: nextFrom,
      to: nextFrom + selectedPlain.length,
    };
  }

  const mergeLeft = leftContent.length > 0 && first.attrValue === value;
  const mergeRight = rightContent.length > 0 && last.attrValue === value;
  const openTag = makeOpen(value);

  const leftPart = !mergeLeft && leftContent ? `${makeOpen(first.attrValue)}${leftContent}${closeTag}` : "";
  const rightPart = !mergeRight && rightContent ? `${makeOpen(last.attrValue)}${rightContent}${closeTag}` : "";
  const mergedLeftText = mergeLeft ? leftContent : "";
  const mergedRightText = mergeRight ? rightContent : "";

  const replacement = `${leftPart}${openTag}${mergedLeftText}${selectedPlain}${mergedRightText}${closeTag}${rightPart}`;
  const nextFrom = regionFrom + leftPart.length + openTag.length + mergedLeftText.length;

  return {
    text: beforeRegion + replacement + afterRegion,
    from: nextFrom,
    to: nextFrom + selectedPlain.length,
  };
}

/**
 * Finds all inline `<mark>` highlight spans in source order, skipping fenced and inline code.
 */
export function findInlineHighlightSpans(text: string): InlineHighlightSpan[] {
  return findHtmlAttributeSpans(text, "mark", "data-tone", { skipCode: true }).map((span) => ({
    fullFrom: span.fullFrom,
    fullTo: span.fullTo,
    contentFrom: span.contentFrom,
    contentTo: span.contentTo,
    tone: span.attrValue,
    innerText: span.innerText,
  }));
}

/**
 * Finds the inline `<mark>` highlight span strictly containing offset `pos` (inside its tags/content,
 * excluding positions immediately before `<mark` or after `</mark>`).
 */
export function findInlineHighlightAt(text: string, pos: number): InlineHighlightSpan | null {
  if (pos < 0 || pos > text.length) return null;
  const spans = findInlineHighlightSpans(text);
  return spans.find((span) => pos > span.fullFrom && pos < span.fullTo) ?? null;
}

/**
 * Recolors or removes an existing inline `<mark>` span, returning the updated text and content range.
 */
export function updateInlineHighlightSpan(
  text: string,
  span: InlineHighlightSpan,
  nextTone: NoteHighlightValue | null,
): TextSelectionResult {
  const fullFrom = Math.max(0, Math.min(span.fullFrom, text.length));
  const fullTo = Math.max(fullFrom, Math.min(span.fullTo, text.length));
  const contentFrom = Math.max(fullFrom, Math.min(span.contentFrom, fullTo));
  const contentTo = Math.max(contentFrom, Math.min(span.contentTo, fullTo));
  const inner = text.slice(contentFrom, contentTo);
  if (nextTone === null) {
    const nextText = text.slice(0, fullFrom) + inner + text.slice(fullTo);
    return {
      text: nextText,
      from: fullFrom,
      to: fullFrom + inner.length,
    };
  }
  const openTag = `<mark data-tone="${nextTone}">`;
  const nextText = text.slice(0, fullFrom) + openTag + inner + "</mark>" + text.slice(fullTo);
  const nextFrom = fullFrom + openTag.length;
  return {
    text: nextText,
    from: nextFrom,
    to: nextFrom + inner.length,
  };
}

/**
 * Recolors or unwraps the nth inline `<mark>` highlight (0-based in source order, skipping code).
 */
export function updateInlineHighlightByOccurrence(
  text: string,
  occurrenceIndex: number,
  nextTone: NoteHighlightValue | null,
): string {
  if (!Number.isInteger(occurrenceIndex) || occurrenceIndex < 0) return text;
  const spans = findInlineHighlightSpans(text);
  const target = spans[occurrenceIndex];
  if (!target) return text;
  return updateInlineHighlightSpan(text, target, nextTone).text;
}

/**
 * Replaces the nth inline `<mark>` highlight (including its tags) with `replacement`.
 */
export function replaceInlineHighlightByOccurrence(
  text: string,
  occurrenceIndex: number,
  replacement: string,
): string {
  if (!Number.isInteger(occurrenceIndex) || occurrenceIndex < 0) return text;
  const spans = findInlineHighlightSpans(text);
  const target = spans[occurrenceIndex];
  if (!target) return text;
  return text.slice(0, target.fullFrom) + replacement + text.slice(target.fullTo);
}

/**
 * Wraps or replaces `<mark data-tone="...">...</mark>` around `[from, to]`,
 * or unwraps/removes the wrapper when `tone === null`.
 */
export function wrapHighlightColor(
  text: string,
  from: number,
  to: number,
  tone: NoteHighlightValue | null,
): TextSelectionResult {
  return wrapHtmlAttributeTag(text, from, to, "mark", "data-tone", tone);
}

/**
 * Wraps or replaces `<span data-color="...">...</span>` around `[from, to]`,
 * or unwraps/removes the wrapper when `tone === null`.
 */
export function wrapTextColor(
  text: string,
  from: number,
  to: number,
  tone: NoteTextColorValue | null,
): TextSelectionResult {
  return wrapHtmlAttributeTag(text, from, to, "span", "data-color", tone);
}

const BLOCK_PREFIX_RE = /^([ \t]*)(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+|>\s+)?/;

function blockPrefixForKind(kind: BlockTransformKind, lineIndex: number): string {
  switch (kind) {
    case "text":
      return "";
    case "h1":
      return "# ";
    case "h2":
      return "## ";
    case "h3":
      return "### ";
    case "task":
      return "- [ ] ";
    case "bullet":
      return "- ";
    case "numbered":
      return `${lineIndex + 1}. `;
    case "quote":
      return "> ";
    default:
      return "";
  }
}

/**
 * Strips any existing block prefix (`#..###### `, `- [ ] `, `- [x] `, `- `, `1. `, `> `)
 * and applies the target block prefix or wrapper (`toggle`, `code`, `math`, `toggle_h1..3`).
 */
export function transformBlockType(
  text: string,
  from: number,
  to: number,
  kind: BlockTransformKind,
): TextSelectionResult {
  const start = Math.max(0, Math.min(from, to, text.length));
  const end = Math.max(start, Math.min(Math.max(from, to), text.length));
  const blockStart = text.lastIndexOf("\n", start - 1) + 1;
  const effectiveEnd = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const nextNewline = text.indexOf("\n", effectiveEnd);
  const blockEnd = nextNewline === -1 ? text.length : nextNewline;

  const selectedSlice = text.slice(blockStart, blockEnd);

  if (kind === "code" || kind === "math" || kind === "toggle" || kind === "toggle_h1" || kind === "toggle_h2" || kind === "toggle_h3") {
    const cleanBody = selectedSlice
      .split("\n")
      .map((line) => {
        const m = BLOCK_PREFIX_RE.exec(line);
        return line.slice(m?.[0].length ?? 0);
      })
      .join("\n")
      .trim();
    let wrapped: string;
    if (kind === "code") {
      wrapped = `\`\`\`\n${cleanBody}\n\`\`\``;
    } else if (kind === "math") {
      wrapped = `$$\n${cleanBody}\n$$`;
    } else {
      const firstLine = cleanBody.split("\n")[0] || "Toggle";
      const rest = cleanBody.split("\n").slice(1).join("\n");
      const summary = kind === "toggle_h1"
        ? `# ${firstLine}`
        : kind === "toggle_h2"
          ? `## ${firstLine}`
          : kind === "toggle_h3"
            ? `### ${firstLine}`
            : firstLine;
      wrapped = `<details open><summary>${summary}</summary>\n${rest}\n</details>`;
    }
    const nextText = text.slice(0, blockStart) + wrapped + text.slice(blockEnd);
    return {
      text: nextText,
      from: blockStart,
      to: blockStart + wrapped.length,
    };
  }

  const lines = selectedSlice.split("\n");
  let cursor = blockStart;
  let deltaForFrom = 0;
  let deltaForTo = 0;

  const nextLines = lines.map((line, index) => {
    const lineStart = cursor;
    cursor += line.length + 1;
    const match = BLOCK_PREFIX_RE.exec(line);
    const indent = kind === "h1" || kind === "h2" || kind === "h3" ? "" : (match?.[1] ?? "");
    const content = line.slice(match?.[0].length ?? 0);
    const prefix = blockPrefixForKind(kind, index);
    const updated = `${indent}${prefix}${content}`;
    const delta = updated.length - line.length;

    if (lineStart <= start) {
      deltaForFrom += delta;
    }
    if (lineStart <= effectiveEnd) {
      deltaForTo += delta;
    }
    return updated;
  });

  const nextText = text.slice(0, blockStart) + nextLines.join("\n") + text.slice(blockEnd);
  const nextFrom = Math.max(blockStart, start + deltaForFrom);
  const nextTo = Math.max(nextFrom, end + deltaForTo);
  return {
    text: nextText,
    from: from <= to ? nextFrom : nextTo,
    to: from <= to ? nextTo : nextFrom,
  };
}

export type MarkdownBlockRange = {
  from: number;
  to: number;
  text: string;
  startLine: number;
  endLine: number;
};

/**
 * Resolves the logical Markdown block containing `lineNumber1Based` (grouping fenced code,
 * `$$` math blocks, `<details>...</details>`, and contiguous GFM tables).
 */
export function resolveMarkdownBlockAtLine(docText: string, lineNumber1Based: number): MarkdownBlockRange | null {
  const lines = docText.split("\n");
  if (lines.length === 0 || lineNumber1Based < 1 || lineNumber1Based > lines.length) return null;

  const lineOffsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineOffsets.push(offset);
    offset += line.length + 1;
  }

  const makeRange = (startIdx: number, endIdx: number): MarkdownBlockRange => {
    const from = lineOffsets[startIdx];
    const to = lineOffsets[endIdx] + lines[endIdx].length;
    return {
      from,
      to,
      text: docText.slice(from, to),
      startLine: startIdx + 1,
      endLine: endIdx + 1,
    };
  };

  let idx = 0;
  while (idx < lines.length) {
    const trimmed = lines[idx].trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      let endIdx = idx;
      while (endIdx + 1 < lines.length) {
        endIdx += 1;
        const closeMatch = /^(`{3,}|~{3,})\s*$/.exec(lines[endIdx].trim());
        if (closeMatch && closeMatch[1][0] === marker[0] && closeMatch[1].length >= marker.length) {
          break;
        }
      }
      if (lineNumber1Based >= idx + 1 && lineNumber1Based <= endIdx + 1) {
        return makeRange(idx, endIdx);
      }
      idx = endIdx + 1;
      continue;
    }

    if (trimmed === "$$") {
      let endIdx = idx;
      while (endIdx + 1 < lines.length) {
        endIdx += 1;
        if (lines[endIdx].trim() === "$$") break;
      }
      if (lineNumber1Based >= idx + 1 && lineNumber1Based <= endIdx + 1) {
        return makeRange(idx, endIdx);
      }
      idx = endIdx + 1;
      continue;
    }

    if (/^<details(?:\s+open)?>/i.test(trimmed) && !/<\/details>\s*$/i.test(trimmed)) {
      let endIdx = idx;
      while (endIdx + 1 < lines.length) {
        endIdx += 1;
        if (/<\/details>\s*$/i.test(lines[endIdx].trim())) break;
      }
      if (lineNumber1Based >= idx + 1 && lineNumber1Based <= endIdx + 1) {
        return makeRange(idx, endIdx);
      }
      idx = endIdx + 1;
      continue;
    }

    if (trimmed.startsWith("|") && idx + 1 < lines.length && /^\|?\s*:?-{3,}:?\s*\|/.test(lines[idx + 1].trim())) {
      let endIdx = idx + 1;
      while (endIdx + 1 < lines.length && lines[endIdx + 1].trim().startsWith("|")) {
        endIdx += 1;
      }
      if (lineNumber1Based >= idx + 1 && lineNumber1Based <= endIdx + 1) {
        return makeRange(idx, endIdx);
      }
      idx = endIdx + 1;
      continue;
    }

    if (lineNumber1Based === idx + 1) {
      return makeRange(idx, idx);
    }
    idx += 1;
  }

  return null;
}

export function deleteMarkdownBlock(docText: string, from: number, to: number): string {
  const safeFrom = Math.max(0, Math.min(from, docText.length));
  const safeTo = Math.max(safeFrom, Math.min(to, docText.length));
  if (safeTo < docText.length && docText[safeTo] === "\n") {
    return docText.slice(0, safeFrom) + docText.slice(safeTo + 1);
  }
  if (safeFrom > 0 && docText[safeFrom - 1] === "\n") {
    return docText.slice(0, safeFrom - 1) + docText.slice(safeTo);
  }
  return docText.slice(0, safeFrom) + docText.slice(safeTo);
}

export function replaceMarkdownBlock(docText: string, from: number, to: number, replacement: string): string {
  const safeFrom = Math.max(0, Math.min(from, docText.length));
  const safeTo = Math.max(safeFrom, Math.min(to, docText.length));
  return docText.slice(0, safeFrom) + replacement + docText.slice(safeTo);
}

/**
 * Moves the selected line range up or down by 1 line while preserving selection offsets.
 * Returns `null` when already at the top/bottom boundary.
 */
export function moveLines(
  text: string,
  from: number,
  to: number,
  direction: "up" | "down",
): TextSelectionResult | null {
  const start = Math.max(0, Math.min(from, to, text.length));
  const end = Math.max(start, Math.min(Math.max(from, to), text.length));
  const blockStart = text.lastIndexOf("\n", start - 1) + 1;
  const effectiveEnd = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const nextNewline = text.indexOf("\n", effectiveEnd);
  const blockEnd = nextNewline === -1 ? text.length : nextNewline;
  const selectedBlock = text.slice(blockStart, blockEnd);

  if (direction === "up") {
    if (blockStart === 0) return null;
    const prevStart = text.lastIndexOf("\n", blockStart - 2) + 1;
    const prevLine = text.slice(prevStart, blockStart - 1);
    const nextText = text.slice(0, prevStart) + selectedBlock + "\n" + prevLine + text.slice(blockEnd);
    const shift = -(prevLine.length + 1);
    const nextFrom = start + shift;
    const nextTo = end + shift;
    return {
      text: nextText,
      from: from <= to ? nextFrom : nextTo,
      to: from <= to ? nextTo : nextFrom,
    };
  }

  if (blockEnd === text.length) return null;
  const nextLineEndIdx = text.indexOf("\n", blockEnd + 1);
  const nextEnd = nextLineEndIdx === -1 ? text.length : nextLineEndIdx;
  const nextLine = text.slice(blockEnd + 1, nextEnd);
  const nextText = text.slice(0, blockStart) + nextLine + "\n" + selectedBlock + text.slice(nextEnd);
  const shift = nextLine.length + 1;
  const nextFrom = start + shift;
  const nextTo = end + shift;
  return {
    text: nextText,
    from: from <= to ? nextFrom : nextTo,
    to: from <= to ? nextTo : nextFrom,
  };
}

/**
 * Duplicates the selected line range directly underneath and selects the duplicated block.
 */
export function duplicateLines(text: string, from: number, to: number): TextSelectionResult {
  const start = Math.max(0, Math.min(from, to, text.length));
  const end = Math.max(start, Math.min(Math.max(from, to), text.length));
  const blockStart = text.lastIndexOf("\n", start - 1) + 1;
  const effectiveEnd = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const nextNewline = text.indexOf("\n", effectiveEnd);
  const blockEnd = nextNewline === -1 ? text.length : nextNewline;
  const selectedBlock = text.slice(blockStart, blockEnd);
  const nextText = text.slice(0, blockEnd) + "\n" + selectedBlock + text.slice(blockEnd);
  const dupStart = blockEnd + 1;
  return {
    text: nextText,
    from: dupStart,
    to: dupStart + selectedBlock.length,
  };
}

/**
 * Pure substring matcher for Find & Replace.
 */
export function findTextMatches(
  text: string,
  query: string,
  options?: { caseSensitive?: boolean },
): Array<{ from: number; to: number }> {
  if (!query) return [];
  const caseSensitive = options?.caseSensitive ?? false;
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: Array<{ from: number; to: number }> = [];
  let index = 0;
  while (index <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, index);
    if (found === -1) break;
    matches.push({ from: found, to: found + needle.length });
    index = found + needle.length;
  }
  return matches;
}
