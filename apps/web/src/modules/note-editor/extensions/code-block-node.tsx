import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { TextSelection } from "@tiptap/pm/state";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { common, createLowlight } from "lowlight";
import { Check, Copy, GitBranch, WrapText } from "lucide-react";
import { useState } from "react";
import { generateBlockId } from "../../../entities/note";
import { Button, cn } from "../../../shared/ui";

const lowlightInstance = createLowlight(common);

export const CODE_BLOCK_LANGUAGES = [
  { value: "", label: "Plain text" },
  { value: "typescript", label: "TypeScript" },
  { value: "javascript", label: "JavaScript" },
  { value: "python", label: "Python" },
  { value: "go", label: "Go" },
  { value: "rust", label: "Rust" },
  { value: "sql", label: "SQL" },
  { value: "json", label: "JSON" },
  { value: "html", label: "HTML" },
  { value: "css", label: "CSS" },
  { value: "bash", label: "Bash" },
  { value: "markdown", label: "Markdown" },
  { value: "yaml", label: "YAML" },
  { value: "mermaid", label: "Mermaid" },
] as const;

function CodeBlockNodeView({ node, updateAttributes, editor, getPos, selected }: NodeViewProps) {
  const language = typeof node.attrs.language === "string" ? node.attrs.language : "";
  const wrap = Boolean(node.attrs.wrap);
  const blockId = typeof node.attrs.blockId === "string" ? node.attrs.blockId : undefined;
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(node.textContent).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => undefined);
  };

  const handleConvertToMermaid = () => {
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof pos !== "number") return;
    const mermaidType = editor.state.schema.nodes.mermaidBlock;
    if (!mermaidType) return;

    const mermaidNode = mermaidType.create({
      blockId: blockId || generateBlockId(),
      source: node.textContent,
      viewMode: "preview",
    });
    const tr = editor.state.tr.replaceWith(pos, pos + node.nodeSize, mermaidNode);
    editor.view.dispatch(tr.scrollIntoView());
  };

  return (
    <NodeViewWrapper
      as="div"
      data-type="codeBlock"
      data-block-id={blockId}
      data-language={language || undefined}
      data-wrap={wrap ? "true" : "false"}
      className={cn(
        "notespace-code-block my-2 overflow-hidden rounded-lg border bg-canvas transition-colors",
        selected ? "border-accent" : "border-line",
      )}
    >
      <div
        contentEditable={false}
        className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 bg-surface px-2.5 py-1 text-xs"
      >
        <div className="flex items-center gap-1.5">
          <select
            aria-label="Code block language"
            value={language}
            onChange={(event) => updateAttributes({ language: event.target.value })}
            onMouseDown={(event) => event.stopPropagation()}
            className="h-6 rounded-md border border-line bg-surface px-1.5 text-xs text-ink outline-none focus:border-accent"
          >
            {CODE_BLOCK_LANGUAGES.map((opt) => (
              <option key={opt.value || "plain"} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          {language === "mermaid" && (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.stopPropagation();
                handleConvertToMermaid();
              }}
            >
              <GitBranch className="size-3 text-accent" aria-hidden="true" />
              <span>Convert to Mermaid</span>
            </Button>
          )}
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            active={wrap}
            aria-pressed={wrap}
            aria-label={wrap ? "Disable line wrap" : "Enable line wrap"}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              updateAttributes({ wrap: !wrap });
            }}
          >
            <WrapText className="size-3" aria-hidden="true" />
            <span>Wrap</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Copy code"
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

      <pre
        data-wrap={wrap ? "true" : "false"}
        className={cn(
          "m-0 p-3 font-mono text-xs leading-relaxed text-ink",
          wrap ? "whitespace-pre-wrap break-words" : "overflow-x-auto whitespace-pre",
        )}
      >
        <NodeViewContent
          as="code"
          className={language ? `language-${language}` : undefined}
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

        // If at the end of the doc or next sibling doesn't exist, exit into a new paragraph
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
