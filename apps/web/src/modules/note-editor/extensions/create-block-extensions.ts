import type { AnyExtension } from "@tiptap/core";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import Underline from "@tiptap/extension-underline";
import StarterKit from "@tiptap/starter-kit";
import { BlockIdentityExtension } from "./block-identity";
import {
  BlockSelectionExtension,
  FindReplaceExtension,
  SmartClipboardExtension,
  type BlockSelectionState,
} from "./block-interactions";
import { CalloutBlockquote } from "./callout-blockquote";
import { CodeBlockNode } from "./code-block-node";
import {
  EmbedBlockNode,
  NoteReferenceNode,
  type ReferenceNavigateHandler,
} from "./knowledge-nodes";
import { InlineMathNode, MathBlockNode } from "./math-nodes";
import { BookmarkBlockNode, ImageBlockNode, MediaBlockNode } from "./media-nodes";
import { OrderedListStyle } from "./ordered-list-style";
import {
  NotespaceTable,
  NotespaceTableCell,
  NotespaceTableHeader,
  NotespaceTableRow,
} from "./table-extensions";
import { NotespaceTaskItem } from "./task-item-rule";
import {
  FontFamilyMark,
  FontSizeMark,
  HighlightMark,
  SafeLinkMark,
  SubscriptMark,
  SuperscriptMark,
  TextColorMark,
} from "./text-marks";
import { ToggleContentNode, ToggleNode, ToggleSummaryNode } from "./toggle-node";

export interface BlockEditorCallbacks {
  onNavigateReference?: ReferenceNavigateHandler;
  onUploadFiles?: (files: File[], options?: { compact?: boolean; insertPos?: number }) => void | Promise<void>;
  onCopyMarkdown?: (markdown: string, blockIds: string[]) => void;
  onSelectionChange?: (selection: BlockSelectionState) => void;
}

export interface BlockEditorExtensionOptions extends BlockEditorCallbacks {
  placeholder?: string;
}

/**
 * Builds stable callback adapters for `createBlockEditorExtensions` so React callers can keep
 * extension arrays memoized while always invoking the latest handler closures.
 */
export function createBlockEditorCallbacks(
  source: BlockEditorCallbacks | (() => BlockEditorCallbacks),
): BlockEditorCallbacks {
  if (typeof source !== "function") {
    return {
      ...(source.onNavigateReference ? { onNavigateReference: source.onNavigateReference } : {}),
      ...(source.onUploadFiles ? { onUploadFiles: source.onUploadFiles } : {}),
      ...(source.onCopyMarkdown ? { onCopyMarkdown: source.onCopyMarkdown } : {}),
      ...(source.onSelectionChange ? { onSelectionChange: source.onSelectionChange } : {}),
    };
  }

  const initial = source();
  return {
    ...(initial.onNavigateReference
      ? {
          onNavigateReference: (target, modifiers) => {
            source().onNavigateReference?.(target, modifiers);
          },
        }
      : {}),
    ...(initial.onUploadFiles
      ? {
          onUploadFiles: (files, options) => source().onUploadFiles?.(files, options),
        }
      : {}),
    ...(initial.onCopyMarkdown
      ? {
          onCopyMarkdown: (markdown, blockIds) => {
            source().onCopyMarkdown?.(markdown, blockIds);
          },
        }
      : {}),
    ...(initial.onSelectionChange
      ? {
          onSelectionChange: (selection) => {
            source().onSelectionChange?.(selection);
          },
        }
      : {}),
  };
}

const DEFAULT_PLACEHOLDER = "Write something, or type '/' for commands…";

/**
 * Assembles the complete set of Notespace v2 Tiptap extensions without duplicate registrations.
 */
export function createBlockEditorExtensions(
  options: BlockEditorExtensionOptions = {},
): AnyExtension[] {
  const placeholderText = options.placeholder ?? DEFAULT_PLACEHOLDER;

  return [
    StarterKit.configure({
      blockquote: false,
      orderedList: false,
      codeBlock: false,
      dropcursor: false,
      heading: {
        levels: [1, 2, 3, 4, 5, 6],
      },
    }),
    Underline,
    Placeholder.configure({
      placeholder: ({ editor, node, pos }) => {
        if (node.type.name === "heading") {
          const level = typeof node.attrs.level === "number" ? node.attrs.level : 1;
          return `Heading ${level}`;
        }
        if (node.type.name === "toggleSummary") {
          return "Toggle";
        }
        if (node.type.name !== "paragraph") {
          return "";
        }
        if (typeof pos === "number" && pos >= 0 && pos <= editor.state.doc.content.size) {
          const $pos = editor.state.doc.resolve(pos);
          for (let depth = $pos.depth; depth > 0; depth -= 1) {
            const parentName = $pos.node(depth).type.name;
            if (parentName === "tableCell" || parentName === "tableHeader") {
              return "";
            }
          }
        }
        return placeholderText;
      },
      includeChildren: true,
    }),
    TaskList,
    NotespaceTaskItem.configure({
      nested: true,
    }),
    BlockIdentityExtension,
    OrderedListStyle,
    ToggleNode,
    ToggleSummaryNode,
    ToggleContentNode,
    CalloutBlockquote,
    TextColorMark,
    HighlightMark,
    SuperscriptMark,
    SubscriptMark,
    FontSizeMark,
    FontFamilyMark,
    SafeLinkMark,
    InlineMathNode,
    MathBlockNode,
    CodeBlockNode,
    NotespaceTable,
    NotespaceTableRow,
    NotespaceTableHeader,
    NotespaceTableCell,
    NoteReferenceNode.configure({
      onNavigateReference: options.onNavigateReference,
    }),
    EmbedBlockNode.configure({
      onNavigateReference: options.onNavigateReference,
    }),
    ImageBlockNode,
    MediaBlockNode,
    BookmarkBlockNode,
    BlockSelectionExtension.configure({
      onCopyMarkdown: options.onCopyMarkdown,
      onSelectionChange: options.onSelectionChange,
    }),
    FindReplaceExtension,
    SmartClipboardExtension.configure({
      onUploadFiles: options.onUploadFiles,
    }),
  ];
}
