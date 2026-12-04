import { Node, mergeAttributes, wrappingInputRule } from "@tiptap/core";
import type { NoteListStyle } from "../../../entities/note";

export interface OrderedListStyleOptions {
  itemTypeName: string;
  HTMLAttributes: Record<string, unknown>;
  keepMarks: boolean;
  keepAttributes: boolean;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    orderedListStyle: {
      toggleStyledOrderedList: (listStyle?: NoteListStyle) => ReturnType;
      setOrderedListStyle: (listStyle: NoteListStyle) => ReturnType;
    };
  }
}

const VALID_LIST_STYLES: ReadonlySet<string> = new Set([
  "decimal",
  "lower-alpha",
  "lower-roman",
]);

const ROMAN_START_MAP: Readonly<Record<string, number>> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
};

function normalizeListStyle(raw: unknown): NoteListStyle {
  if (typeof raw === "string" && VALID_LIST_STYLES.has(raw)) {
    return raw as NoteListStyle;
  }
  return "decimal";
}

function parseListStyleFromElement(element: HTMLElement): NoteListStyle {
  const dataStyle = element.getAttribute("data-list-style");
  if (dataStyle && VALID_LIST_STYLES.has(dataStyle)) {
    return dataStyle as NoteListStyle;
  }
  const typeAttr = element.getAttribute("type");
  if (typeAttr === "a") return "lower-alpha";
  if (typeAttr === "i") return "lower-roman";

  const cssStyle = element.style.listStyleType?.trim().toLowerCase();
  if (cssStyle === "lower-alpha" || cssStyle === "lower-latin") return "lower-alpha";
  if (cssStyle === "lower-roman") return "lower-roman";
  return "decimal";
}

// Check roman first so `i. ` matches lower-roman while `a. ` matches lower-alpha.
const ROMAN_INPUT_REGEX = /^(i|ii|iii|iv|v|vi|vii|viii|ix|x)\.\s$/i;
const ALPHA_INPUT_REGEX = /^([a-z])\.\s$/;
const DECIMAL_INPUT_REGEX = /^(\d+)\.\s$/;

export const OrderedListStyle = Node.create<OrderedListStyleOptions>({
  name: "orderedList",

  addOptions() {
    return {
      itemTypeName: "listItem",
      HTMLAttributes: {},
      keepMarks: false,
      keepAttributes: false,
    };
  },

  group: "block list",

  content() {
    return `${this.options.itemTypeName}+`;
  },

  defining: true,

  addAttributes() {
    return {
      start: {
        default: 1,
        parseHTML: (element) => {
          if (!element.hasAttribute("start")) return 1;
          const parsed = Number.parseInt(element.getAttribute("start") || "1", 10);
          return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
        },
        renderHTML: (attributes) => {
          const start = typeof attributes.start === "number" ? attributes.start : 1;
          return start !== 1 ? { start } : {};
        },
      },
      listStyle: {
        default: "decimal" satisfies NoteListStyle,
        parseHTML: (element) => parseListStyleFromElement(element),
        renderHTML: (attributes) => {
          const style = normalizeListStyle(attributes.listStyle);
          return {
            "data-list-style": style,
            style: `list-style-type: ${style};`,
          };
        },
      },
    };
  },

  parseHTML() {
    return [{ tag: "ol" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "ol",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes),
      0,
    ];
  },

  addCommands() {
    return {
      toggleOrderedList:
        () =>
        ({ commands, chain }) => {
          if (this.options.keepAttributes) {
            return chain()
              .toggleList(this.name, this.options.itemTypeName, this.options.keepMarks)
              .updateAttributes("listItem", this.editor.getAttributes("textStyle"))
              .run();
          }
          return commands.toggleList(this.name, this.options.itemTypeName, this.options.keepMarks);
        },
      toggleStyledOrderedList:
        (listStyle) =>
        ({ commands, chain }) => {
          const targetStyle = listStyle ? normalizeListStyle(listStyle) : undefined;
          if (this.options.keepAttributes) {
            const toggled = chain()
              .toggleList(this.name, this.options.itemTypeName, this.options.keepMarks)
              .updateAttributes("listItem", this.editor.getAttributes("textStyle"));
            if (targetStyle) {
              return toggled.updateAttributes(this.name, { listStyle: targetStyle }).run();
            }
            return toggled.run();
          }
          if (targetStyle) {
            return chain()
              .toggleList(this.name, this.options.itemTypeName, this.options.keepMarks)
              .updateAttributes(this.name, { listStyle: targetStyle })
              .run();
          }
          return commands.toggleList(this.name, this.options.itemTypeName, this.options.keepMarks);
        },
      setOrderedListStyle:
        (listStyle) =>
        ({ commands }) => {
          const normalized = normalizeListStyle(listStyle);
          return commands.updateAttributes(this.name, { listStyle: normalized });
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-Shift-7": () => this.editor.commands.toggleOrderedList(),
    };
  },

  addInputRules() {
    return [
      wrappingInputRule({
        find: ROMAN_INPUT_REGEX,
        type: this.type,
        keepMarks: this.options.keepMarks,
        keepAttributes: this.options.keepAttributes,
        getAttributes: (match) => {
          const key = match[1].toLowerCase();
          const start = ROMAN_START_MAP[key] ?? 1;
          return { start, listStyle: "lower-roman" satisfies NoteListStyle };
        },
        joinPredicate: (match, node) => {
          const key = match[1].toLowerCase();
          const start = ROMAN_START_MAP[key] ?? 1;
          return (
            node.attrs.listStyle === "lower-roman"
            && node.childCount + (node.attrs.start ?? 1) === start
          );
        },
        editor: this.editor,
      }),
      wrappingInputRule({
        find: ALPHA_INPUT_REGEX,
        type: this.type,
        keepMarks: this.options.keepMarks,
        keepAttributes: this.options.keepAttributes,
        getAttributes: (match) => {
          const start = Math.max(1, match[1].charCodeAt(0) - 96);
          return { start, listStyle: "lower-alpha" satisfies NoteListStyle };
        },
        joinPredicate: (match, node) => {
          const start = Math.max(1, match[1].charCodeAt(0) - 96);
          return (
            node.attrs.listStyle === "lower-alpha"
            && node.childCount + (node.attrs.start ?? 1) === start
          );
        },
        editor: this.editor,
      }),
      wrappingInputRule({
        find: DECIMAL_INPUT_REGEX,
        type: this.type,
        keepMarks: this.options.keepMarks,
        keepAttributes: this.options.keepAttributes,
        getAttributes: (match) => {
          const start = Number.parseInt(match[1], 10);
          return {
            start: Number.isFinite(start) && start > 0 ? start : 1,
            listStyle: "decimal" satisfies NoteListStyle,
          };
        },
        joinPredicate: (match, node) => {
          const start = Number.parseInt(match[1], 10);
          return (
            normalizeListStyle(node.attrs.listStyle) === "decimal"
            && node.childCount + (node.attrs.start ?? 1) === start
          );
        },
        editor: this.editor,
      }),
    ];
  },
});
