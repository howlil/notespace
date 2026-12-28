import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { TextSelection } from "@tiptap/pm/state";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { common, createLowlight } from "lowlight";
import { Check, Copy, MoreHorizontal, Search, WrapText } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { generateBlockId } from "../../../entities/note";
import { AnchoredPopover, cn } from "../../../shared/ui";
import {
  NOTE_CODE_LANGUAGES,
  filterCodeLanguages,
  normalizeCodeLanguage,
  resolveCodeLanguageLabel,
} from "../model/doc/code-languages";

const lowlightInstance = createLowlight(common);

export const CODE_BLOCK_LANGUAGES = NOTE_CODE_LANGUAGES;

function CodeBlockNodeView({ node, updateAttributes, selected }: NodeViewProps) {
  const rawLanguage = typeof node.attrs.language === "string" ? node.attrs.language : "";
  const normalizedLanguage = normalizeCodeLanguage(rawLanguage);
  const languageLabel = resolveCodeLanguageLabel(rawLanguage);
  const hasExplicitLanguage = Boolean(normalizedLanguage);
  const wrap = Boolean(node.attrs.wrap);
  const blockId = typeof node.attrs.blockId === "string" ? node.attrs.blockId : undefined;

  const [copied, setCopied] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [langQuery, setLangQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const settingsTriggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const filteredLanguages = useMemo(() => filterCodeLanguages(langQuery), [langQuery]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
  }, []);

  useEffect(() => {
    if (!settingsOpen) {
      setLangQuery("");
      setActiveIndex(0);
      return;
    }
    const idx = NOTE_CODE_LANGUAGES.findIndex((opt) => opt.value === normalizedLanguage);
    setActiveIndex(idx >= 0 ? idx : 0);
    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [settingsOpen, normalizedLanguage]);

  useEffect(() => {
    setActiveIndex((prev) => (filteredLanguages.length === 0 ? 0 : Math.min(prev, filteredLanguages.length - 1)));
  }, [filteredLanguages.length]);

  const selectLanguage = (value: string) => {
    updateAttributes({ language: value });
    setSettingsOpen(false);
  };

  const handleCopy = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(node.textContent).then(() => {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1400);
    }).catch(() => undefined);
  };

  const controlsPinned = settingsOpen || copied;

  return (
    <NodeViewWrapper
      as="div"
      data-type="codeBlock"
      data-block-id={blockId}
      data-language={normalizedLanguage || undefined}
      data-wrap={wrap ? "true" : "false"}
      className={cn(
        "notespace-code-block group/code relative my-2 overflow-hidden rounded-lg border bg-canvas transition-colors",
        selected ? "border-accent" : "border-line",
      )}
    >
      {/* Quiet passive language caption at rest (hidden when hovering or when Plain text) */}
      {hasExplicitLanguage && (
        <span
          contentEditable={false}
          className={cn(
            "pointer-events-none absolute top-2 right-2.5 z-10 text-2xs font-medium text-muted/60 transition-opacity duration-100 select-none",
            controlsPinned ? "opacity-0" : "group-hover/code:opacity-0 group-focus-within/code:opacity-0",
          )}
        >
          {languageLabel}
        </span>
      )}

      {/* Slim floating corner actions: revealed on hover/focus/menu open */}
      <div
        contentEditable={false}
        className={cn(
          "absolute top-1.5 right-1.5 z-20 flex items-center gap-0.5 rounded-md border border-line/85 bg-surface p-0.5 transition-opacity duration-100 select-none",
          controlsPinned
            ? "opacity-100"
            : "opacity-0 group-hover/code:opacity-100 group-focus-within/code:opacity-100 [@media(hover:none)]:opacity-100",
        )}
      >
        <button
          type="button"
          aria-label="Copy code"
          title={copied ? "Copied" : "Copy code"}
          onMouseDown={(event) => event.preventDefault()}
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
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          title={`Code settings (${languageLabel})`}
          onMouseDown={(event) => event.preventDefault()}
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

      {/* Popover hosting all code block settings (Wrap + Searchable Language) */}
      <AnchoredPopover
        open={settingsOpen}
        anchorRef={settingsTriggerRef}
        onClose={() => setSettingsOpen(false)}
        width={220}
        height={304}
        horizontalAlignment="end"
        role="dialog"
        aria-label="Code block settings"
        className="flex max-h-[304px] w-[220px] flex-col overflow-hidden p-1.5"
      >
        <div className="mb-1.5 shrink-0 space-y-1 border-b border-line/70 pb-1.5">
          <button
            type="button"
            aria-pressed={wrap}
            aria-label={wrap ? "Disable line wrap" : "Enable line wrap"}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              updateAttributes({ wrap: !wrap });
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
        </div>

        <div className="relative mb-1.5 shrink-0">
          <Search
            size={12}
            className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            type="text"
            value={langQuery}
            onChange={(event) => {
              setLangQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((prev) =>
                  filteredLanguages.length === 0 ? 0 : (prev + 1) % filteredLanguages.length,
                );
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((prev) =>
                  filteredLanguages.length === 0
                    ? 0
                    : (prev - 1 + filteredLanguages.length) % filteredLanguages.length,
                );
              } else if (event.key === "Enter") {
                event.preventDefault();
                const picked = filteredLanguages[activeIndex];
                if (picked) selectLanguage(picked.value);
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setSettingsOpen(false);
              }
            }}
            placeholder="Language…"
            aria-label="Code block language"
            className="h-7 w-full rounded-md border border-line bg-canvas pr-2 pl-6.5 text-xs text-ink placeholder:text-muted focus:border-accent"
          />
        </div>

        <div
          role="listbox"
          aria-label="Languages"
          className="min-h-0 flex-1 space-y-0.5 overflow-y-auto no-scrollbar"
        >
          {filteredLanguages.length === 0 ? (
            <div className="py-4 text-center text-xs text-muted">No language found</div>
          ) : (
            filteredLanguages.map((opt, idx) => {
              const isCurrent = opt.value === normalizedLanguage;
              const isHighlighted = idx === activeIndex;
              return (
                <button
                  key={opt.value || "plain"}
                  type="button"
                  role="option"
                  aria-selected={isCurrent}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation();
                    selectLanguage(opt.value);
                  }}
                  className={cn(
                    "flex h-7 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-xs transition-colors",
                    isCurrent
                      ? "bg-tint font-medium text-accent"
                      : isHighlighted
                        ? "bg-tint/70 text-ink"
                        : "text-ink hover:bg-tint/70",
                  )}
                >
                  <span className="truncate">{opt.label}</span>
                  {isCurrent && <Check size={12} className="shrink-0 text-accent" aria-hidden="true" />}
                </button>
              );
            })
          )}
        </div>
      </AnchoredPopover>

      <pre
        data-wrap={wrap ? "true" : "false"}
        className={cn(
          "notespace-code-block-pre m-0 border-0 bg-transparent px-3.5 py-2.5 font-mono text-sm leading-[1.6] text-ink",
          wrap ? "whitespace-pre-wrap break-words" : "overflow-x-auto whitespace-pre",
        )}
      >
        <NodeViewContent
          as="code"
          className={normalizedLanguage ? `language-${normalizedLanguage}` : undefined}
        />
      </pre>
    </NodeViewWrapper>
  );
}

