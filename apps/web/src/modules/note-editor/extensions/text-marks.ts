import { Mark, mergeAttributes } from "@tiptap/core";
import Link from "@tiptap/extension-link";
import {
  isSafeNoteLink,
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  normalizeNoteFontFamily,
  normalizeNoteFontSize,
  normalizeNoteHexColor,
  type NoteFontFamily,
  type NoteFontSize,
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
    superscript: {
      setSuperscript: () => ReturnType;
      toggleSuperscript: () => ReturnType;
      unsetSuperscript: () => ReturnType;
    };
    subscript: {
      setSubscript: () => ReturnType;
      toggleSubscript: () => ReturnType;
      unsetSubscript: () => ReturnType;
    };
    fontSize: {
      setFontSize: (size: NoteFontSize) => ReturnType;
      unsetFontSize: () => ReturnType;
    };
    fontFamily: {
      setFontFamily: (family: NoteFontFamily) => ReturnType;
      unsetFontFamily: () => ReturnType;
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

export const SuperscriptMark = Mark.create({
  name: "superscript",

  excludes: "subscript",

  parseHTML() {
    return [
      { tag: "sup" },
      {
        style: "vertical-align",
        getAttrs: (value) => (value === "super" ? {} : false),
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ["sup", mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setSuperscript:
        () =>
        ({ commands }) =>
          commands.setMark(this.name),
      toggleSuperscript:
        () =>
        ({ commands }) =>
          commands.toggleMark(this.name),
      unsetSuperscript:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-.": () => this.editor.commands.toggleSuperscript(),
    };
  },
});

export const SubscriptMark = Mark.create({
  name: "subscript",

  excludes: "superscript",

  parseHTML() {
    return [
      { tag: "sub" },
      {
        style: "vertical-align",
        getAttrs: (value) => (value === "sub" ? {} : false),
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ["sub", mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setSubscript:
        () =>
        ({ commands }) =>
          commands.setMark(this.name),
      toggleSubscript:
        () =>
        ({ commands }) =>
          commands.toggleMark(this.name),
      unsetSubscript:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-,": () => this.editor.commands.toggleSubscript(),
    };
  },
});

export const FontSizeMark = Mark.create({
  name: "fontSize",

  addAttributes() {
    return {
      size: {
        default: null,
        parseHTML: (element) =>
          normalizeNoteFontSize(element.getAttribute("data-font-size") || element.style.fontSize),
        renderHTML: (attributes) => {
          const size = normalizeNoteFontSize(attributes.size);
          if (!size) return {};
          return {
            "data-font-size": size,
            style: `font-size: ${size};`,
          };
        },
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "span[data-font-size]",
        getAttrs: (element) => {
          if (typeof element === "string") return false;
          const size = normalizeNoteFontSize(element.getAttribute("data-font-size"));
          return size ? { size } : false;
        },
      },
      {
        style: "font-size",
        getAttrs: (value) => {
          const size = normalizeNoteFontSize(value);
          return size ? { size } : false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setFontSize:
        (size) =>
        ({ commands }) => {
          const normalized = normalizeNoteFontSize(size);
          if (!normalized) return false;
          return commands.setMark(this.name, { size: normalized });
        },
      unsetFontSize:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },
});

export const FontFamilyMark = Mark.create({
  name: "fontFamily",

  addAttributes() {
    return {
      family: {
        default: null,
        parseHTML: (element) => normalizeNoteFontFamily(element.getAttribute("data-font-family")),
        renderHTML: (attributes) => {
          const family = normalizeNoteFontFamily(attributes.family);
          if (!family) return {};
          return {
            "data-font-family": family,
            class: `notespace-font-${family}`,
          };
        },
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "span[data-font-family]",
        getAttrs: (element) => {
          if (typeof element === "string") return false;
          const family = normalizeNoteFontFamily(element.getAttribute("data-font-family"));
          return family ? { family } : false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setFontFamily:
        (family) =>
        ({ commands }) => {
          const normalized = normalizeNoteFontFamily(family);
          if (!normalized) return false;
          return commands.setMark(this.name, { family: normalized });
        },
      unsetFontFamily:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },
});
