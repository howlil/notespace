import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import {
  generateBlockId,
  isValidNoteBlockId,
  NOTE_HIGHLIGHT_TONES,
  NOTE_MAX_INDENT,
  NOTE_TEXT_COLOR_TONES,
  normalizeNoteHexColor,
  normalizeNoteIndent,
  normalizeNoteLineHeight,
  type NoteHighlightValue,
  type NoteLineHeight,
  type NoteTextAlign,
  type NoteTextColorValue,
} from "../../../entities/note";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    blockIdentity: {
      setTextAlign: (align: NoteTextAlign) => ReturnType;
      unsetTextAlign: () => ReturnType;
      setLineHeight: (lineHeight: NoteLineHeight | null) => ReturnType;
      increaseBlockIndent: () => ReturnType;
      decreaseBlockIndent: () => ReturnType;
    };
  }
}

export const ADDRESSABLE_BLOCK_TYPES = [
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "toggle",
  "blockquote",
  "horizontalRule",
  "codeBlock",
  "mathBlock",
  "mermaidBlock",
  "table",
  "imageBlock",
  "mediaBlock",
  "bookmarkBlock",
  "embedBlock",
] as const;

export const ADDRESSABLE_BLOCK_TYPE_SET: ReadonlySet<string> = new Set(ADDRESSABLE_BLOCK_TYPES);

export const TEXT_STYLED_BLOCK_TYPES = [
  "paragraph",
  "heading",
  "toggle",
  "blockquote",
] as const;

export const BLOCK_IDENTITY_PLUGIN_KEY = new PluginKey("notespaceBlockIdentity");
export const ENSURE_BLOCK_IDS_META = "notespace:ensureBlockIds";

const HIGHLIGHT_TONE_SET: ReadonlySet<string> = new Set(NOTE_HIGHLIGHT_TONES);
const TEXT_COLOR_TONE_SET: ReadonlySet<string> = new Set(NOTE_TEXT_COLOR_TONES);

function parseBlockBgColor(value: string | null): NoteHighlightValue | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (HIGHLIGHT_TONE_SET.has(trimmed)) return trimmed as NoteHighlightValue;
  return normalizeNoteHexColor(trimmed);
}

function parseBlockTextColor(value: string | null): NoteTextColorValue | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (TEXT_COLOR_TONE_SET.has(trimmed)) return trimmed as NoteTextColorValue;
  return normalizeNoteHexColor(trimmed);
}

function parseTextAlign(value: string | null): NoteTextAlign | null {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "left" || trimmed === "center" || trimmed === "right" || trimmed === "justify") return trimmed;
  return null;
}

function nextUniqueBlockId(seen: Set<string>): string {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const candidate = generateBlockId();
    if (isValidNoteBlockId(candidate) && !seen.has(candidate)) {
      seen.add(candidate);
      return candidate;
    }
  }
  let suffix = 1;
  while (seen.has(`b_${suffix}`)) suffix += 1;
  const fallback = `b_${suffix}`;
  seen.add(fallback);
  return fallback;
}

