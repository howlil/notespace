import { Check, Copy, MoreHorizontal, WrapText } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { all, createLowlight } from "lowlight";
import { AnchoredPopover, cn } from "../../../shared/ui";
import {
  normalizeCodeLanguage,
  resolveCodeHighlightName,
  resolveCodeLanguageLabel,
} from "../model/doc/code-languages";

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
      const cls = Array.isArray(node.properties?.className) ? node.properties.className.join(" ") : undefined;
      return (
        <span key={key} className={cls}>
          {node.children ? renderHastNodes(node.children, key) : null}
        </span>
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
  const normalizedLang = normalizeCodeLanguage(lang);
  const highlightName = resolveCodeHighlightName(lang);
  const languageLabel = resolveCodeLanguageLabel(lang);
  const hasExplicitLanguage = Boolean(normalizedLang);

  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsTriggerRef = useRef<HTMLButtonElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
  }, []);

  const highlighted = useMemo(() => {
    const grammar = highlightName && noteLowlight.registered(highlightName)
      ? highlightName
      : normalizedLang && noteLowlight.registered(normalizedLang)
        ? normalizedLang
        : "";
    if (!grammar) {
      return null;
    }
    try {
      const tree = noteLowlight.highlight(grammar, code);
      return renderHastNodes(tree.children as HastNode[], "hl");
    } catch {
      return null;
    }
  }, [code, highlightName, normalizedLang]);

  const handleCopy = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1400);
    }).catch(() => {});
  };

  const controlsPinned = settingsOpen || copied;

  return (
    <div
      className="notespace-code-block group/code relative my-2 overflow-hidden rounded-lg border border-line bg-canvas"
      data-note-block-id={blockId}
      data-note-code-lang={normalizedLang || "plaintext"}
      data-wrap={wrap ? "true" : "false"}
    >
      {hasExplicitLanguage && (
        <span
          className={cn(
            "pointer-events-none absolute top-2 right-2.5 z-10 text-2xs font-medium text-muted/60 transition-opacity duration-100 select-none",
            controlsPinned ? "opacity-0" : "group-hover/code:opacity-0 group-focus-within/code:opacity-0",
          )}
        >
          {languageLabel}
        </span>
      )}

      <div
        className={cn(
          "pointer-events-auto absolute top-1.5 right-1.5 z-20 flex items-center gap-0.5 rounded-md border border-line/85 bg-surface p-0.5 transition-opacity duration-100 select-none",
          controlsPinned
            ? "opacity-100"
            : "opacity-0 group-hover/code:opacity-100 group-focus-within/code:opacity-100 [@media(hover:none)]:opacity-100",
        )}
      >
        <button
          type="button"
          aria-label="Copy code"
          title={copied ? "Copied" : "Copy code"}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            handleCopy();
          }}
          className={cn(
            "inline-flex size-6 items-center justify-center rounded-sm transition-colors",
            copied ? "bg-tint text-success" : "text-muted hover:bg-tint hover:text-ink",
          )}
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
        </button>

        <button
          ref={settingsTriggerRef}
          type="button"
          aria-label="Code block settings"
          aria-haspopup="menu"
          aria-expanded={settingsOpen}
          title={`Code settings (${languageLabel})`}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            setSettingsOpen((prev) => !prev);
          }}
          className={cn(
            "inline-flex size-6 items-center justify-center rounded-sm transition-colors",
            settingsOpen ? "bg-tint text-accent" : "text-muted hover:bg-tint hover:text-ink",
          )}
        >
          <MoreHorizontal size={13} aria-hidden="true" />
        </button>
      </div>

      <AnchoredPopover
        open={settingsOpen}
        anchorRef={settingsTriggerRef}
        onClose={() => setSettingsOpen(false)}
        width={184}
        height={84}
        horizontalAlignment="end"
        role="menu"
        aria-label="Code block settings"
        className="w-[184px] p-1"
      >
        <div className="px-2 py-1 text-2xs font-medium text-muted">
          {languageLabel}
        </div>
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={wrap}
          aria-label="Toggle line wrap"
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            setWrap((prev) => !prev);
          }}
          className={cn(
            "flex h-7 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-xs transition-colors",
            wrap ? "bg-tint font-medium text-accent" : "text-ink hover:bg-tint/70",
          )}
        >
          <span className="inline-flex items-center gap-1.5">
            <WrapText size={12} className="shrink-0 opacity-80" aria-hidden="true" />
            <span>Wrap lines</span>
          </span>
          <span className="text-2xs text-muted">{wrap ? "On" : "Off"}</span>
        </button>
      </AnchoredPopover>

      <pre
        data-wrap={wrap ? "true" : "false"}
        className={cn(
          "notespace-code-block-pre m-0 border-0 bg-transparent px-3.5 py-2.5 font-mono text-sm leading-[1.6] text-ink",
          wrap ? "whitespace-pre-wrap break-words" : "overflow-x-auto whitespace-pre",
        )}
      >
        <code>{highlighted ?? code}</code>
      </pre>
    </div>
  );
}
