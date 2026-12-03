import { Check, Copy, WrapText } from "lucide-react";
import { useMemo, useState } from "react";
import { all, createLowlight } from "lowlight";
import { cn } from "../../shared/ui";
import { useMermaidSvg } from "./lib/use-mermaid-svg";

const noteLowlight = createLowlight(all);

type HastNode = {
  type: string;
  value?: string;
  tagName?: string;
  properties?: { className?: string[] };
  children?: HastNode[];
};

function renderHastNodes(nodes: readonly HastNode[], keyPrefix = ""): React.ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    if (node.type === "text") {
      return node.value ?? "";
    }
    if (node.type === "element") {
      const Tag = (node.tagName === "span" ? "span" : "span") as "span";
      const cls = Array.isArray(node.properties?.className) ? node.properties.className.join(" ") : undefined;
      return (
        <Tag key={key} className={cls}>
          {node.children ? renderHastNodes(node.children, key) : null}
        </Tag>
      );
    }
    return node.children ? renderHastNodes(node.children, key) : null;
  });
}

export type NoteCodeBlockProps = {
  code: string;
  lang?: string;
  blockId?: string;
};

export function NoteCodeBlock({ code, lang, blockId }: NoteCodeBlockProps) {
  const normalizedLang = (lang ?? "").trim().toLowerCase();
  const isMermaid = normalizedLang === "mermaid";
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const [mermaidMode, setMermaidMode] = useState<"preview" | "split" | "code">("preview");

  const mermaidState = useMermaidSvg(
    isMermaid && mermaidMode !== "code" ? code : null,
  );

  const highlighted = useMemo(() => {
    if (!normalizedLang || isMermaid || !noteLowlight.registered(normalizedLang)) {
      return null;
    }
    try {
      const tree = noteLowlight.highlight(normalizedLang, code);
      return renderHastNodes(tree.children as HastNode[], "hl");
    } catch {
      return null;
    }
  }, [code, isMermaid, normalizedLang]);

  const handleCopy = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    }).catch(() => {});
  };

  const codePre = (
    <pre
      className={cn(
        "m-0 overflow-x-auto bg-canvas/70 px-3 py-2.5 font-mono text-xs leading-relaxed text-ink",
        wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre",
      )}
    >
      <code>{highlighted ?? code}</code>
    </pre>
  );

  const mermaidPreview = isMermaid && mermaidState.status !== "idle" ? (
    <div className="flex items-center justify-center overflow-x-auto bg-surface p-3">
      {mermaidState.status === "ready" ? (
        <div
          className="w-full"
          data-mermaid-preview=""
          dangerouslySetInnerHTML={{ __html: mermaidState.svg }}
        />
      ) : mermaidState.status === "error" ? (
        <div className="rounded-md border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-xs text-danger">
          {mermaidState.error}
        </div>
      ) : mermaidState.previousSvg ? (
        <div
          className="w-full opacity-70"
          data-mermaid-preview=""
          dangerouslySetInnerHTML={{ __html: mermaidState.previousSvg }}
        />
      ) : (
        <div className="py-4 text-xs text-muted" role="status">
          Rendering diagram…
        </div>
      )}
    </div>
  ) : null;

  return (
    <div
      className="my-2 overflow-hidden rounded-lg border border-line bg-canvas/50"
      data-note-block-id={blockId}
      data-note-code-lang={normalizedLang || "plaintext"}
    >
      <div className="flex items-center justify-between gap-2 border-b border-line/70 bg-surface/80 px-2.5 py-1 text-2xs text-muted">
        <span className="font-mono uppercase tracking-wide">
          {normalizedLang || "plaintext"}
        </span>
        <div className="flex items-center gap-1">
          {isMermaid && (
            <div className="mr-1 inline-flex items-center rounded-md border border-line bg-canvas p-0.5" role="group" aria-label="Mermaid view mode">
              {(["preview", "split", "code"] as const).map((modeOption) => (
                <button
                  key={modeOption}
                  type="button"
                  aria-pressed={mermaidMode === modeOption}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    setMermaidMode(modeOption);
                  }}
                  className={cn(
                    "pointer-events-auto rounded px-1.5 py-0.5 text-2xs font-medium capitalize transition-colors",
                    mermaidMode === modeOption ? "bg-tint text-ink" : "text-muted hover:text-ink",
                  )}
                >
                  {modeOption}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            aria-label="Toggle line wrap"
            aria-pressed={wrap}
            title="Wrap lines"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              setWrap((prev) => !prev);
            }}
            className={cn(
              "pointer-events-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors",
              wrap ? "bg-tint text-ink" : "text-muted hover:bg-tint hover:text-ink",
            )}
          >
            <WrapText size={11} aria-hidden="true" />
            <span>Wrap</span>
          </button>
          <button
            type="button"
            aria-label="Copy code"
            title="Copy code"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              handleCopy();
            }}
            className="pointer-events-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted transition-colors hover:bg-tint hover:text-ink"
          >
            {copied ? <Check size={11} className="text-success" aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>

      {isMermaid ? (
        mermaidMode === "preview" ? (
          mermaidPreview
        ) : mermaidMode === "split" ? (
          <div className="grid grid-cols-1 divide-y divide-line md:grid-cols-2 md:divide-x md:divide-y-0">
            {codePre}
            {mermaidPreview}
          </div>
        ) : (
          codePre
        )
      ) : (
        codePre
      )}
    </div>
  );
}
