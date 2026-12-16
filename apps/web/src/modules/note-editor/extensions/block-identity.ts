import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import {
  generateBlockId,
  isValidNoteBlockId,
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  normalizeNoteHexColor,
  type NoteHighlightValue,
  type NoteTextAlign,
  type NoteTextColorValue,
} from "../../../entities/note";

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
        types: ["paragraph"],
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
        },
      },
    ];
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
