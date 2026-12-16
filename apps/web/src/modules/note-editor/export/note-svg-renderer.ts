import {
  isEmptyNoteDocument,
  isNoteAssetSrc,
  noteFirstLine,
  notePlainText,
  type AnyNoteDocument,
  type NoteBlockNode,
  type NoteCardColor,
  type NoteDocument,
  type NoteInlineNode,
  type NoteListStyle,
} from "../../../entities/note.ts";
import {
  getCachedMermaidSvg,
  normalizeMermaidSource,
  sanitizeMermaidSvg,
} from "../lib/note-mermaid.ts";
import { findBlockPreviewInDoc } from "../model/note-doc-helpers.ts";
import { ensureNoteDocument } from "../model/note-markdown-codec.ts";
import {
  escapeXml,
  estimateTextWidth,
  truncateLine,
  wrapText,
} from "./svg-text-wrap.ts";

export const NOTE_SVG_FONT_SANS = "Open Sans, system-ui, -apple-system, sans-serif";
export const NOTE_SVG_FONT_MONO = "JetBrains Mono, Cascadia Code, SFMono-Regular, Consolas, monospace";

export type CardPalette = {
  background: string;
  border: string;
};

export type NoteThemePalette = {
  ink: string;
  muted: string;
  border: string;
  quoteBar: string;
  accent: string;
  tint: string;
  codeBg: string;
  warning: string;
  warningBg: string;
  danger: string;
  dangerBg: string;
};

export type NoteExportTagBadge = {
  name: string;
  color?: string;
};

export type NoteExportPropertyBadge = {
  name: string;
  value: string;
};

/** Adaptive Note card tints: calm paper-dyed tones in Light mode and atmospheric dark surfaces in Dark mode. */
const LIGHT_CARD_COLORS: Record<NoteCardColor, CardPalette> = {
  default: { background: "#FFFDF9", border: "#E1DACD" },
  blue: { background: "#E4EEF8", border: "#BFD4EC" },
  teal: { background: "#E1F1EE", border: "#B6DBD4" },
  green: { background: "#E7F1E3", border: "#C2DAB9" },
  yellow: { background: "#F8EFC9", border: "#E2CF8A" },
  orange: { background: "#F8E4D4", border: "#E4BE9F" },
  pink: { background: "#F7E3E8", border: "#E2BAC4" },
  purple: { background: "#ECE6F8", border: "#CDC0E9" },
};

const DARK_CARD_COLORS: Record<NoteCardColor, CardPalette> = {
  default: { background: "#24211D", border: "#35312B" },
  blue: { background: "#1B283A", border: "#2D4363" },
  teal: { background: "#182C2A", border: "#294B47" },
  green: { background: "#1C2B1F", border: "#304A36" },
  yellow: { background: "#2E2817", border: "#4F4425" },
  orange: { background: "#312319", border: "#543B29" },
  pink: { background: "#301E26", border: "#523240" },
  purple: { background: "#262036", border: "#41375C" },
};

const LIGHT_THEME: NoteThemePalette = {
  ink: "#1F2128",
  muted: "#60594F",
  border: "#E1DACD",
  quoteBar: "#C8C1B4",
  accent: "#3252B6",
  tint: "#E9EEF9",
  codeBg: "#F7F4ED",
  warning: "#8E5B12",
  warningBg: "#FBF3E4",
  danger: "#B33C3C",
  dangerBg: "#FBECEB",
};

const DARK_THEME: NoteThemePalette = {
  ink: "#EBE6DD",
  muted: "#A19A8E",
  border: "#35312B",
  quoteBar: "#524C43",
  accent: "#8CAAF9",
  tint: "#252F49",
  codeBg: "#171513",
  warning: "#EAB665",
  warningBg: "#31281B",
  danger: "#F28E88",
  dangerBg: "#332020",
};

export function noteCardSurfaceColors(color: NoteCardColor | undefined, dark: boolean): CardPalette {
  const palette = dark ? DARK_CARD_COLORS : LIGHT_CARD_COLORS;
  return palette[color ?? "default"] ?? palette.default;
}

type LayoutState = {
  y: number;
  maxY: number;
  parts: string[];
  hasContent: boolean;
  dark: boolean;
  theme: NoteThemePalette;
  noteDocuments?: Readonly<Record<string, AnyNoteDocument>>;
  normalizedRefDocs: Map<string, NoteDocument>;
  imageDataUrls?: Readonly<Record<string, string>>;
  mermaidSvgs?: Readonly<Record<string, string>>;
};

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif|svg\+xml)(?:;[a-z0-9=.+-]+)*,/i;

