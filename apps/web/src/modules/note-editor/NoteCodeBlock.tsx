import { Check, Copy, WrapText } from "lucide-react";
import { useMemo, useState } from "react";
import { all, createLowlight } from "lowlight";
import { cn } from "../../shared/ui";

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
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);

  const highlighted = useMemo(() => {
    if (!normalizedLang || !noteLowlight.registered(normalizedLang)) {
      return null;
    }
    try {
      const tree = noteLowlight.highlight(normalizedLang, code);
      return renderHastNodes(tree.children as HastNode[], "hl");
    } catch {
      return null;
    }
  }, [code, normalizedLang]);

  const handleCopy = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    }).catch(() => {});
  };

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
              "pointer-events-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors",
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
            className="pointer-events-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-muted transition-colors hover:bg-tint hover:text-ink"
          >
            {copied ? <Check size={11} className="text-success" aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>

      <pre
        className={cn(
          "m-0 overflow-x-auto bg-canvas/70 px-3 py-2.5 font-mono text-xs leading-relaxed text-ink",
          wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre",
        )}
      >
        <code>{highlighted ?? code}</code>
      </pre>
    </div>
  );
}
