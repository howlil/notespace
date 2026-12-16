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

const MATH_QUICK_SNIPPETS: ReadonlyArray<{ label: string; snippet: string; cursorBack?: number }> = [
  { label: "a/b", snippet: "\\frac{}{}", cursorBack: 3 },
  { label: "√x", snippet: "\\sqrt{}", cursorBack: 1 },
  { label: "xⁿ", snippet: "^{}", cursorBack: 1 },
  { label: "xₙ", snippet: "_{}", cursorBack: 1 },
  { label: "∑", snippet: "\\sum_{i=1}^{n} " },
  { label: "∫", snippet: "\\int_{a}^{b} " },
  { label: "α", snippet: "\\alpha" },
];

function insertSnippetIntoField(
  el: HTMLInputElement | HTMLTextAreaElement | null,
  current: string,
  snippet: string,
  cursorBack = 0,
  onChange: (next: string) => void,
) {
  if (!el) {
    onChange(`${current}${snippet}`);
    return;
  }
  const start = el.selectionStart ?? current.length;
  const end = el.selectionEnd ?? current.length;
  const next = `${current.slice(0, start)}${snippet}${current.slice(end)}`;
  const caret = start + snippet.length - cursorBack;
  onChange(next);
  window.requestAnimationFrame(() => {
    el.focus();
    el.setSelectionRange(caret, caret);
  });
}

