import { InputRule, Node, mergeAttributes } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { ChevronRight } from "lucide-react";
import { generateBlockId } from "../../../entities/note";
import { cn } from "../../../shared/ui";

export type ToggleHeadingLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface ToggleNodeAttrs {
  open?: boolean;
  headingLevel?: ToggleHeadingLevel;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    toggle: {
      setToggle: (attrs?: ToggleNodeAttrs) => ReturnType;
      toggleCollapse: (posOrBlockId?: number | string) => ReturnType;
      expandTogglesByIds: (blockIds: string[]) => ReturnType;
    };
  }
}

function normalizeHeadingLevel(raw: unknown): ToggleHeadingLevel {
  const num = typeof raw === "number" ? raw : Number.parseInt(String(raw ?? "0"), 10);
  if (Number.isInteger(num) && num >= 1 && num <= 6) {
    return num as ToggleHeadingLevel;
  }
  return 0;
}

const HEADING_SUMMARY_CLASSES: Readonly<Record<ToggleHeadingLevel, string>> = {
  0: "",
  1: "[&>[data-type=toggleSummary]]:text-2xl [&>[data-type=toggleSummary]]:font-bold [&>[data-type=toggleSummary]]:leading-tight",
  2: "[&>[data-type=toggleSummary]]:text-xl [&>[data-type=toggleSummary]]:font-semibold [&>[data-type=toggleSummary]]:leading-snug",
  3: "[&>[data-type=toggleSummary]]:text-lg [&>[data-type=toggleSummary]]:font-semibold [&>[data-type=toggleSummary]]:leading-snug",
  4: "[&>[data-type=toggleSummary]]:text-base [&>[data-type=toggleSummary]]:font-semibold",
  5: "[&>[data-type=toggleSummary]]:text-sm [&>[data-type=toggleSummary]]:font-semibold",
  6: "[&>[data-type=toggleSummary]]:text-xs [&>[data-type=toggleSummary]]:font-semibold [&>[data-type=toggleSummary]]:uppercase [&>[data-type=toggleSummary]]:tracking-wide",
};

function ToggleNodeView({ node, updateAttributes }: NodeViewProps) {
  const open = node.attrs.open !== false;
  const headingLevel = normalizeHeadingLevel(node.attrs.headingLevel);
  const blockId = typeof node.attrs.blockId === "string" ? node.attrs.blockId : undefined;
  const bgColor = typeof node.attrs.bgColor === "string" ? node.attrs.bgColor : undefined;
  const textColor = typeof node.attrs.textColor === "string" ? node.attrs.textColor : undefined;

  return (
    <NodeViewWrapper
      as="div"
      data-type="toggle"
      data-open={open ? "true" : "false"}
      data-heading-level={headingLevel}
      data-block-id={blockId}
      data-bg-color={bgColor}
      data-text-color={textColor}
      className={cn(
        "notespace-toggle-block my-1 flex items-start gap-1 rounded-md py-0.5",
        bgColor && "px-2 py-1",
      )}
    >
      <button
        type="button"
        contentEditable={false}
        aria-expanded={open}
        aria-label={open ? "Collapse toggle" : "Expand toggle"}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          updateAttributes({ open: !open });
        }}
        className={cn(
          "mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted transition-colors hover:bg-tint hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
          headingLevel === 1 && "mt-1.5",
          headingLevel === 2 && "mt-1",
        )}
      >
        <ChevronRight
          className={cn(
            "size-3.5 transition-transform duration-150",
            open && "rotate-90",
          )}
          aria-hidden="true"
        />
      </button>
      <NodeViewContent
        className={cn(
          "notespace-toggle-inner min-w-0 flex-1",
          HEADING_SUMMARY_CLASSES[headingLevel],
          !open && "[&>[data-type=toggleContent]]:hidden",
        )}
      />
    </NodeViewWrapper>
  );
}

export const ToggleSummaryNode = Node.create({
  name: "toggleSummary",

  content: "inline*",

  defining: true,

  parseHTML() {
    return [{ tag: "summary" }, { tag: 'div[data-type="toggleSummary"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "toggleSummary",
        class: "notespace-toggle-summary min-h-[1.5em] leading-relaxed",
      }),
      0,
    ];
  },
});

