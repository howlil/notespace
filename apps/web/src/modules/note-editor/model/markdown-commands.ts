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
};

export const SLASH_COMMANDS: readonly SlashCommand[] = [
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
    id: "task",
    label: "Task list",
    description: "Trackable checklist item",
    keywords: ["todo", "task", "checkbox", "checklist"],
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
    label: "Numbered list",
    description: "Ordered list item",
    keywords: ["ol", "numbered", "ordered", "list"],
    insert: "1. ",
  },
  {
    id: "callout",
    label: "Callout",
    description: "Highlighted info block",
    keywords: ["callout", "note", "info", "admonition"],
    insert: "> [!info]\n> ",
  },
  {
    id: "toggle",
    label: "Toggle",
    description: "Collapsible details section",
    keywords: ["toggle", "details", "collapse", "accordion"],
    insert: "<details open><summary>Toggle</summary>\n\n</details>",
    cursorOffset: "<details open><summary>Toggle</summary>\n".length,
  },
  {
    id: "code",
    label: "Code block",
    description: "Fenced code snippet",
    keywords: ["code", "fence", "pre", "snippet"],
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
    id: "table",
    label: "Table",
    description: "Two-column Markdown table",
    keywords: ["table", "grid", "columns"],
    insert: "| Column 1 | Column 2 |\n| --- | --- |\n|  |  |",
    cursorOffset: 2,
  },
  {
    id: "divider",
    label: "Divider",
    description: "Horizontal rule separator",
    keywords: ["divider", "hr", "rule", "separator"],
    insert: "---\n",
  },
  {
    id: "template",
    label: "Template",
    description: "Insert a reusable card template",
    keywords: ["template", "snippet", "literature", "meeting"],
    insert: "",
  },
];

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

export type BlockTransformKind = "text" | "h1" | "h2" | "h3" | "task" | "bullet" | "numbered";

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
  const before = text.slice(0, start);
  const selected = text.slice(start, end);
  const after = text.slice(end);
  const closeTag = `</${tagName}>`;

  const surroundingOpenRe = new RegExp(`<${tagName}\\s+${attrName}="[^"]*">$`);
  const surroundingOpen = surroundingOpenRe.exec(before);
  if (surroundingOpen && after.startsWith(closeTag)) {
    const oldOpenLen = surroundingOpen[0].length;
    const prefixStart = start - oldOpenLen;
    if (value === null) {
      return {
        text: text.slice(0, prefixStart) + selected + after.slice(closeTag.length),
        from: prefixStart,
        to: prefixStart + selected.length,
      };
    }
    const newOpen = `<${tagName} ${attrName}="${value}">`;
    return {
      text: text.slice(0, prefixStart) + newOpen + selected + after,
      from: prefixStart + newOpen.length,
      to: prefixStart + newOpen.length + selected.length,
    };
  }

  const innerRe = new RegExp(`^<${tagName}\\s+${attrName}="[^"]*">([\\s\\S]*)</${tagName}>$`);
  const innerMatch = innerRe.exec(selected);
  if (innerMatch) {
    const inner = innerMatch[1];
    if (value === null) {
      return {
        text: before + inner + after,
        from: start,
        to: start + inner.length,
      };
    }
    const newOpen = `<${tagName} ${attrName}="${value}">`;
    return {
      text: before + newOpen + inner + closeTag + after,
      from: start + newOpen.length,
      to: start + newOpen.length + inner.length,
    };
  }

  if (value === null) {
    return { text, from: start, to: end };
  }

  const openTag = `<${tagName} ${attrName}="${value}">`;
  return {
    text: before + openTag + selected + closeTag + after,
    from: start + openTag.length,
    to: end + openTag.length,
  };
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

const BLOCK_PREFIX_RE = /^([ \t]*)(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)?/;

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
  }
}

/**
 * Strips any existing block prefix (`#..###### `, `- [ ] `, `- [x] `, `- `, `1. `)
 * and applies the target block prefix per selected line.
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

  const lines = text.slice(blockStart, blockEnd).split("\n");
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