function InlineMathNodeView({ node, updateAttributes, selected }: NodeViewProps) {
  const latex = typeof node.attrs.latex === "string" ? node.attrs.latex : "";
  const isEmpty = latex.trim().length === 0;
  const rendered = useMemo(() => (isEmpty ? null : renderNoteLatex(latex, false)), [isEmpty, latex]);
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [anchorRect, setAnchorRect] = useState<FloatingAnchorRect | null>(null);
  const autoOpenedRef = useRef(false);

  const openEditor = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setAnchorRect({ top: rect.top, left: rect.left, bottom: rect.bottom });
    setEditing(true);
  };

  // Auto-open popover right after inserting a fresh empty inline math node via `/inline_math`.
  useEffect(() => {
    if (!isEmpty || autoOpenedRef.current) return;
    autoOpenedRef.current = true;
    const frame = window.requestAnimationFrame(() => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      setAnchorRect({ top: rect.top, left: rect.left, bottom: rect.bottom });
      setEditing(true);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isEmpty]);

  useEffect(() => {
    if (!editing) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      if (latex.trim()) inputRef.current?.select();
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
  }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <NodeViewWrapper as="span" className="inline-block align-baseline">
      <span
        ref={triggerRef}
        role="button"
        tabIndex={0}
        contentEditable={false}
        data-inline-math=""
        data-latex={latex}
        data-math-error={rendered && !rendered.ok ? "true" : undefined}
        title={isEmpty ? "Add LaTeX formula" : rendered?.ok ? `Edit formula: ${latex}` : rendered?.error}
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
          "notespace-note-math inline-flex cursor-pointer items-center rounded-md px-1.5 py-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
          editing || selected ? "bg-tint ring-1 ring-accent/60" : "",
          isEmpty
            ? "gap-1 border border-dashed border-line bg-canvas text-xs font-medium text-muted hover:border-accent/50 hover:text-ink"
            : rendered?.ok
              ? "hover:bg-tint"
              : "border border-danger/40 bg-danger/10 font-mono text-xs text-danger",
        )}
      >
        {isEmpty ? (
          <>
            <Sigma className="size-3 shrink-0 text-accent" aria-hidden="true" />
            <span>Formula</span>
          </>
        ) : rendered?.ok ? (
          <span dangerouslySetInnerHTML={{ __html: rendered.html }} />
        ) : (
          <span className="inline-flex items-center gap-1">
            <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
            <span>{latex}</span>
          </span>
        )}
      </span>

      {editing && anchorRect && (
        <FloatingRectPortal
          rect={anchorRect}
          width={344}
          height={164}
          placement="below"
          gap={6}
          role="dialog"
          ariaLabel="Edit inline LaTeX formula"
          onMouseDown={(event) => event.stopPropagation()}
          dataAttr={{ "data-inline-math-popover": "true" }}
          className="p-2.5"
        >
          <div className="space-y-2">
            <div className="flex min-h-10 items-center justify-center overflow-x-auto rounded-md border border-line/70 bg-canvas px-3 py-2 text-center no-scrollbar">
              {isEmpty ? (
                <span className="text-xs text-muted">Live equation preview</span>
              ) : rendered?.ok ? (
                <span
                  className="notespace-note-math text-sm text-ink"
                  dangerouslySetInnerHTML={{ __html: rendered.html }}
                />
              ) : (
                <span className="inline-flex items-center gap-1 text-2xs text-danger" role="alert">
                  <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
                  <span className="line-clamp-2">{rendered?.error}</span>
                </span>
              )}
            </div>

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
                variant="primary"
                size="sm"
                aria-label="Done editing formula"
                onClick={() => setEditing(false)}
              >
                <Check className="size-3" aria-hidden="true" />
                <span>Done</span>
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-1" aria-label="Quick LaTeX symbols">
              {MATH_QUICK_SNIPPETS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() =>
                    insertSnippetIntoField(
                      inputRef.current,
                      latex,
                      item.snippet,
                      item.cursorBack,
                      (next) => updateAttributes({ latex: next }),
                    )}
                  title={item.snippet.trim()}
                  className="rounded-md border border-line/80 bg-canvas px-1.5 py-0.5 text-2xs font-medium text-muted transition-colors hover:border-accent/50 hover:bg-tint hover:text-ink"
                >
                  {item.label}
                </button>
              ))}
            </div>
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
  const isEmpty = latex.trim().length === 0;
  const blockId = typeof node.attrs.blockId === "string" ? node.attrs.blockId : undefined;
  const rendered = useMemo(() => (isEmpty ? null : renderNoteLatex(latex, true)), [isEmpty, latex]);
  const [editing, setEditing] = useState(() => isEmpty);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!editing) return;
    const timer = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 0);
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (wrapperRef.current && target && wrapperRef.current.contains(target)) return;
      setEditing(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [editing]);

  return (
    <NodeViewWrapper
      as="div"
      data-type="mathBlock"
      data-block-id={blockId}
      data-latex={latex}
      contentEditable={false}
      className={cn(
        "group notespace-math-block relative my-2.5 overflow-hidden rounded-lg border transition-colors",
        editing
          ? "border-accent/70 bg-surface"
          : selected
            ? "border-accent/60 bg-canvas"
            : "border-transparent bg-canvas/55 hover:border-line hover:bg-canvas",
      )}
    >
      <div ref={wrapperRef}>
        {!editing && (
          <button
            type="button"
            aria-label="Edit LaTeX equation"
            title="Edit equation"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              setEditing(true);
            }}
            className="absolute top-2 right-2 z-[var(--z-base)] inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-2xs font-medium text-muted opacity-0 transition-opacity hover:border-accent/50 hover:text-ink group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Pencil className="size-2.5" aria-hidden="true" />
            <span>Edit</span>
          </button>
        )}

        <div
          role="button"
          tabIndex={0}
          aria-label={isEmpty ? "Add LaTeX equation" : "Edit LaTeX equation"}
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
          className={cn(
            "flex min-h-14 cursor-pointer items-center justify-center overflow-x-auto px-5 py-4 text-center no-scrollbar",
            editing && "bg-surface",
          )}
        >
          {isEmpty ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
              <Sigma className="size-3.5 text-accent" aria-hidden="true" />
              <span>Add a LaTeX equation…</span>
            </span>
          ) : rendered?.ok ? (
            <div
              className="notespace-note-math text-ink"
              dangerouslySetInnerHTML={{ __html: rendered.html }}
            />
          ) : (
            <div
              className="inline-flex flex-col items-center gap-1 rounded-md border border-danger/35 bg-danger/10 px-3 py-2 text-left text-xs text-danger"
              data-math-error="true"
              role="alert"
            >
              <div className="flex items-center gap-1.5 font-medium">
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{rendered?.error}</span>
              </div>
              <code className="font-mono text-2xs text-ink/80">{latex}</code>
            </div>
          )}
        </div>

        {editing && (
          <div className="space-y-2 border-t border-line bg-canvas px-3 py-2.5">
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
              className="w-full resize-y rounded-md border border-line bg-surface px-2.5 py-2 font-mono text-xs leading-relaxed text-ink placeholder:text-muted focus:border-accent focus-visible:outline-2 focus-visible:outline-accent"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1" aria-label="Quick LaTeX symbols">
                {MATH_QUICK_SNIPPETS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() =>
                      insertSnippetIntoField(
                        textareaRef.current,
                        latex,
                        item.snippet,
                        item.cursorBack,
                        (next) => updateAttributes({ latex: next }),
                      )}
                    title={item.snippet.trim()}
                    className="rounded-md border border-line/80 bg-surface px-1.5 py-0.5 text-2xs font-medium text-muted transition-colors hover:border-accent/50 hover:bg-tint hover:text-ink"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-2xs text-muted">Ctrl/⌘⏎</span>
                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation();
                    setEditing(false);
                  }}
                >
                  <Check className="size-3" aria-hidden="true" />
                  <span>Done</span>
                </Button>
              </div>
            </div>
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