export const CodeBlockNode = CodeBlockLowlight.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      language: {
        default: "",
        parseHTML: (element) => {
          const dataLang = element.getAttribute("data-language");
          if (dataLang !== null) return dataLang;
          const codeEl = element.querySelector("code");
          const className = codeEl?.getAttribute("class") || element.getAttribute("class") || "";
          const match = /(?:^|\s)language-([a-zA-Z0-9_+-]+)/.exec(className);
          return match?.[1] ?? "";
        },
        renderHTML: (attributes) => {
          const lang = typeof attributes.language === "string" ? attributes.language.trim() : "";
          return lang ? { "data-language": lang, class: `language-${lang}` } : {};
        },
      },
      wrap: {
        default: false,
        parseHTML: (element) => element.getAttribute("data-wrap") === "true",
        renderHTML: (attributes) => (attributes.wrap ? { "data-wrap": "true" } : {}),
      },
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockNodeView);
  },

  addKeyboardShortcuts() {
    const parentShortcuts = this.parent?.() ?? {};

    const exitCodeBlockToNewParagraph = () => {
      const { state, view } = this.editor;
      const { selection, schema } = state;
      const $from = selection.$from;
      if ($from.parent.type.name !== this.name) return false;
      const paragraphType = schema.nodes.paragraph;
      if (!paragraphType) return false;

      const afterPos = $from.after($from.depth);
      const newPara = paragraphType.create({ blockId: generateBlockId() });
      const tr = state.tr.insert(afterPos, newPara);
      tr.setSelection(TextSelection.create(tr.doc, afterPos + 1));
      view.dispatch(tr.scrollIntoView());
      return true;
    };

    return {
      ...parentShortcuts,

      Tab: () => {
        const { state, view } = this.editor;
        if (state.selection.$from.parent.type.name !== this.name) return false;
        const tr = state.tr.insertText("  ", state.selection.from, state.selection.to);
        view.dispatch(tr);
        return true;
      },

      "Shift-Tab": () => {
        const { state, view } = this.editor;
        const $from = state.selection.$from;
        if ($from.parent.type.name !== this.name) return false;

        const blockStart = $from.start($from.depth);
        const text = $from.parent.textContent;
        const relFrom = state.selection.from - blockStart;
        const lineStartRel = text.lastIndexOf("\n", Math.max(0, relFrom - 1)) + 1;
        const linePrefix = text.slice(lineStartRel, lineStartRel + 2);

        let removeCount = 0;
        if (linePrefix === "  ") removeCount = 2;
        else if (linePrefix.startsWith(" ") || linePrefix.startsWith("\t")) removeCount = 1;

        if (removeCount === 0) return true;
        const deleteFrom = blockStart + lineStartRel;
        const tr = state.tr.delete(deleteFrom, deleteFrom + removeCount);
        view.dispatch(tr);
        return true;
      },

      // Heptabase leaves a code block with Shift+Enter; Mod+Enter stays as the older alias.
      "Shift-Enter": () => exitCodeBlockToNewParagraph(),
      "Mod-Enter": () => exitCodeBlockToNewParagraph(),

      ArrowDown: () => {
        const { state } = this.editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const $from = selection.$from;
        if ($from.parent.type.name !== this.name) return false;

        const text = $from.parent.textContent;
        const atEnd = $from.parentOffset === text.length;
        if (!atEnd) return false;

        const lastLine = text.slice(text.lastIndexOf("\n") + 1);
        if (lastLine.length !== 0) return false;

        const afterPos = $from.after($from.depth);
        if (afterPos >= state.doc.content.size) {
          return exitCodeBlockToNewParagraph();
        }
        return exitCodeBlockToNewParagraph();
      },
    };
  },
}).configure({
  lowlight: lowlightInstance,
  defaultLanguage: "",
});