function isSafeImageDataUrl(value: string | undefined): value is string {
  return typeof value === "string" && SAFE_IMAGE_DATA_URL_RE.test(value.trim());
}

function getReferencedDoc(state: LayoutState, noteId: string): NoteDocument | null {
  if (!noteId || !state.noteDocuments) return null;
  const cached = state.normalizedRefDocs.get(noteId);
  if (cached) return cached;
  const raw = state.noteDocuments[noteId];
  if (!raw) return null;
  const normalized = ensureNoteDocument(raw);
  state.normalizedRefDocs.set(noteId, normalized);
  return normalized;
}

const ROMAN_PAIRS: ReadonlyArray<[number, string]> = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

function intToLowerRoman(num: number): string {
  let remaining = Math.max(1, Math.min(3999, Math.floor(num)));
  let out = "";
  for (const [value, symbol] of ROMAN_PAIRS) {
    while (remaining >= value) {
      out += symbol;
      remaining -= value;
    }
  }
  return out;
}

function intToLowerAlpha(num: number): string {
  let n = Math.max(1, Math.floor(num));
  let out = "";
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

function formatOrderedPrefix(index: number, start: number, listStyle?: NoteListStyle): string {
  const num = start + index;
  if (listStyle === "lower-alpha") return `${intToLowerAlpha(num)}. `;
  if (listStyle === "lower-roman") return `${intToLowerRoman(num)}. `;
  return `${num}. `;
}

function ensureSvgXmlns(svg: string): string {
  const clean = sanitizeMermaidSvg(svg);
  if (!clean.includes("<svg")) return clean;
  if (/\bxmlns\s*=/.test(clean.slice(0, clean.indexOf(">") + 1))) {
    return clean;
  }
  return clean.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
}

function inferSvgAspectRatio(svg: string): number {
  const openTagEnd = svg.indexOf(">");
  const openTag = openTagEnd === -1 ? svg : svg.slice(0, openTagEnd + 1);
  const viewBoxMatch = /\bviewBox\s*=\s*["']([^"']+)["']/i.exec(openTag);
  if (viewBoxMatch) {
    const nums = viewBoxMatch[1].trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && Number.isFinite(nums[2]) && Number.isFinite(nums[3]) && nums[2] > 0 && nums[3] > 0) {
      return Math.max(0.25, Math.min(1.6, nums[3] / nums[2]));
    }
  }
  const widthMatch = /\bwidth\s*=\s*["'](\d+(?:\.\d+)?)["']/i.exec(openTag);
  const heightMatch = /\bheight\s*=\s*["'](\d+(?:\.\d+)?)["']/i.exec(openTag);
  if (widthMatch && heightMatch) {
    const w = Number.parseFloat(widthMatch[1]);
    const h = Number.parseFloat(heightMatch[1]);
    if (w > 0 && h > 0) {
      return Math.max(0.25, Math.min(1.6, h / w));
    }
  }
  return 0.6;
}

function renderBadgeRow(
  state: LayoutState,
  x: number,
  availWidth: number,
  badges: Array<{ text: string; bg: string; stroke: string; fill: string; rx: number }>,
) {
  if (badges.length === 0 || state.y + 18 > state.maxY) return;
  const badgeHeight = 18;
  const gapX = 5;
  const gapY = 4;
  let cursorX = x;

  for (const badge of badges) {
    const label = truncateLine(badge.text, Math.max(24, availWidth - 14), 10.5);
    const width = Math.min(availWidth, Math.ceil(estimateTextWidth(label, 10.5, false)) + 12);
    if (cursorX > x && cursorX + width > x + availWidth) {
      cursorX = x;
      state.y += badgeHeight + gapY;
      if (state.y + badgeHeight > state.maxY) break;
    }
    const baseline = state.y + 12.5;
    state.parts.push(
      `<rect x="${cursorX}" y="${state.y}" width="${width}" height="${badgeHeight}" rx="${badge.rx}" fill="${badge.bg}" stroke="${badge.stroke}" stroke-width="1" />`
      + `<text x="${cursorX + 6}" y="${baseline}" fill="${badge.fill}" font-family="${NOTE_SVG_FONT_SANS}" font-size="10.5" font-weight="500"><tspan>${escapeXml(label)}</tspan></text>`,
    );
    cursorX += width + gapX;
    state.hasContent = true;
  }
  state.y += badgeHeight + 6;
}

function renderEmbeddedMetadata(
  state: LayoutState,
  x: number,
  availWidth: number,
  tags?: readonly (NoteExportTagBadge | string)[],
  properties?: readonly NoteExportPropertyBadge[],
) {
  const badges: Array<{ text: string; bg: string; stroke: string; fill: string; rx: number }> = [];
  for (const rawTag of tags ?? []) {
    const name = (typeof rawTag === "string" ? rawTag : rawTag.name).trim();
    if (!name) continue;
    badges.push({
      text: `#${name}`,
      bg: state.theme.tint,
      stroke: state.theme.border,
      fill: state.theme.accent,
      rx: 9,
    });
  }
  for (const prop of properties ?? []) {
    const propName = prop.name.trim();
    const propValue = prop.value.trim();
    if (!propName || !propValue) continue;
    badges.push({
      text: `${propName}: ${propValue}`,
      bg: state.theme.codeBg,
      stroke: state.theme.border,
      fill: state.theme.ink,
      rx: 4,
    });
  }
  renderBadgeRow(state, x, availWidth, badges);
}

function emitWrappedText(
  state: LayoutState,
  options: {
    text: string;
    x: number;
    availWidth: number;
    fontSize: number;
    lineHeight: number;
    fontWeight?: number;
    fill: string;
    fontFamily?: string;
    prefix?: string;
    prefixFill?: string;
    strikeThrough?: boolean;
    monospace?: boolean;
  },
) {
  const {
    text,
    x,
    availWidth,
    fontSize,
    lineHeight,
    fontWeight = 400,
    fill,
    fontFamily = NOTE_SVG_FONT_SANS,
    prefix,
    prefixFill,
    strikeThrough = false,
    monospace = false,
  } = options;
  const prefixWidth = prefix ? Math.max(14, estimateTextWidth(prefix, fontSize, false) + 2) : 0;
  const bodyWidth = Math.max(20, availWidth - prefixWidth);
  const lines = wrapText(text, bodyWidth, fontSize, monospace);
  const weightAttr = fontWeight !== 400 ? ` font-weight="${fontWeight}"` : "";
  const strikeAttr = strikeThrough ? ' text-decoration="line-through"' : "";
  const spaceAttr = monospace ? ' xml:space="preserve"' : "";

  for (const [lineIndex, line] of lines.entries()) {
    if (state.y > state.maxY + lineHeight) break;
    const baseline = state.y + fontSize;
    if (prefix && lineIndex === 0) {
      const prefixColor = prefixFill ?? fill;
      state.parts.push(
        `<text x="${x}" y="${baseline}" fill="${fill}" font-family="${fontFamily}" font-size="${fontSize}"${weightAttr}>`
        + `<tspan fill="${prefixColor}">${escapeXml(prefix)}</tspan>`
        + `<tspan x="${x + prefixWidth}"${strikeAttr}>${escapeXml(line)}</tspan>`
        + `</text>`,
      );
    } else {
      const lineX = prefix ? x + prefixWidth : x;
      state.parts.push(
        `<text x="${lineX}" y="${baseline}" fill="${fill}" font-family="${fontFamily}" font-size="${fontSize}"${weightAttr}${spaceAttr}>`
        + `<tspan${strikeAttr}>${escapeXml(line)}</tspan>`
        + `</text>`,
      );
    }
    state.y += lineHeight;
    state.hasContent = true;
  }
}

function calloutColors(tone: unknown, theme: NoteThemePalette): { bg: string; accent: string } {
  if (tone === "warning") return { bg: theme.warningBg, accent: theme.warning };
  if (tone === "danger") return { bg: theme.dangerBg, accent: theme.danger };
  return { bg: theme.tint, accent: theme.accent };
}

function inlineNodesToSvgText(nodes: readonly NoteInlineNode[] | undefined, state: LayoutState): string {
  if (!nodes || nodes.length === 0) return "";
  let out = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        out += node.text;
        break;
      case "hardBreak":
        out += "\n";
        break;
      case "inlineMath":
        out += node.attrs.latex;
        break;
      case "noteReference": {
        const { targetType, targetId, targetBlockId, date, label } = node.attrs;
        if (targetType === "block" && targetBlockId) {
          const refDoc = getReferencedDoc(state, targetId);
          const preview = findBlockPreviewInDoc(refDoc, targetBlockId);
          out += preview || label || targetBlockId;
        } else if (targetType === "note") {
          const refDoc = getReferencedDoc(state, targetId);
          const liveTitle = refDoc ? noteFirstLine(refDoc) : "";
          out += liveTitle || label || targetId;
        } else if (targetType === "date") {
          out += label || date || targetId;
        } else {
          out += label || targetId;
        }
        break;
      }
    }
  }
  return out;
}

