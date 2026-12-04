import { InputRule, Node, mergeAttributes } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { AlertCircle, Check, Pencil, Sigma } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { generateBlockId } from "../../../entities/note";
import { Button, FloatingRectPortal, Input, cn, type FloatingAnchorRect } from "../../../shared/ui";
import { renderNoteLatex } from "../lib/note-math";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    inlineMath: {
      insertInlineMath: (latex?: string) => ReturnType;
    };
    mathBlock: {
      insertMathBlock: (latex?: string) => ReturnType;
    };
  }
}

function InlineMathNodeView({ node, updateAttributes, selected }: NodeViewProps) {
  const latex = typeof node.attrs.latex === "string" ? node.attrs.latex : "";
  const rendered = useMemo(() => renderNoteLatex(latex, false), [latex]);
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [anchorRect, setAnchorRect] = useState<FloatingAnchorRect | null>(null);

  const openEditor = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setAnchorRect({ top: rect.top, left: rect.left, bottom: rect.bottom });
    setEditing(true);
  };

  useEffect(() => {
    if (!editing) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-inline-math-popover]")) return;
      if (triggerRef.current && triggerRef.current.contains(target)) return;
      setEditing(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [editing]);

  return (
    <NodeViewWrapper as="span" className="inline-block align-baseline">
      <span
        ref={triggerRef}
        role="button"
        tabIndex={0}
        contentEditable={false}
        data-inline-math=""
        data-latex={latex}
        data-math-error={rendered.ok ? undefined : "true"}
        title={rendered.ok ? `Edit formula: ${latex}` : rendered.error}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          openEditor();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            openEditor();
          }
        }}
        className={cn(
          "notespace-note-math inline-flex cursor-pointer items-center rounded-sm px-1 transition-colors",
          selected && "ring-1 ring-accent bg-tint",
          rendered.ok
            ? "hover:bg-tint"
            : "border border-danger/40 bg-danger/10 font-mono text-xs text-danger",
        )}
      >
        {rendered.ok ? (
          <span dangerouslySetInnerHTML={{ __html: rendered.html }} />
        ) : (
          <span className="inline-flex items-center gap-1">
            <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
            <span>{latex || "LaTeX"}</span>
          </span>
        )}
      </span>

      {editing && anchorRect && (
        <FloatingRectPortal
          rect={anchorRect}
          width={300}
          height={108}
          placement="below"
          gap={6}
          role="dialog"
          ariaLabel="Edit inline LaTeX formula"
          onMouseDown={(event) => event.stopPropagation()}
          dataAttr={{ "data-inline-math-popover": "true" }}
          className="p-2"
        >
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Input
                ref={inputRef}
                inputSize="sm"
                value={latex}
                placeholder="E = mc^2"
                aria-label="Inline LaTeX source"
                onChange={(event) => updateAttributes({ latex: event.target.value })}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === "Enter" || event.key === "Escape") {
                    event.preventDefault();
                    setEditing(false);
                  }
                }}
                className="flex-1 font-mono text-xs"
              />
              <Button
                type="button"
                variant="secondary"
                size="xs"
                aria-label="Done editing formula"
                onClick={() => setEditing(false)}
              >
                <Check className="size-3" aria-hidden="true" />
                <span>Done</span>
              </Button>
            </div>
            {!rendered.ok && (
              <div className="flex items-start gap-1 text-2xs text-danger" role="alert">
                <AlertCircle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                <span className="line-clamp-2">{rendered.error}</span>
              </div>
            )}
          </div>
        </FloatingRectPortal>
      )}
    </NodeViewWrapper>
  );
}

const INLINE_MATH_INPUT_REGEX = /(?:^|[^$\\])\$([^$\n]+)\$$/;

export const InlineMathNode = Node.create({
  name: "inlineMath",

  group: "inline",

  inline: true,

  atom: true,

  addAttributes() {
    return {
      latex: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-latex") ?? element.textContent ?? "",
        renderHTML: (attributes) => ({
          "data-latex": typeof attributes.latex === "string" ? attributes.latex : "",
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-inline-math]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-inline-math": "" }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(InlineMathNodeView);
  },

  addCommands() {
    return {
      insertInlineMath:
        (latex = "") =>
        ({ commands }) => {
          return commands.insertContent({
            type: this.name,
            attrs: { latex },
          });
        },
    };
  },

  addInputRules() {
    return [
      new InputRule({
        find: INLINE_MATH_INPUT_REGEX,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from);
          if ($from.parent.type.spec.code) return null;
          if ($from.marks().some((mark) => mark.type.name === "code")) return null;

          const latex = match[1]?.trim();
          if (!latex) return null;

          // Preserve any leading character before the opening `$`
          const fullMatch = match[0];
          const dollarOffset = fullMatch.indexOf("$");
          const replaceFrom = range.from + Math.max(0, dollarOffset);

          const node = this.type.create({ latex });
          state.tr.replaceRangeWith(replaceFrom, range.to, node);
        },
      }),
    ];
  },
});

