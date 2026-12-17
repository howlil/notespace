import { Node, mergeAttributes, wrappingInputRule } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";
import type { NoteCalloutTone } from "../../../entities/note";
import { CalloutBlockquoteNodeView } from "./callout-blockquote-view";

export interface CalloutBlockquoteOptions {
  HTMLAttributes: Record<string, unknown>;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    calloutBlockquote: {
      setCalloutTone: (tone: NoteCalloutTone | null) => ReturnType;
    };
  }
}

const VALID_CALLOUT_TONES: ReadonlySet<string> = new Set([
  "note",
  "info",
  "tip",
  "warning",
  "danger",
]);

function normalizeCalloutTone(value: unknown): NoteCalloutTone | null {
  if (typeof value === "string" && VALID_CALLOUT_TONES.has(value.trim().toLowerCase())) {
    return value.trim().toLowerCase() as NoteCalloutTone;
  }
  return null;
}

// Per Heptabase Domain C3, `> ` is owned by Toggle; `"` + Space creates a Quote.
const QUOTE_INPUT_REGEX = /^"\s$/;

export const CalloutBlockquote = Node.create<CalloutBlockquoteOptions>({
  name: "blockquote",

  addOptions() {
    return {
      HTMLAttributes: {},
    };
  },

  content: "block+",

  group: "block",

  defining: true,

  addAttributes() {
    return {
      calloutTone: {
        default: null,
        parseHTML: (element) => normalizeCalloutTone(element.getAttribute("data-callout-tone")),
        renderHTML: (attributes) => {
          const tone = normalizeCalloutTone(attributes.calloutTone);
          return tone ? { "data-callout-tone": tone } : {};
        },
      },
    };
  },

  parseHTML() {
    return [{ tag: "blockquote" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "blockquote",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes),
      0,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CalloutBlockquoteNodeView);
  },

  addCommands() {
    return {
      setBlockquote:
        () =>
        ({ commands }) => {
          return commands.wrapIn(this.name, { calloutTone: null });
        },
      toggleBlockquote:
        () =>
        ({ commands }) => {
          return commands.toggleWrap(this.name, { calloutTone: null });
        },
      unsetBlockquote:
        () =>
        ({ commands }) => {
          return commands.lift(this.name);
        },
      setCalloutTone:
        (tone) =>
        ({ commands }) => {
          return commands.updateAttributes(this.name, {
            calloutTone: normalizeCalloutTone(tone),
          });
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-Shift-b": () => this.editor.commands.toggleBlockquote(),
    };
  },

  addInputRules() {
    return [
      wrappingInputRule({
        find: QUOTE_INPUT_REGEX,
        type: this.type,
        getAttributes: () => ({ calloutTone: null }),
      }),
    ];
  },
});