function collapsedBlockText(block: NoteBlockNode): string {
  return notePlainText({ type: "doc", version: 2, content: [block] }).replace(/\s+/g, " ").trim();
}

function boxedLine(
  state: LayoutState,
  indent: number,
  availWidth: number,
  text: string,
  options: { fontWeight?: number; fill: string; padX: number; secondaryText?: string },
) {
  if (state.hasContent) state.y += 3;
  const insertIndex = state.parts.length;
  const boxTop = state.y;
  state.y += 6;
  emitWrappedText(state, {
    text,
    x: indent + options.padX,
    availWidth: Math.max(24, availWidth - options.padX * 2),
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: options.fontWeight,
    fill: options.fill,
  });
  if (options.secondaryText?.trim()) {
    emitWrappedText(state, {
      text: options.secondaryText.trim(),
      x: indent + options.padX,
      availWidth: Math.max(24, availWidth - options.padX * 2),
      fontSize: 11.5,
      lineHeight: 16,
      fill: state.theme.muted,
    });
  }
  const boxHeight = Math.max(26, state.y - boxTop + 5);
  state.parts.splice(
    insertIndex,
    0,
    `<rect x="${indent}" y="${boxTop}" width="${availWidth}" height="${boxHeight}" rx="5" fill="${state.theme.codeBg}" stroke="${state.theme.border}" stroke-width="1" />`,
  );
  state.y = boxTop + boxHeight + 6;
}

