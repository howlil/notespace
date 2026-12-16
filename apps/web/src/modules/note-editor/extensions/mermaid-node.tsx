import { InputRule, Node, mergeAttributes } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { AlertCircle, Check, Copy, GitBranch } from "lucide-react";
import { useState } from "react";
import { generateBlockId, type NoteMermaidViewMode } from "../../../entities/note";
import { Button, cn } from "../../../shared/ui";
import { useMermaidSvg } from "../lib/use-mermaid-svg";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    mermaidBlock: {
      insertMermaidBlock: (source?: string, viewMode?: NoteMermaidViewMode) => ReturnType;
    };
  }
}

const VALID_VIEW_MODES: ReadonlySet<string> = new Set(["preview", "split", "code"]);

function normalizeViewMode(raw: unknown): NoteMermaidViewMode {
  if (typeof raw === "string" && VALID_VIEW_MODES.has(raw)) {
    return raw as NoteMermaidViewMode;
  }
  return "preview";
}

const VIEW_MODE_OPTIONS: ReadonlyArray<{ value: NoteMermaidViewMode; label: string }> = [
  { value: "preview", label: "Preview" },
  { value: "split", label: "Split" },
  { value: "code", label: "Code" },
];

function MermaidBlockNodeView({ node, updateAttributes, selected }: NodeViewProps) {
  const source = typeof node.attrs.source === "string" ? node.attrs.source : "";
  const blockId = typeof node.attrs.blockId === "string" ? node.attrs.blockId : undefined;
  const viewMode = normalizeViewMode(node.attrs.viewMode);
  const [copied, setCopied] = useState(false);

  const effectiveMode: NoteMermaidViewMode = !source.trim() && viewMode === "preview" ? "split" : viewMode;
  const showCode = effectiveMode === "code" || effectiveMode === "split";
  const showPreview = effectiveMode === "preview" || effectiveMode === "split";

  const svgState = useMermaidSvg(showPreview ? source : null, { debounceMs: 180 });

  const handleCopy = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(source).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => undefined);
  };

  return (
    <NodeViewWrapper
      as="div"
      data-type="mermaidBlock"
      data-block-id={blockId}
      data-view-mode={viewMode}
      contentEditable={false}
      className={cn(
        "notespace-mermaid-block my-2 overflow-hidden rounded-lg border bg-surface transition-colors",
        selected ? "border-accent" : "border-line",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 bg-canvas px-2.5 py-1.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
          <GitBranch className="size-3.5 text-accent" aria-hidden="true" />
          <span>Mermaid</span>
        </span>

        <div className="flex items-center gap-1.5">
          <div
            role="group"
            aria-label="Mermaid view mode"
            className="inline-flex rounded-md border border-line bg-surface p-0.5"
          >
            {VIEW_MODE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={effectiveMode === option.value}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.stopPropagation();
                  updateAttributes({ viewMode: option.value });
                }}
                className={cn(
                  "rounded-sm px-2 py-0.5 text-xs font-medium transition-colors",
                  effectiveMode === option.value
                    ? "bg-tint text-accent"
                    : "text-muted hover:text-ink",
                )}
              >
                {option.label}
              </button>
            ))}
          </div>

          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Copy Mermaid source"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              handleCopy();
            }}
          >
            {copied ? <Check className="size-3 text-accent" aria-hidden="true" /> : <Copy className="size-3" aria-hidden="true" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </Button>
        </div>
      </div>

      <div
        className={cn(
          effectiveMode === "split" ? "grid grid-cols-1 divide-y divide-line md:grid-cols-2 md:divide-x md:divide-y-0" : "block",
        )}
      >
        {showCode && (
          <div className="bg-canvas p-2.5">
            <textarea
              value={source}
              rows={Math.max(4, Math.min(16, source.split("\n").length + 1))}
              spellCheck={false}
              placeholder={"graph TD\n  A[Start] --> B[End]"}
              aria-label="Mermaid diagram source"
              onChange={(event) => updateAttributes({ source: event.target.value })}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Tab") {
                  event.preventDefault();
                  const target = event.currentTarget;
                  const start = target.selectionStart;
                  const end = target.selectionEnd;
                  const next = `${source.slice(0, start)}  ${source.slice(end)}`;
                  updateAttributes({ source: next });
                  window.requestAnimationFrame(() => {
                    target.selectionStart = start + 2;
                    target.selectionEnd = start + 2;
                  });
                }
              }}
              className="w-full resize-y rounded-md border border-line bg-surface p-2 font-mono text-xs leading-relaxed text-ink outline-none focus:border-accent"
            />
          </div>
        )}

        {showPreview && (
          <div className="flex min-h-[120px] flex-col items-center justify-center overflow-x-auto bg-surface p-3">
            {svgState.status === "ready" && (
              <div
                className="notespace-mermaid-svg max-w-full [&_svg]:max-w-full [&_svg]:h-auto"
                dangerouslySetInnerHTML={{ __html: svgState.svg }}
              />
            )}
            {svgState.status === "loading" && (
              svgState.previousSvg ? (
                <div
                  className="notespace-mermaid-svg max-w-full opacity-70 [&_svg]:max-w-full [&_svg]:h-auto"
                  dangerouslySetInnerHTML={{ __html: svgState.previousSvg }}
                />
              ) : (
                <span className="text-xs text-muted">Rendering diagram…</span>
              )
            )}
            {svgState.status === "error" && (
              <div
                className="flex w-full max-w-md items-start gap-2 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
                data-mermaid-error="true"
                role="alert"
              >
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="font-medium">Mermaid syntax error</div>
                  <div className="break-words text-2xs">{svgState.error}</div>
                  {effectiveMode === "preview" && (
                    <button
                      type="button"
                      onClick={() => updateAttributes({ viewMode: "split" })}
                      className="text-2xs font-medium underline"
                    >
                      Open code editor to fix
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

const MERMAID_FENCE_INPUT_REGEX = /^```mermaid\s$/;

export const MermaidBlockNode = Node.create({
  name: "mermaidBlock",

  group: "block",

  atom: true,

  addAttributes() {
    return {
      source: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-source") ?? element.textContent ?? "",
        renderHTML: (attributes) => ({
          "data-source": typeof attributes.source === "string" ? attributes.source : "",
        }),
      },
      viewMode: {
        default: "preview" satisfies NoteMermaidViewMode,
        parseHTML: (element) => normalizeViewMode(element.getAttribute("data-view-mode")),
        renderHTML: (attributes) => ({
          "data-view-mode": normalizeViewMode(attributes.viewMode),
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="mermaidBlock"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-type": "mermaidBlock" }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(MermaidBlockNodeView);
  },

  addCommands() {
    return {
      insertMermaidBlock:
        (source = "graph TD\n  A[Start] --> B[End]", viewMode = "split") =>
        ({ commands }) => {
          return commands.insertContent({
            type: this.name,
            attrs: {
              blockId: generateBlockId(),
              source,
              viewMode: normalizeViewMode(viewMode),
            },
          });
        },
    };
  },

  addInputRules() {
    return [
      new InputRule({
        find: MERMAID_FENCE_INPUT_REGEX,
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

          const mermaidNode = this.type.create({
            blockId: preservedId,
            source: "",
            viewMode: "split",
          });
          const tr = state.tr.replaceWith(paraPos, paraEnd, mermaidNode);
          tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(paraPos + mermaidNode.nodeSize, tr.doc.content.size))));
        },
      }),
    ];
  },
});