export const ToggleContentNode = Node.create({
  name: "toggleContent",

  content: "block+",

  defining: true,

  parseHTML() {
    return [{ tag: 'div[data-type="toggleContent"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "toggleContent",
        class: "notespace-toggle-content mt-1 pl-2 border-l border-line/70",
      }),
      0,
    ];
  },
});

function findEnclosingToggle($pos: TextSelection["$from"]): { depth: number; pos: number } | null {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === "toggle") {
      return { depth, pos: $pos.before(depth) };
    }
  }
  return null;
}

const HEADING_TOGGLE_INPUT_REGEX = /^>(#{1,6})\s$/;
const PLAIN_TOGGLE_INPUT_REGEX = /^>\s$/;

export const ToggleNode = Node.create({
  name: "toggle",

  group: "block",

  content: "toggleSummary toggleContent",

  defining: true,

  addAttributes() {
    return {
      open: {
        default: true,
        parseHTML: (element) => {
          if (element.tagName.toLowerCase() === "details") {
            return element.hasAttribute("open") && element.getAttribute("open") !== "false";
          }
          const attr = element.getAttribute("data-open");
          return attr === null ? true : attr !== "false";
        },
        renderHTML: (attributes) => ({
          "data-open": attributes.open === false ? "false" : "true",
        }),
      },
      headingLevel: {
        default: 0 as ToggleHeadingLevel,
        parseHTML: (element) => normalizeHeadingLevel(element.getAttribute("data-heading-level")),
        renderHTML: (attributes) => {
          const level = normalizeHeadingLevel(attributes.headingLevel);
          return level > 0 ? { "data-heading-level": String(level) } : {};
        },
      },
    };
  },

  parseHTML() {
    return [
      { tag: 'div[data-type="toggle"]' },
      { tag: "details" },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-type": "toggle" }),
      0,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ToggleNodeView);
  },

  addCommands() {
    return {
      setToggle:
        (attrs) =>
        ({ state, dispatch }) => {
          const { schema, selection } = state;
          const toggleType = schema.nodes.toggle;
          const summaryType = schema.nodes.toggleSummary;
          const contentType = schema.nodes.toggleContent;
          const paragraphType = schema.nodes.paragraph;
          if (!toggleType || !summaryType || !contentType || !paragraphType) return false;

          const $from = selection.$from;
          const parentBlock = $from.parent;
          const blockPos = $from.before($from.depth);
          const blockEnd = $from.after($from.depth);

          const open = attrs?.open ?? true;
          const headingLevel = normalizeHeadingLevel(attrs?.headingLevel);

          const summaryContent = parentBlock.isTextblock ? parentBlock.content : undefined;
          const summaryNode = summaryType.create(null, summaryContent);
          const bodyParagraph = paragraphType.create({ blockId: generateBlockId() });
          const contentNode = contentType.create(null, [bodyParagraph]);
          const preservedId = typeof parentBlock.attrs?.blockId === "string" && parentBlock.attrs.blockId
            ? parentBlock.attrs.blockId
            : generateBlockId();

          const toggleNode = toggleType.create(
            {
              blockId: preservedId,
              open,
              headingLevel,
            },
            [summaryNode, contentNode],
          );

          if (!dispatch) return true;
          const tr = state.tr.replaceRangeWith(blockPos, blockEnd, toggleNode);
          // Place cursor at end of toggleSummary: togglePos + 1 (summary start) + 1 (inside summary) + summary size
          const summaryCursorPos = blockPos + 2 + summaryNode.content.size;
          tr.setSelection(TextSelection.create(tr.doc, Math.min(summaryCursorPos, tr.doc.content.size)));
          dispatch(tr.scrollIntoView());
          return true;
        },

      toggleCollapse:
        (posOrBlockId) =>
        ({ state, dispatch }) => {
          let targetPos: number | null = null;
          let targetOpen = true;

          if (typeof posOrBlockId === "number") {
            const node = state.doc.nodeAt(posOrBlockId);
            if (node?.type.name === "toggle") {
              targetPos = posOrBlockId;
              targetOpen = node.attrs.open !== false;
            }
          } else if (typeof posOrBlockId === "string") {
            state.doc.descendants((node, pos) => {
              if (targetPos !== null) return false;
              if (node.type.name === "toggle" && node.attrs.blockId === posOrBlockId) {
                targetPos = pos;
                targetOpen = node.attrs.open !== false;
                return false;
              }
              return true;
            });
          } else {
            const enclosing = findEnclosingToggle(state.selection.$from);
            if (enclosing) {
              const node = state.doc.nodeAt(enclosing.pos);
              if (node?.type.name === "toggle") {
                targetPos = enclosing.pos;
                targetOpen = node.attrs.open !== false;
              }
            }
          }

          if (targetPos === null) return false;
          if (!dispatch) return true;
          const tr = state.tr.setNodeAttribute(targetPos, "open", !targetOpen);
          dispatch(tr);
          return true;
        },

      expandTogglesByIds:
        (blockIds) =>
        ({ state, dispatch }) => {
          if (!blockIds.length) return false;
          const idSet = new Set(blockIds);
          const tr = state.tr;
          let modified = false;

          state.doc.descendants((node, pos) => {
            if (node.type.name === "toggle" && typeof node.attrs.blockId === "string" && idSet.has(node.attrs.blockId)) {
              if (node.attrs.open === false) {
                tr.setNodeAttribute(pos, "open", true);
                modified = true;
              }
            }
            return true;
          });

          if (!modified) return false;
          if (dispatch) {
            dispatch(tr);
          }
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-Enter": () => {
        const enclosing = findEnclosingToggle(this.editor.state.selection.$from);
        if (!enclosing) return false;
        return this.editor.commands.toggleCollapse(enclosing.pos);
      },

      Enter: () => {
        const { state, view } = this.editor;
        const { selection, schema } = state;
        if (!selection.empty) return false;
        const $from = selection.$from;
        if ($from.parent.type.name !== "toggleSummary") return false;

        const enclosing = findEnclosingToggle($from);
        if (!enclosing) return false;

        const toggleNode = state.doc.nodeAt(enclosing.pos);
        if (!toggleNode) return false;

        const summaryDepth = $from.depth;
        const atEndOfSummary = $from.parentOffset === $from.parent.content.size;
        const isOpen = toggleNode.attrs.open !== false;

        if (atEndOfSummary) {
          if (isOpen) {
            // Focus first block inside toggleContent
            const contentStart = $from.after(summaryDepth);
            const targetPos = Math.min(contentStart + 2, state.doc.content.size);
            const tr = state.tr.setSelection(TextSelection.near(state.doc.resolve(targetPos)));
            view.dispatch(tr.scrollIntoView());
            return true;
          }
          // When collapsed, insert a new paragraph immediately after the toggle
          const paragraphType = schema.nodes.paragraph;
          if (!paragraphType) return false;
          const afterTogglePos = enclosing.pos + toggleNode.nodeSize;
          const newPara = paragraphType.create({ blockId: generateBlockId() });
          const tr = state.tr.insert(afterTogglePos, newPara);
          tr.setSelection(TextSelection.create(tr.doc, afterTogglePos + 1));
          view.dispatch(tr.scrollIntoView());
          return true;
        }

        // In the middle of summary: split trailing inline text into a new paragraph at start of toggleContent
        const paragraphType = schema.nodes.paragraph;
        if (!paragraphType) return false;
        const tailSlice = $from.parent.content.cut($from.parentOffset);
        const tr = state.tr;
        tr.delete($from.pos, $from.end(summaryDepth));
        if (!isOpen) {
          tr.setNodeAttribute(enclosing.pos, "open", true);
        }
        const mappedTogglePos = tr.mapping.map(enclosing.pos);
        const updatedToggle = tr.doc.nodeAt(mappedTogglePos);
        if (!updatedToggle) return false;
        const summarySize = updatedToggle.firstChild?.nodeSize ?? 2;
        const contentInsertPos = mappedTogglePos + 1 + summarySize + 1;
        const newPara = paragraphType.create({ blockId: generateBlockId() }, tailSlice);
        tr.insert(contentInsertPos, newPara);
        tr.setSelection(TextSelection.create(tr.doc, contentInsertPos + 1));
        view.dispatch(tr.scrollIntoView());
        return true;
      },

      Backspace: () => {
        const { state, view } = this.editor;
        const { selection, schema } = state;
        if (!selection.empty) return false;
        const $from = selection.$from;
        if ($from.parent.type.name !== "toggleSummary") return false;
        if ($from.parentOffset !== 0 || $from.parent.content.size !== 0) return false;

        const enclosing = findEnclosingToggle($from);
        if (!enclosing) return false;
        const toggleNode = state.doc.nodeAt(enclosing.pos);
        if (!toggleNode) return false;
        const paragraphType = schema.nodes.paragraph;
        if (!paragraphType) return false;

        const preservedId = typeof toggleNode.attrs.blockId === "string" && toggleNode.attrs.blockId
          ? toggleNode.attrs.blockId
          : generateBlockId();
        const replacementNodes = [paragraphType.create({ blockId: preservedId })];

        // Preserve any non-empty blocks from toggleContent right after the unwrapped paragraph
        const toggleContent = toggleNode.childCount >= 2 ? toggleNode.child(1) : null;
        if (toggleContent) {
          toggleContent.forEach((child) => {
            const isEmptyPara = child.type.name === "paragraph" && child.content.size === 0;
            if (!isEmptyPara) {
              replacementNodes.push(child);
            }
          });
        }

        const tr = state.tr.replaceWith(
          enclosing.pos,
          enclosing.pos + toggleNode.nodeSize,
          replacementNodes,
        );
        tr.setSelection(TextSelection.create(tr.doc, enclosing.pos + 1));
        view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },

  addInputRules() {
    const createToggleRule = (find: RegExp, getHeadingLevel: (match: RegExpMatchArray) => ToggleHeadingLevel) =>
      new InputRule({
        find,
        handler: ({ state, range, match }) => {
          const { schema } = state;
          const $from = state.doc.resolve(range.from);
          // Only trigger at the start of a normal paragraph outside code
          if ($from.parent.type.name !== "paragraph" || $from.parent.type.spec.code) {
            return null;
          }
          if ($from.parentOffset !== 0) {
            return null;
          }

          const toggleType = schema.nodes.toggle;
          const summaryType = schema.nodes.toggleSummary;
          const contentType = schema.nodes.toggleContent;
          const paragraphType = schema.nodes.paragraph;
          if (!toggleType || !summaryType || !contentType || !paragraphType) {
            return null;
          }

          const paraPos = $from.before($from.depth);
          const paraEnd = $from.after($from.depth);
          const remainingOffset = range.to - ($from.start($from.depth));
          const remainingContent = $from.parent.content.cut(Math.min(remainingOffset, $from.parent.content.size));
          const preservedId = typeof $from.parent.attrs?.blockId === "string" && $from.parent.attrs.blockId
            ? $from.parent.attrs.blockId
            : generateBlockId();

          const summaryNode = summaryType.create(null, remainingContent);
          const contentNode = contentType.create(null, [paragraphType.create({ blockId: generateBlockId() })]);
          const toggleNode = toggleType.create(
            {
              blockId: preservedId,
              open: true,
              headingLevel: getHeadingLevel(match),
            },
            [summaryNode, contentNode],
          );

          const tr = state.tr.replaceWith(paraPos, paraEnd, toggleNode);
          tr.setSelection(TextSelection.create(tr.doc, paraPos + 2));
        },
      });

    // Check `>### ` BEFORE `> ` so heading toggles match deterministically
    return [
      createToggleRule(HEADING_TOGGLE_INPUT_REGEX, (match) => normalizeHeadingLevel(match[1].length)),
      createToggleRule(PLAIN_TOGGLE_INPUT_REGEX, () => 0),
    ];
  },
});