export const BlockIdentityExtension = Extension.create({
  name: "blockIdentity",

  addGlobalAttributes() {
    return [
      {
        types: [...ADDRESSABLE_BLOCK_TYPES],
        attributes: {
          blockId: {
            default: null,
            parseHTML: (element) => {
              const raw = element.getAttribute("data-block-id");
              return isValidNoteBlockId(raw) ? raw : null;
            },
            renderHTML: (attributes) => {
              const id = attributes.blockId;
              if (!isValidNoteBlockId(id)) return {};
              return { "data-block-id": id };
            },
          },
        },
      },
      {
        types: [...TEXT_STYLED_BLOCK_TYPES],
        attributes: {
          bgColor: {
            default: null,
            parseHTML: (element) => parseBlockBgColor(element.getAttribute("data-bg-color")),
            renderHTML: (attributes) => {
              const bgColor = parseBlockBgColor(attributes.bgColor);
              if (!bgColor) return {};
              const isHex = bgColor.startsWith("#");
              return {
                "data-bg-color": bgColor,
                ...(isHex
                  ? { style: `background-color: color-mix(in srgb, ${bgColor} 18%, transparent);` }
                  : {}),
              };
            },
          },
          textColor: {
            default: null,
            parseHTML: (element) => parseBlockTextColor(element.getAttribute("data-text-color")),
            renderHTML: (attributes) => {
              const textColor = parseBlockTextColor(attributes.textColor);
              if (!textColor) return {};
              const isHex = textColor.startsWith("#");
              return {
                "data-text-color": textColor,
                ...(isHex ? { style: `color: ${textColor};` } : {}),
              };
            },
          },
        },
      },
      {
        types: ["paragraph", "heading"],
        attributes: {
          dir: {
            default: "auto",
            parseHTML: () => "auto",
            renderHTML: () => ({ dir: "auto" }),
          },
        },
      },
      {
        types: ["paragraph", "heading"],
        attributes: {
          textAlign: {
            default: null,
            parseHTML: (element) => parseTextAlign(
              element.getAttribute("data-text-align") || element.style.textAlign || null,
            ),
            renderHTML: (attributes) => {
              const align = parseTextAlign(attributes.textAlign);
              if (!align || align === "left") return {};
              return {
                "data-text-align": align,
                style: `text-align: ${align};`,
              };
            },
          },
          lineHeight: {
            default: null,
            parseHTML: (element) => normalizeNoteLineHeight(
              element.getAttribute("data-line-height") || element.style.lineHeight || null,
            ),
            renderHTML: (attributes) => {
              const lh = normalizeNoteLineHeight(attributes.lineHeight);
              if (!lh) return {};
              return {
                "data-line-height": lh,
                style: `line-height: ${lh};`,
              };
            },
          },
          indent: {
            default: null,
            parseHTML: (element) => {
              const level = normalizeNoteIndent(element.getAttribute("data-indent"));
              return level && level > 0 ? level : null;
            },
            renderHTML: (attributes) => {
              const level = normalizeNoteIndent(attributes.indent);
              if (!level || level <= 0) return {};
              return {
                "data-indent": String(level),
              };
            },
          },
        },
      },
    ];
  },

  addCommands() {
    const updateBlocksInSelection = (
      state: EditorState,
      dispatch: ((tr: Transaction) => void) | undefined,
      updater: (node: ProseMirrorNode) => Record<string, unknown> | null,
    ): boolean => {
      const { from, to } = state.selection;
      const tr = state.tr;
      let changed = false;
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (node.type.name === "paragraph" || node.type.name === "heading") {
          const patch = updater(node);
          if (patch) {
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...patch });
            changed = true;
          }
          return false;
        }
        return true;
      });
      if (!changed) return false;
      if (dispatch) dispatch(tr);
      return true;
    };

    return {
      setTextAlign:
        (align) =>
        ({ state, dispatch }) =>
          updateBlocksInSelection(state, dispatch, () => ({
            textAlign: align === "left" ? null : align,
          })),
      unsetTextAlign:
        () =>
        ({ state, dispatch }) =>
          updateBlocksInSelection(state, dispatch, () => ({ textAlign: null })),
      setLineHeight:
        (lineHeight) =>
        ({ state, dispatch }) =>
          updateBlocksInSelection(state, dispatch, () => ({
            lineHeight: lineHeight ? normalizeNoteLineHeight(lineHeight) : null,
          })),
      increaseBlockIndent:
        () =>
        ({ state, dispatch }) =>
          updateBlocksInSelection(state, dispatch, (node) => {
            const current = normalizeNoteIndent(node.attrs?.indent) ?? 0;
            const next = Math.min(NOTE_MAX_INDENT, current + 1);
            return next !== current ? { indent: next } : null;
          }),
      decreaseBlockIndent:
        () =>
        ({ state, dispatch }) =>
          updateBlocksInSelection(state, dispatch, (node) => {
            const current = normalizeNoteIndent(node.attrs?.indent) ?? 0;
            const next = Math.max(0, current - 1);
            return next !== current ? { indent: next > 0 ? next : null } : null;
          }),
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: BLOCK_IDENTITY_PLUGIN_KEY,
        appendTransaction(transactions, _oldState, newState) {
          const shouldCheck = transactions.some(
            (tr) => tr.docChanged || Boolean(tr.getMeta(ENSURE_BLOCK_IDS_META)),
          );
          if (!shouldCheck) return null;

          const seen = new Set<string>();
          let modified = false;
          const tr = newState.tr;

          newState.doc.descendants((node, pos) => {
            if (!ADDRESSABLE_BLOCK_TYPE_SET.has(node.type.name)) {
              return true;
            }
            const currentId = node.attrs.blockId;
            if (isValidNoteBlockId(currentId) && !seen.has(currentId)) {
              seen.add(currentId);
              return true;
            }
            const freshId = nextUniqueBlockId(seen);
            tr.setNodeAttribute(pos, "blockId", freshId);
            modified = true;
            return true;
          });

          if (!modified) return null;
          tr.setMeta("addToHistory", false);
          return tr;
        },
      }),
    ];
  },
});
