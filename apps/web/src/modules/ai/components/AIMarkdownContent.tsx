import "katex/dist/katex.min.css";
import katex from "katex";
import { common, createLowlight } from "lowlight";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "../../../shared/ui";
import {
  parseMarkdownWithMath,
  splitInlineMath,
  type Token,
  type Tokens,
} from "../model/ai-markdown";

const aiLowlight = createLowlight(common);

type HastNode = {
  type: string;
  value?: string;
  tagName?: string;
  properties?: { className?: string[] };
  children?: HastNode[];
};

function renderHastNodes(nodes: HastNode[], prefix: string): ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${prefix}-${idx}`;
    if (node.type === "text") {
      return <Fragment key={key}>{node.value ?? ""}</Fragment>;
    }
    if (node.type === "element" && node.tagName === "span") {
      const cls = node.properties?.className?.join(" ");
      return (
        <span key={key} className={cls}>
          {node.children ? renderHastNodes(node.children, key) : null}
        </span>
      );
    }
    return node.children ? (
      <Fragment key={key}>{renderHastNodes(node.children, key)}</Fragment>
    ) : null;
  });
}

function MathView({ latex, display }: { latex: string; display: boolean }) {
  const html = useMemo(() => {
    try {
      return katex.renderToString(latex, {
        displayMode: display,
        throwOnError: false,
        strict: false,
        trust: false,
      });
    } catch {
      return "";
    }
  }, [display, latex]);

  if (!html) {
    return (
      <code className="rounded border border-line bg-tint px-1 py-0.5 font-mono text-xs text-ink">
        {latex}
      </code>
    );
  }
  if (display) {
    return (
      <div
        className="my-1.5 overflow-x-auto py-1 text-center no-scrollbar"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }
  return (
    <span
      className="inline-block align-baseline"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function CodeBlockView({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const highlighted = useMemo(() => {
    const normalized = lang.trim().toLowerCase();
    try {
      const tree = normalized && aiLowlight.registered(normalized)
        ? aiLowlight.highlight(normalized, code)
        : aiLowlight.highlightAuto(code);
      return renderHastNodes((tree.children ?? []) as HastNode[], "hl");
    } catch {
      return null;
    }
  }, [code, lang]);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="my-1.5 overflow-hidden rounded-lg border border-line bg-tint/70">
      <div className="flex items-center justify-between border-b border-line px-2.5 py-1 text-xs text-muted">
        <span className="font-mono">{lang || "code"}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted hover:bg-surface hover:text-ink"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-2.5 font-mono text-xs leading-relaxed text-ink no-scrollbar">
        <code>{highlighted ?? code}</code>
      </pre>
    </div>
  );
}

function renderTextWithMath(text: string, keyPrefix: string): ReactNode {
  const parts = splitInlineMath(text);
  if (parts.length === 1 && parts[0].kind === "text") {
    return parts[0].text;
  }
  return parts.map((part, idx) =>
    part.kind === "math_inline" ? (
      <MathView key={`${keyPrefix}-m-${idx}`} latex={part.latex} display={false} />
    ) : (
      <Fragment key={`${keyPrefix}-t-${idx}`}>{part.text}</Fragment>
    ),
  );
}

function renderInlineTokens(tokens: Token[] | undefined, keyPrefix: string): ReactNode {
  if (!tokens || tokens.length === 0) return null;
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (token.type) {
      case "text": {
        const t = token as Tokens.Text;
        if (t.tokens && t.tokens.length > 0) {
          return <Fragment key={key}>{renderInlineTokens(t.tokens, key)}</Fragment>;
        }
        return <Fragment key={key}>{renderTextWithMath(t.text, key)}</Fragment>;
      }
      case "strong": {
        const t = token as Tokens.Strong;
        return (
          <strong key={key} className="font-semibold text-ink">
            {renderInlineTokens(t.tokens, key)}
          </strong>
        );
      }
      case "em": {
        const t = token as Tokens.Em;
        return (
          <em key={key} className="italic">
            {renderInlineTokens(t.tokens, key)}
          </em>
        );
      }
      case "del": {
        const t = token as Tokens.Del;
        return (
          <del key={key} className="line-through text-muted">
            {renderInlineTokens(t.tokens, key)}
          </del>
        );
      }
      case "codespan": {
        const t = token as Tokens.Codespan;
        return (
          <code
            key={key}
            className="rounded border border-line bg-tint px-1 py-0.5 font-mono text-xs text-ink"
          >
            {t.text}
          </code>
        );
      }
      case "br":
        return <br key={key} />;
      case "link": {
        const t = token as Tokens.Link;
        const safeHref = /^https?:\/\//i.test(t.href) || /^mailto:/i.test(t.href) ? t.href : "";
        if (!safeHref) {
          return <Fragment key={key}>{renderInlineTokens(t.tokens, key)}</Fragment>;
        }
        return (
          <a
            key={key}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-accent/50 underline-offset-2 hover:text-accent"
          >
            {renderInlineTokens(t.tokens, key)}
          </a>
        );
      }
      case "escape": {
        const t = token as Tokens.Escape;
        return <Fragment key={key}>{t.text}</Fragment>;
      }
      default:
        return <Fragment key={key}>{token.raw}</Fragment>;
    }
  });
}

function renderBlockToken(token: Token, key: string): ReactNode {
  switch (token.type) {
    case "space":
      return null;
    case "heading": {
      const t = token as Tokens.Heading;
      const cls =
        t.depth <= 2
          ? "mt-2 text-base font-semibold text-ink first:mt-0"
          : "mt-1.5 text-nav font-semibold text-ink first:mt-0";
      return (
        <div key={key} role="heading" aria-level={Math.min(6, Math.max(2, t.depth + 1))} className={cls}>
          {renderInlineTokens(t.tokens, key)}
        </div>
      );
    }
    case "paragraph": {
      const t = token as Tokens.Paragraph;
      return (
        <p key={key} className="whitespace-pre-wrap break-words leading-[1.6]">
          {renderInlineTokens(t.tokens, key)}
        </p>
      );
    }
    case "code": {
      const t = token as Tokens.Code;
      return <CodeBlockView key={key} lang={t.lang ?? ""} code={t.text} />;
    }
    case "blockquote": {
      const t = token as Tokens.Blockquote;
      return (
        <blockquote
          key={key}
          className="my-1 border-l-2 border-accent/40 pl-3 text-muted"
        >
          {t.tokens.map((child, idx) => renderBlockToken(child, `${key}-bq-${idx}`))}
        </blockquote>
      );
    }
    case "list": {
      const t = token as Tokens.List;
      const Tag = t.ordered ? "ol" : "ul";
      return (
        <Tag
          key={key}
          className={cn(
            "my-0.5 flex flex-col gap-1 pl-5",
            t.ordered ? "list-decimal" : "list-disc",
          )}
        >
          {t.items.map((item, idx) => (
            <li key={`${key}-li-${idx}`} className="leading-[1.6]">
              {item.tokens.map((child, cIdx) => {
                if (child.type === "text") {
                  const txt = child as Tokens.Text;
                  return (
                    <Fragment key={`${key}-li-${idx}-${cIdx}`}>
                      {txt.tokens ? renderInlineTokens(txt.tokens, `${key}-li-${idx}-${cIdx}`) : renderTextWithMath(txt.text, `${key}-li-${idx}-${cIdx}`)}
                    </Fragment>
                  );
                }
                return renderBlockToken(child, `${key}-li-${idx}-${cIdx}`);
              })}
            </li>
          ))}
        </Tag>
      );
    }
    case "table": {
      const t = token as Tokens.Table;
      return (
        <div key={key} className="my-1.5 overflow-x-auto rounded-lg border border-line no-scrollbar">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-line bg-tint/70">
                {t.header.map((cell, cIdx) => (
                  <th key={`${key}-th-${cIdx}`} className="px-2.5 py-1.5 font-semibold text-ink">
                    {renderInlineTokens(cell.tokens, `${key}-th-${cIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {t.rows.map((row, rIdx) => (
                <tr key={`${key}-tr-${rIdx}`} className="border-b border-line last:border-b-0">
                  {row.map((cell, cIdx) => (
                    <td key={`${key}-td-${rIdx}-${cIdx}`} className="px-2.5 py-1.5 text-ink">
                      {renderInlineTokens(cell.tokens, `${key}-td-${rIdx}-${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "hr":
      return <hr key={key} className="my-2 border-line" />;
    default: {
      const text = token.raw?.trim();
      if (!text) return null;
      return (
        <p key={key} className="whitespace-pre-wrap break-words leading-[1.6]">
          {renderTextWithMath(text, key)}
        </p>
      );
    }
  }
}

export function AIMarkdownContent({
  text,
  inline = false,
  className,
}: {
  text: string;
  inline?: boolean;
  className?: string;
}) {
  const segments = useMemo(() => parseMarkdownWithMath(text), [text]);

  if (
    inline
    && segments.length === 1
    && segments[0].kind === "markdown"
    && segments[0].tokens.length === 1
    && segments[0].tokens[0].type === "paragraph"
  ) {
    const para = segments[0].tokens[0] as Tokens.Paragraph;
    return <span className={className}>{renderInlineTokens(para.tokens, "in")}</span>;
  }

  return (
    <div className={cn("flex flex-col gap-2 text-nav text-ink", className)}>
      {segments.map((seg, idx) =>
        seg.kind === "math_block" ? (
          <MathView key={`mb-${idx}`} latex={seg.latex} display />
        ) : (
          <Fragment key={`md-${idx}`}>
            {seg.tokens.map((tok, tIdx) => renderBlockToken(tok, `md-${idx}-${tIdx}`))}
          </Fragment>
        ),
      )}
    </div>
  );
}