function renderBlockReferenceBox(
  state: LayoutState,
  indent: number,
  availWidth: number,
  targetNoteId: string,
  targetBlockId: string,
) {
  if (state.hasContent) state.y += 3;
  const refDoc = getReferencedDoc(state, targetNoteId);
  const preview = findBlockPreviewInDoc(refDoc, targetBlockId);
  const insertIndex = state.parts.length;
  const boxTop = state.y;
  state.y += 5;
  emitWrappedText(state, {
    text: preview ?? "[Block reference]",
    x: indent + 12,
    availWidth: Math.max(24, availWidth - 18),
    fontSize: 12.5,
    lineHeight: 18,
    fill: preview ? state.theme.ink : state.theme.muted,
  });
  const boxHeight = Math.max(24, state.y - boxTop + 4);
  state.parts.splice(
    insertIndex,
    0,
    `<rect x="${indent}" y="${boxTop}" width="${availWidth}" height="${boxHeight}" rx="4" fill="${state.theme.tint}" />`
    + `<rect x="${indent}" y="${boxTop}" width="3" height="${boxHeight}" rx="1.5" fill="${state.theme.accent}" />`,
  );
  state.y = boxTop + boxHeight + 5;
}

function renderMermaidOrCodeBox(
  state: LayoutState,
  rawCode: string,
  isMermaid: boolean,
  indent: number,
  availWidth: number,
) {
  if (state.hasContent) state.y += 4;
  if (isMermaid) {
    const normalizedCode = normalizeMermaidSource(rawCode);
    const snapshotSvg = state.mermaidSvgs?.[rawCode]
      ?? state.mermaidSvgs?.[normalizedCode]
      ?? getCachedMermaidSvg(normalizedCode, state.dark ? "dark" : "neutral")
      ?? getCachedMermaidSvg(normalizedCode, "neutral");
    if (snapshotSvg && snapshotSvg.includes("<svg") && state.maxY - state.y >= 40) {
      const validSvg = ensureSvgXmlns(snapshotSvg);
      const aspect = inferSvgAspectRatio(validSvg);
      const boxTop = state.y;
      const boxHeight = Math.min(220, Math.max(56, Math.round(availWidth * aspect)), Math.max(40, state.maxY - state.y));
      const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(validSvg)}`;
      state.parts.push(
        `<rect x="${indent}" y="${boxTop}" width="${availWidth}" height="${boxHeight}" rx="5" fill="${state.theme.codeBg}" stroke="${state.theme.border}" stroke-width="1" />`
        + `<image x="${indent + 4}" y="${boxTop + 4}" width="${Math.max(16, availWidth - 8)}" height="${Math.max(16, boxHeight - 8)}" href="${escapeXml(svgDataUrl)}" preserveAspectRatio="xMidYMid meet" />`,
      );
      state.y = boxTop + boxHeight + 6;
      state.hasContent = true;
      return;
    }
  }

  const codeWidth = Math.max(24, availWidth - 16);
  const lines = wrapText(rawCode || " ", codeWidth, 11.5, true);
  const boxTop = state.y;
  const boxPadY = 7;
  const lineHeight = 16;
  const visibleLines = lines.slice(0, Math.max(1, Math.ceil((state.maxY - boxTop + 32) / lineHeight)));
  const boxHeight = boxPadY * 2 + Math.max(1, visibleLines.length) * lineHeight;
  state.parts.push(
    `<rect x="${indent}" y="${boxTop}" width="${availWidth}" height="${boxHeight}" rx="5" fill="${state.theme.codeBg}" stroke="${state.theme.border}" stroke-width="1" />`,
  );
  for (const [index, line] of visibleLines.entries()) {
    const baseline = boxTop + boxPadY + 11.5 + index * lineHeight;
    state.parts.push(
      `<text x="${indent + 8}" y="${baseline}" fill="${state.theme.ink}" font-family="${NOTE_SVG_FONT_MONO}" font-size="11.5" xml:space="preserve"><tspan>${escapeXml(line)}</tspan></text>`,
    );
  }
  state.y = boxTop + boxHeight + 6;
  state.hasContent = true;
}

function renderListItemBlocks(
  state: LayoutState,
  children: readonly NoteBlockNode[],
  prefix: string,
  prefixFill: string,
  indent: number,
  availWidth: number,
  textFill: string,
  strikeThrough: boolean,
) {
  if (children.length === 0) {
    emitWrappedText(state, {
      text: "",
      x: indent,
      availWidth,
      fontSize: 13.5,
      lineHeight: 19,
      fill: textFill,
      prefix,
      prefixFill,
      strikeThrough,
    });
    return;
  }
  const [first, ...rest] = children;
  const firstText = first.type === "paragraph" || first.type === "heading"
    ? inlineNodesToSvgText(first.content, state).trim()
    : collapsedBlockText(first);
  emitWrappedText(state, {
    text: firstText,
    x: indent,
    availWidth,
    fontSize: 13.5,
    lineHeight: 19,
    fill: textFill,
    prefix,
    prefixFill,
    strikeThrough,
  });
  if (rest.length > 0) {
    renderBlocks(state, rest, indent + 16, Math.max(24, availWidth - 16), textFill);
  }
}

function headingMetrics(level: number): { fontSize: number; lineHeight: number } {
  if (level <= 1) return { fontSize: 18, lineHeight: 23 };
  if (level === 2) return { fontSize: 16, lineHeight: 21 };
  if (level === 3) return { fontSize: 14.5, lineHeight: 19 };
  return { fontSize: 13.5, lineHeight: 18.5 };
}

function renderBlock(
  state: LayoutState,
  node: NoteBlockNode,
  indent: number,
  availWidth: number,
  inheritedFill?: string,
) {
  if (state.y > state.maxY + 24) return;
  const fill = inheritedFill ?? state.theme.ink;

  switch (node.type) {
    case "heading": {
      const { fontSize, lineHeight } = headingMetrics(node.attrs.level);
      const text = inlineNodesToSvgText(node.content, state).trim();
      if (!text) return;
      if (state.hasContent) state.y += 6;
      emitWrappedText(state, { text, x: indent, availWidth, fontSize, lineHeight, fontWeight: 600, fill });
      state.y += 4;
      return;
    }

    case "paragraph": {
      // Standalone block reference chip renders as an accent preview box.
      if (
        node.content?.length === 1
        && node.content[0].type === "noteReference"
        && node.content[0].attrs.targetType === "block"
        && node.content[0].attrs.targetBlockId
      ) {
        renderBlockReferenceBox(
          state,
          indent,
          availWidth,
          node.content[0].attrs.targetId,
          node.content[0].attrs.targetBlockId,
        );
        return;
      }
      const text = inlineNodesToSvgText(node.content, state);
      if (!text.trim()) {
        if (state.hasContent) state.y += 6;
        return;
      }
      emitWrappedText(state, { text, x: indent, availWidth, fontSize: 13.5, lineHeight: 19.5, fill });
      state.y += 5;
      return;
    }

    case "bulletList": {
      for (const item of node.content) {
        if (state.y > state.maxY + 24) break;
        renderListItemBlocks(state, item.content, "• ", state.theme.muted, indent, availWidth, fill, false);
        state.y += 2;
      }
      state.y += 3;
      return;
    }

    case "orderedList": {
      const start = typeof node.attrs.start === "number" && Number.isFinite(node.attrs.start)
        ? Math.floor(node.attrs.start)
        : 1;
      for (const [index, item] of node.content.entries()) {
        if (state.y > state.maxY + 24) break;
        const prefix = formatOrderedPrefix(index, start, node.attrs.listStyle);
        renderListItemBlocks(state, item.content, prefix, state.theme.muted, indent, availWidth, fill, false);
        state.y += 2;
      }
      state.y += 3;
      return;
    }

    case "listItem": {
      renderListItemBlocks(state, node.content, "• ", state.theme.muted, indent, availWidth, fill, false);
      state.y += 2;
      return;
    }

    case "taskList": {
      for (const item of node.content) {
        if (state.y > state.maxY + 24) break;
        const checked = Boolean(item.attrs.checked);
        renderListItemBlocks(
          state,
          item.content,
          checked ? "☑ " : "☐ ",
          checked ? state.theme.accent : state.theme.muted,
          indent,
          availWidth,
          checked ? state.theme.muted : fill,
          checked,
        );
        state.y += 2;
      }
      state.y += 3;
      return;
    }

    case "taskItem": {
      const checked = Boolean(node.attrs.checked);
      renderListItemBlocks(
        state,
        node.content,
        checked ? "☑ " : "☐ ",
        checked ? state.theme.accent : state.theme.muted,
        indent,
        availWidth,
        checked ? state.theme.muted : fill,
        checked,
      );
      state.y += 2;
      return;
    }

    case "blockquote": {
      if (node.attrs.calloutTone) {
        if (state.hasContent) state.y += 4;
        const colors = calloutColors(node.attrs.calloutTone, state.theme);
        const insertIndex = state.parts.length;
        const boxTop = state.y;
        state.y += 8;
        renderBlocks(state, node.content, indent + 14, Math.max(24, availWidth - 22), state.theme.ink);
        const boxBottom = Math.max(boxTop + 28, state.y + 3);
        const boxHeight = boxBottom - boxTop;
        state.parts.splice(
          insertIndex,
          0,
          `<rect x="${indent}" y="${boxTop}" width="${availWidth}" height="${boxHeight}" rx="6" fill="${colors.bg}" />`
          + `<rect x="${indent}" y="${boxTop}" width="3" height="${boxHeight}" rx="1.5" fill="${colors.accent}" />`,
        );
        state.y = boxBottom + 6;
        state.hasContent = true;
        return;
      }
      if (state.hasContent) state.y += 3;
      const insertIndex = state.parts.length;
      const startY = state.y;
      renderBlocks(state, node.content, indent + 12, Math.max(24, availWidth - 12), state.theme.muted);
      const barHeight = Math.max(16, state.y - startY - 4);
      state.parts.splice(
        insertIndex,
        0,
        `<rect x="${indent}" y="${startY}" width="3" height="${barHeight}" rx="1.5" fill="${state.theme.quoteBar}" />`,
      );
      state.y += 4;
      return;
    }

    case "toggle": {
      const [summaryNode, bodyNode] = node.content;
      const open = Boolean(node.attrs.open);
      const headingLevel = node.attrs.headingLevel ?? 0;
      const metrics = headingLevel >= 1 && headingLevel <= 6
        ? headingMetrics(headingLevel)
        : { fontSize: 13.5, lineHeight: 19.5 };
      const summaryText = inlineNodesToSvgText(summaryNode?.content, state).replace(/\s+/g, " ").trim() || "Toggle";
      emitWrappedText(state, {
        text: summaryText,
        x: indent,
        availWidth,
        fontSize: metrics.fontSize,
        lineHeight: metrics.lineHeight,
        fontWeight: 600,
        fill,
        prefix: open ? "▾ " : "▸ ",
        prefixFill: state.theme.muted,
      });
      if (open && bodyNode?.content.length) {
        state.y += 2;
        renderBlocks(state, bodyNode.content, indent + 16, Math.max(24, availWidth - 16), inheritedFill);
      }
      state.y += 4;
      return;
    }

    case "codeBlock": {
      const rawCode = (node.content ?? []).map((n) => n.text).join("");
      const lang = (node.attrs.language ?? "").trim().toLowerCase();
      renderMermaidOrCodeBox(state, rawCode, lang === "mermaid", indent, availWidth);
      return;
    }

    case "mermaidBlock": {
      renderMermaidOrCodeBox(state, node.attrs.source, true, indent, availWidth);
      return;
    }

    case "mathBlock": {
      if (state.hasContent) state.y += 3;
      const latex = node.attrs.latex.replace(/\s+/g, " ").trim();
      emitWrappedText(state, {
        text: latex || "[Math]",
        x: indent + 6,
        availWidth: Math.max(24, availWidth - 12),
        fontSize: 12.5,
        lineHeight: 18,
        fill,
        fontFamily: NOTE_SVG_FONT_MONO,
      });
      state.y += 5;
      return;
    }

    case "table": {
      if (state.hasContent) state.y += 4;
      for (const [rowIdx, row] of node.content.entries()) {
        if (state.y > state.maxY + 24) break;
        const isHeader = row.content.length > 0 && row.content.every((c) => c.type === "tableHeader");
        const rowText = row.content
          .map((cell) => notePlainText({ type: "doc", version: 2, content: cell.content }).replace(/\s+/g, " ").trim())
          .join(" | ");
        const insertIndex = state.parts.length;
        const rowTop = state.y;
        state.y += 3;
        emitWrappedText(state, {
          text: rowText || " ",
          x: indent + 6,
          availWidth: Math.max(24, availWidth - 12),
          fontSize: 12.5,
          lineHeight: 18,
          fontWeight: isHeader || (rowIdx === 0 && !node.content.some((r) => r.content.some((c) => c.type === "tableHeader"))) ? 600 : 400,
          fill,
        });
        const rowBottom = state.y + 3;
        if (isHeader) {
          state.parts.splice(
            insertIndex,
            0,
            `<rect x="${indent}" y="${rowTop}" width="${availWidth}" height="${rowBottom - rowTop}" rx="3" fill="${state.theme.codeBg}" />`,
          );
        }
        state.parts.push(`<rect x="${indent}" y="${rowBottom}" width="${availWidth}" height="1" fill="${state.theme.border}" />`);
        state.y = rowBottom + 1;
      }
      state.y += 6;
      return;
    }

    case "horizontalRule": {
      state.parts.push(`<rect x="${indent}" y="${state.y + 5}" width="${availWidth}" height="1" fill="${state.theme.border}" />`);
      state.y += 12;
      state.hasContent = true;
      return;
    }

    case "imageBlock": {
      const src = node.attrs.src?.trim() ?? "";
      const alt = (node.attrs.alt ?? "").replace(/\s+/g, " ").trim();
      const caption = (node.attrs.caption ?? "").replace(/\s+/g, " ").trim();
      if (isNoteAssetSrc(src)) {
        const baseSrc = src.split("#")[0];
        const dataUrl = state.imageDataUrls?.[src] ?? state.imageDataUrls?.[baseSrc];
        if (isSafeImageDataUrl(dataUrl) && state.maxY - state.y >= 40) {
          if (state.hasContent) state.y += 3;
          const boxTop = state.y;
          const boxHeight = Math.min(160, Math.max(56, Math.round(availWidth * 0.55)), Math.max(40, state.maxY - state.y));
          state.parts.push(
            `<rect x="${indent}" y="${boxTop}" width="${availWidth}" height="${boxHeight}" rx="5" fill="${state.theme.codeBg}" stroke="${state.theme.border}" stroke-width="1" />`
            + `<image x="${indent + 2}" y="${boxTop + 2}" width="${Math.max(16, availWidth - 4)}" height="${Math.max(16, boxHeight - 4)}" href="${escapeXml(dataUrl.trim())}" preserveAspectRatio="xMidYMid meet" />`,
          );
          state.y = boxTop + boxHeight + 4;
          state.hasContent = true;
          if (caption) {
            emitWrappedText(state, { text: caption, x: indent, availWidth, fontSize: 11.5, lineHeight: 16, fill: state.theme.muted });
          }
          state.y += 2;
          return;
        }
        const label = alt || caption;
        boxedLine(state, indent, availWidth, label ? `[Image: ${label}]` : "[Image]", { fill: state.theme.muted, padX: 8 });
        return;
      }
      // External non-asset images never leak their URL into exported SVG.
      const fallbackText = alt || caption;
      if (fallbackText) {
        emitWrappedText(state, { text: fallbackText, x: indent, availWidth, fontSize: 13.5, lineHeight: 19.5, fill });
        state.y += 5;
      }
      return;
    }

    case "mediaBlock": {
      const kindLabel = node.attrs.mediaType === "pdf"
        ? "PDF"
        : node.attrs.mediaType === "audio"
          ? "Audio"
          : node.attrs.mediaType === "video"
            ? "Video"
            : node.attrs.mediaType === "file"
              ? "File"
              : "Media";
      const title = (node.attrs.title ?? "").replace(/\s+/g, " ").trim();
      boxedLine(
        state,
        indent,
        availWidth,
        title ? `[${kindLabel}: ${title}]` : `[${kindLabel}]`,
        { fontWeight: 500, fill: state.theme.ink, padX: 8 },
      );
      return;
    }

    case "bookmarkBlock": {
      const title = (node.attrs.title ?? "").replace(/\s+/g, " ").trim()
        || (node.attrs.siteName ?? "").replace(/\s+/g, " ").trim()
        || node.attrs.url;
      const secondary = (node.attrs.description ?? "").replace(/\s+/g, " ").trim()
        || (node.attrs.siteName && node.attrs.title ? node.attrs.siteName.trim() : undefined);
      boxedLine(state, indent, availWidth, title, {
        fontWeight: 600,
        fill: state.theme.accent,
        padX: 8,
        secondaryText: secondary,
      });
      return;
    }

    case "embedBlock": {
      if (node.attrs.targetType === "block" && node.attrs.targetBlockId) {
        renderBlockReferenceBox(state, indent, availWidth, node.attrs.targetNoteId, node.attrs.targetBlockId);
        return;
      }
      const refDoc = getReferencedDoc(state, node.attrs.targetNoteId);
      const label = (refDoc ? noteFirstLine(refDoc) : "") || (node.attrs.label ?? "").trim() || "Embedded Note";
      boxedLine(state, indent, availWidth, `[Note: ${label}]`, {
        fontWeight: 600,
        fill: state.theme.ink,
        padX: 8,
      });
      return;
    }
  }
}

function renderBlocks(
  state: LayoutState,
  nodes: readonly NoteBlockNode[],
  indent: number,
  availWidth: number,
  inheritedFill?: string,
) {
  for (const node of nodes) {
    if (state.y > state.maxY + 24) break;
    renderBlock(state, node, indent, availWidth, inheritedFill);
  }
}

export function renderNoteDocumentSvgBody(options: {
  doc: AnyNoteDocument | undefined;
  compact: boolean;
  dark: boolean;
  cardY: number;
  height: number;
  contentX: number;
  contentWidth: number;
  paddingY: number;
  noteDocuments?: Readonly<Record<string, AnyNoteDocument>>;
  tags?: readonly (NoteExportTagBadge | string)[];
  properties?: readonly NoteExportPropertyBadge[];
  imageDataUrls?: Readonly<Record<string, string>>;
  mermaidSvgs?: Readonly<Record<string, string>>;
}): string {
  const {
    doc,
    compact,
    dark,
    cardY,
    height,
    contentX,
    contentWidth,
    paddingY,
    noteDocuments,
    tags,
    properties,
    imageDataUrls,
    mermaidSvgs,
  } = options;
  const theme = dark ? DARK_THEME : LIGHT_THEME;
  if (compact) {
    const normalized = doc ? ensureNoteDocument(doc) : null;
    const firstLine = normalized ? noteFirstLine(normalized) : "";
    const label = firstLine || (doc ? "Empty note" : "Note");
    const labelFill = firstLine ? theme.ink : theme.muted;
    const truncated = truncateLine(label, contentWidth, 14);
    const baseline = cardY + Math.min(height / 2 + 5, 29);
    return `<text x="${contentX}" y="${baseline}" fill="${labelFill}" font-family="${NOTE_SVG_FONT_SANS}" font-size="14" font-weight="600"><tspan>${escapeXml(truncated)}</tspan></text>`;
  }
  if (!doc) {
    const baseline = cardY + paddingY + 13.5;
    return `<text x="${contentX}" y="${baseline}" fill="${theme.muted}" font-family="${NOTE_SVG_FONT_SANS}" font-size="13.5"><tspan>Note</tspan></text>`;
  }
  const normalizedDoc = ensureNoteDocument(doc);
  const state: LayoutState = {
    y: cardY + paddingY,
    maxY: cardY + height,
    parts: [],
    hasContent: false,
    dark,
    theme,
    noteDocuments,
    normalizedRefDocs: new Map(),
    imageDataUrls,
    mermaidSvgs,
  };
  renderEmbeddedMetadata(state, contentX, contentWidth, tags, properties);
  if (!isEmptyNoteDocument(normalizedDoc)) {
    renderBlocks(state, normalizedDoc.content, contentX, contentWidth);
  }
  if (!state.hasContent) {
    const baseline = cardY + paddingY + 13.5;
    state.parts.push(
      `<text x="${contentX}" y="${baseline}" fill="${theme.muted}" font-family="${NOTE_SVG_FONT_SANS}" font-size="13.5"><tspan>Empty note</tspan></text>`,
    );
  }
  return state.parts.join("");
}