function MathBlockNodeView({ node, updateAttributes, selected }: NodeViewProps) {
  const latex = typeof node.attrs.latex === "string" ? node.attrs.latex : "";
  const blockId = typeof node.attrs.blockId === "string" ? node.attrs.blockId : undefined;
  const rendered = useMemo(() => renderNoteLatex(latex, true), [latex]);
  const [editing, setEditing] = useState(() => latex.trim().length === 0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!editing) return;
    const timer = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [editing]);

  return (
    <NodeViewWrapper
      as="div"
      data-type="mathBlock"
      data-block-id={blockId}
      data-latex={latex}
      contentEditable={false}
      className={cn(
        "notespace-math-block my-2 rounded-lg border bg-surface transition-colors",
        selected ? "border-accent" : "border-line",
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-line/70 px-2.5 py-1 text-xs text-muted">
        <span className="inline-flex items-center gap-1 font-medium">
          <Sigma className="size-3.5 text-accent" aria-hidden="true" />
          <span>Math</span>
        </span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation();
            setEditing((prev) => !prev);
          }}
        >
          {editing ? (
            <>
              <Check className="size-3" aria-hidden="true" />
              <span>Done</span>
            </>
          ) : (
            <>
              <Pencil className="size-3" aria-hidden="true" />
              <span>Edit</span>
            </>
          )}
        </Button>
      </div>

      {editing && (
        <div className="border-b border-line/70 bg-canvas p-2">
          <textarea
            ref={textareaRef}
            value={latex}
            rows={Math.max(2, Math.min(8, latex.split("\n").length + 1))}
            placeholder="\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}"
            aria-label="LaTeX block source"
            onChange={(event) => updateAttributes({ latex: event.target.value })}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape" || ((event.metaKey || event.ctrlKey) && event.key === "Enter")) {
                event.preventDefault();
                setEditing(false);
              }
            }}
            className="w-full resize-y rounded-md border border-line bg-surface p-2 font-mono text-xs text-ink outline-none focus:border-accent"
          />
        </div>
      )}

      <div
        role="button"
        tabIndex={0}
        onClick={(event) => {
          event.stopPropagation();
          if (!editing) setEditing(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setEditing((prev) => !prev);
          }
        }}
        className="cursor-pointer overflow-x-auto px-3 py-3 text-center"
      >
        {rendered.ok ? (
          <div
            className="notespace-note-math"
            dangerouslySetInnerHTML={{ __html: rendered.html }}
          />
        ) : (
          <div
            className="inline-flex flex-col items-center gap-1 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-left text-xs text-danger"
            data-math-error="true"
            role="alert"
          >
            <div className="flex items-center gap-1.5 font-medium">
              <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{rendered.error}</span>
            </div>
            {latex.trim() && (
              <code className="font-mono text-2xs text-ink/80">{latex}</code>
            )}
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

const MATH_BLOCK_INPUT_REGEX = /^\$\$\s$/;

export const MathBlockNode = Node.create({
  name: "mathBlock",

  group: "block",

  atom: true,

  addAttributes() {
    return {
      latex: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-latex") ?? element.textContent ?? "",
        renderHTML: (attributes) => ({
          "data-latex": typeof attributes.latex === "string" ? attributes.latex : "",
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="mathBlock"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-type": "mathBlock" }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(MathBlockNodeView);
  },

  addCommands() {
    return {
      insertMathBlock:
        (latex = "") =>
        ({ commands }) => {
          return commands.insertContent({
            type: this.name,
            attrs: { blockId: generateBlockId(), latex },
          });
        },
    };
  },

  addInputRules() {
    return [
      new InputRule({
        find: MATH_BLOCK_INPUT_REGEX,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          if ($from.parent.type.name !== "paragraph" || $from.parent.type.spec.code) {
            return null;
          }
          if ($from.parentOffset !== 0) return null;

          const paraPos = $from.before($from.depth);
          const paraEnd = $from.after($from.depth);
          const preservedId = typeof $from.parent.attrs?.blockId === "string" && $from.parent.attrs.blockId
            ? $from.parent.attrs.blockId
            : generateBlockId();

          const mathNode = this.type.create({ blockId: preservedId, latex: "" });
          const tr = state.tr.replaceWith(paraPos, paraEnd, mathNode);
          tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(paraPos + mathNode.nodeSize, tr.doc.content.size))));
        },
      }),
    ];
  },
});
