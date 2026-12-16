import { Mark, mergeAttributes } from "@tiptap/core";
import Link from "@tiptap/extension-link";
import {
  isSafeNoteLink,
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  normalizeNoteHexColor,
  type NoteHighlightValue,
  type NoteTextColorValue,
} from "../../../entities/note";

const HIGHLIGHT_TONE_SET: ReadonlySet<string> = new Set(NOTE_HIGHLIGHT_TONES);
const TEXT_COLOR_TONE_SET: ReadonlySet<string> = new Set(NOTE_TEXT_COLOR_TONES);

function parseTextColorValue(raw: unknown): NoteTextColorValue | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (TEXT_COLOR_TONE_SET.has(trimmed)) return trimmed as NoteTextColorValue;
  return normalizeNoteHexColor(trimmed);
}

function parseHighlightValue(raw: unknown): NoteHighlightValue | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (HIGHLIGHT_TONE_SET.has(trimmed)) return trimmed as NoteHighlightValue;
  return normalizeNoteHexColor(trimmed);
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    textColor: {
      setTextColor: (color: NoteTextColorValue) => ReturnType;
      unsetTextColor: () => ReturnType;
    };
    highlight: {
      setHighlight: (tone?: NoteHighlightValue) => ReturnType;
      toggleHighlight: (tone?: NoteHighlightValue) => ReturnType;
      unsetHighlight: () => ReturnType;
    };
  }
}

export const TextColorMark = Mark.create({
  name: "textColor",

  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element) => parseTextColorValue(element.getAttribute("data-color")),
        renderHTML: (attributes) => {
          const color = parseTextColorValue(attributes.color);
          if (!color) return {};
          const isHex = color.startsWith("#");
          return {
            "data-color": color,
            class: isHex ? "notespace-note-tc" : `notespace-note-tc notespace-note-tc-${color}`,
            ...(isHex ? { style: `color: ${color};` } : {}),
          };
        },
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "span[data-color]",
        getAttrs: (element) => {
          if (typeof element === "string") return false;
          const color = parseTextColorValue(element.getAttribute("data-color"));
          return color ? { color } : false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setTextColor:
        (color) =>
        ({ commands }) => {
          const normalized = parseTextColorValue(color);
          if (!normalized) return false;
          return commands.setMark(this.name, { color: normalized });
        },
      unsetTextColor:
        () =>
        ({ commands }) => {
          return commands.unsetMark(this.name);
        },
    };
  },
});

export const HighlightMark = Mark.create({
  name: "highlight",

  addAttributes() {
    return {
      tone: {
        default: "yellow" satisfies NoteHighlightValue,
        parseHTML: (element) => parseHighlightValue(element.getAttribute("data-tone")) ?? "yellow",
        renderHTML: (attributes) => {
          const tone = parseHighlightValue(attributes.tone) ?? "yellow";
          const isHex = tone.startsWith("#");
          return {
            "data-tone": tone,
            class: isHex ? "notespace-note-hl" : `notespace-note-hl notespace-note-hl-${tone}`,
            ...(isHex
              ? { style: `background-color: color-mix(in srgb, ${tone} 34%, transparent);` }
              : {}),
          };
        },
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "mark[data-tone]",
        getAttrs: (element) => {
          if (typeof element === "string") return false;
          const tone = parseHighlightValue(element.getAttribute("data-tone")) ?? "yellow";
          return { tone };
        },
      },
      {
        tag: "mark",
        getAttrs: () => ({ tone: "yellow" }),
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ["mark", mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setHighlight:
        (tone = "yellow") =>
        ({ commands }) => {
          const normalized = parseHighlightValue(tone) ?? "yellow";
          return commands.setMark(this.name, { tone: normalized });
        },
      toggleHighlight:
        (tone = "yellow") =>
        ({ commands }) => {
          const normalized = parseHighlightValue(tone) ?? "yellow";
          return commands.toggleMark(this.name, { tone: normalized });
        },
      unsetHighlight:
        () =>
        ({ commands }) => {
          return commands.unsetMark(this.name);
        },
    };
  },
});

export const SafeLinkMark = Link.extend({
  addOptions() {
    return {
      ...this.parent?.(),
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
      HTMLAttributes: {
        rel: "noopener noreferrer nofollow",
        target: "_blank",
        class: "notespace-note-link",
      },
      validate: (href: string) => isSafeNoteLink(href),
      isAllowedUri: (url: string) => isSafeNoteLink(url),
    };
  },

  parseHTML() {
    return [
      {
        tag: 'a[href]:not([href *= "javascript:" i]):not([href *= "vbscript:" i]):not([href *= "data:" i])',
        getAttrs: (element) => {
          if (typeof element === "string") return false;
          const href = element.getAttribute("href")?.trim() ?? "";
          if (!isSafeNoteLink(href)) return false;
          return { href };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const rawHref = typeof HTMLAttributes.href === "string" ? HTMLAttributes.href.trim() : "";
    if (!isSafeNoteLink(rawHref)) {
      return ["span", { class: "notespace-blocked-link" }, 0];
    }
    const isInternal = rawHref.startsWith("/");
    return [
      "a",
      mergeAttributes(
        this.options.HTMLAttributes,
        HTMLAttributes,
        isInternal ? { target: null, rel: null } : { target: "_blank", rel: "noopener noreferrer nofollow" },
      ),
      0,
    ];
  },

  addCommands() {
    const parentCommands = this.parent?.();
    return {
      ...parentCommands,
      setLink:
        (attributes) =>
        (props) => {
          if (!attributes?.href || !isSafeNoteLink(attributes.href)) {
            return false;
          }
          return parentCommands?.setLink?.(attributes)(props) ?? false;
        },
      toggleLink:
        (attributes) =>
        (props) => {
          if (attributes?.href && !isSafeNoteLink(attributes.href)) {
            return false;
          }
          return parentCommands?.toggleLink?.(attributes)(props) ?? false;
        },
    };
  },
});
