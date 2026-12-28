import type { Editor } from "@tiptap/core";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Check,
  ChevronDown,
  Code,
  Highlighter,
  Image as ImageIcon,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  MoreHorizontal,
  Palette,
  Redo2,
  RemoveFormatting,
  Sigma,
  Strikethrough,
  Subscript,
  Superscript,
  Table,
  Underline,
  Undo2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  NOTE_FONT_FAMILIES,
  NOTE_FONT_SIZES,
  NOTE_HIGHLIGHT_TONES,
  NOTE_LINE_HEIGHTS,
  NOTE_TEXT_COLOR_TONES,
  normalizeNoteFontFamily,
  normalizeNoteFontSize,
  normalizeNoteHexColor,
  normalizeNoteLineHeight,
  type NoteFontFamily,
  type NoteFontSize,
  type NoteHighlightValue,
  type NoteLineHeight,
  type NoteTextAlign,
  type NoteTextColorValue,
} from "../../../entities/note";
import { cn } from "../../../shared/ui";
import { indentBlocks, outdentBlocks, turnBlocksInto, type BlockTransformTarget } from "../extensions/block-commands";
import { insertTableWithSize } from "../extensions/table-extensions";
import { HIGHLIGHT_SWATCH_COLORS } from "./InlineMarkPopover";

export type NoteRichTextToolbarProps = {
  editor: Editor | null;
  compact?: boolean;
  onOpenLink: () => void;
  onInsertImage: () => void;
};

type ToolbarMenu =
  | "block"
  | "fontFamily"
  | "fontSize"
  | "textColor"
  | "highlight"
  | "align"
  | "lineHeight"
  | "more"
  | null;

const FONT_FAMILY_LABELS: Readonly<Record<NoteFontFamily, string>> = {
  sans: "Sans",
  serif: "Serif",
  mono: "Mono",
  display: "Display",
};

const TEXT_COLOR_CSS_VARS: Readonly<Record<(typeof NOTE_TEXT_COLOR_TONES)[number], string>> = {
  muted: "var(--note-tone-muted)",
  red: "var(--note-tone-red)",
  orange: "var(--note-tone-orange)",
  yellow: "var(--note-tone-yellow)",
  green: "var(--note-tone-green)",
  blue: "var(--note-tone-blue)",
  purple: "var(--note-tone-purple)",
};

const BLOCK_STYLE_OPTIONS: ReadonlyArray<{
  id: BlockTransformTarget;
  label: string;
  shortLabel: string;
}> = [
  { id: "paragraph", label: "Paragraph", shortLabel: "Text" },
  { id: "heading1", label: "Heading 1", shortLabel: "H1" },
  { id: "heading2", label: "Heading 2", shortLabel: "H2" },
  { id: "heading3", label: "Heading 3", shortLabel: "H3" },
  { id: "heading4", label: "Heading 4", shortLabel: "H4" },
  { id: "heading5", label: "Heading 5", shortLabel: "H5" },
  { id: "heading6", label: "Heading 6", shortLabel: "H6" },
  { id: "blockquote", label: "Quote", shortLabel: "Quote" },
  { id: "callout", label: "Callout", shortLabel: "Callout" },
  { id: "toggle", label: "Toggle", shortLabel: "Toggle" },
  { id: "codeBlock", label: "Code block", shortLabel: "Code" },
];

const ALIGN_OPTIONS: ReadonlyArray<{
  value: NoteTextAlign;
  label: string;
  Icon: typeof AlignLeft;
}> = [
  { value: "left", label: "Align left", Icon: AlignLeft },
  { value: "center", label: "Align center", Icon: AlignCenter },
  { value: "right", label: "Align right", Icon: AlignRight },
  { value: "justify", label: "Justify", Icon: AlignJustify },
];

function readActiveBlockLabel(editor: Editor): { id: BlockTransformTarget; shortLabel: string } {
  if (editor.isActive("heading", { level: 1 })) return { id: "heading1", shortLabel: "H1" };
  if (editor.isActive("heading", { level: 2 })) return { id: "heading2", shortLabel: "H2" };
  if (editor.isActive("heading", { level: 3 })) return { id: "heading3", shortLabel: "H3" };
  if (editor.isActive("heading", { level: 4 })) return { id: "heading4", shortLabel: "H4" };
  if (editor.isActive("heading", { level: 5 })) return { id: "heading5", shortLabel: "H5" };
  if (editor.isActive("heading", { level: 6 })) return { id: "heading6", shortLabel: "H6" };
  if (editor.isActive("codeBlock")) return { id: "codeBlock", shortLabel: "Code" };
  if (editor.isActive("toggle")) return { id: "toggle", shortLabel: "Toggle" };
  if (editor.isActive("blockquote")) {
    const tone = editor.getAttributes("blockquote")?.calloutTone;
    return tone ? { id: "callout", shortLabel: "Callout" } : { id: "blockquote", shortLabel: "Quote" };
  }
  return { id: "paragraph", shortLabel: "Text" };
}

function readActiveTextBlockAttrs(editor: Editor): {
  textAlign: NoteTextAlign;
  lineHeight: NoteLineHeight | null;
} {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth >= 1; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name === "paragraph" || node.type.name === "heading") {
      const rawAlign = node.attrs?.textAlign;
      const textAlign: NoteTextAlign =
        rawAlign === "center" || rawAlign === "right" || rawAlign === "justify" ? rawAlign : "left";
      const lineHeight = normalizeNoteLineHeight(node.attrs?.lineHeight);
      return { textAlign, lineHeight };
    }
  }
  return { textAlign: "left", lineHeight: null };
}

const iconBtnBase =
  "flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors duration-100 " +
  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40";

function iconBtnClass(active: boolean): string {
  return cn(iconBtnBase, active ? "bg-tint text-accent" : "text-ink hover:bg-tint");
}

function ToolbarDivider() {
  return <span className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />;
}

export function NoteRichTextToolbar({
  editor,
  compact = false,
  onOpenLink,
  onInsertImage,
}: NoteRichTextToolbarProps) {
  const [, setTick] = useState(0);
  const [openMenu, setOpenMenu] = useState<ToolbarMenu>(null);
  const [customTextHex, setCustomTextHex] = useState("#1b5bd8");
  const [customHighlightHex, setCustomHighlightHex] = useState("#fae588");
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!editor) return undefined;
    const bump = () => setTick((n) => (n + 1) % 1_000_000);
    editor.on("selectionUpdate", bump);
    editor.on("transaction", bump);
    return () => {
      editor.off("selectionUpdate", bump);
      editor.off("transaction", bump);
    };
  }, [editor]);

  useEffect(() => {
    if (!openMenu) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenMenu(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  if (!editor) return null;

  const activeBlock = readActiveBlockLabel(editor);
  const { textAlign, lineHeight } = readActiveTextBlockAttrs(editor);
  const activeFontFamily = normalizeNoteFontFamily(editor.getAttributes("fontFamily")?.family);
  const activeFontSize = normalizeNoteFontSize(editor.getAttributes("fontSize")?.size);
  const rawTextColor = editor.getAttributes("textColor")?.color as NoteTextColorValue | undefined;
  const rawHighlight = editor.getAttributes("highlight")?.tone as NoteHighlightValue | undefined;

  const textColorPreview = rawTextColor
    ? rawTextColor.startsWith("#")
      ? rawTextColor
      : TEXT_COLOR_CSS_VARS[rawTextColor as keyof typeof TEXT_COLOR_CSS_VARS]
    : undefined;
  const highlightPreview = rawHighlight
    ? rawHighlight.startsWith("#")
      ? rawHighlight
      : HIGHLIGHT_SWATCH_COLORS[rawHighlight as keyof typeof HIGHLIGHT_SWATCH_COLORS]
    : HIGHLIGHT_SWATCH_COLORS.yellow;

  const ActiveAlignIcon = ALIGN_OPTIONS.find((opt) => opt.value === textAlign)?.Icon ?? AlignLeft;

  const handleClearFormatting = () => {
    editor
      .chain()
      .focus()
      .unsetAllMarks()
      .unsetTextAlign()
      .setLineHeight(null)
      .run();
    setOpenMenu(null);
  };

  const applyFontSize = (size: NoteFontSize | null) => {
    if (size) {
      editor.chain().focus().setFontSize(size).run();
    } else {
      editor.chain().focus().unsetFontSize().run();
    }
    setOpenMenu(null);
  };

  const applyFontFamily = (family: NoteFontFamily | null) => {
    if (family) {
      editor.chain().focus().setFontFamily(family).run();
    } else {
      editor.chain().focus().unsetFontFamily().run();
    }
    setOpenMenu(null);
  };

  const applyTextColor = (color: NoteTextColorValue | null) => {
    if (color) {
      editor.chain().focus().setTextColor(color).run();
    } else {
      editor.chain().focus().unsetTextColor().run();
    }
  };

  const applyHighlight = (tone: NoteHighlightValue | null) => {
    if (tone) {
      editor.chain().focus().setHighlight(tone).run();
    } else {
      editor.chain().focus().unsetHighlight().run();
    }
  };

  return (
    <div
      ref={rootRef}
      role="toolbar"
      aria-label="Rich text formatting"
      data-notespace-rich-toolbar=""
      data-compact={compact ? "true" : undefined}
      onPointerDown={(event) => event.stopPropagation()}
      className={cn(
        "relative flex flex-wrap items-center gap-0.5 border border-line bg-surface text-ink select-none",
        compact
          ? "mb-2 rounded-md px-1 py-0.5"
          : "sticky top-0 z-[var(--z-sticky)] mb-3 rounded-lg px-1.5 py-1",
      )}
    >
      {/* Undo / Redo */}
      <button
        type="button"
        aria-label="Undo"
        title="Undo (Ctrl+Z)"
        disabled={!editor.can().undo()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.chain().focus().undo().run()}
        className={iconBtnClass(false)}
      >
        <Undo2 size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="Redo"
        title="Redo (Ctrl+Y)"
        disabled={!editor.can().redo()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.chain().focus().redo().run()}
        className={iconBtnClass(false)}
      >
        <Redo2 size={13} aria-hidden="true" />
      </button>

      <ToolbarDivider />

      {/* Block Style Dropdown */}
      <div className="relative">
        <button
          type="button"
          aria-label="Block style"
          aria-haspopup="menu"
          aria-expanded={openMenu === "block"}
          title="Block style"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setOpenMenu((prev) => (prev === "block" ? null : "block"))}
          className={cn(
            "flex h-6 items-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors duration-100",
            "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            openMenu === "block" && "bg-tint text-accent",
          )}
        >
          <span>{activeBlock.shortLabel}</span>
          <ChevronDown size={11} className="text-muted" aria-hidden="true" />
        </button>
        {openMenu === "block" && (
          <div
            role="menu"
            aria-label="Block styles"
            className="absolute left-0 top-full z-[var(--z-popover)] mt-1 w-40 rounded-lg border border-line bg-surface p-1"
          >
            {BLOCK_STYLE_OPTIONS.map((opt) => {
              const active = activeBlock.id === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="menuitem"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    turnBlocksInto(editor, opt.id);
                    editor.commands.focus();
                    setOpenMenu(null);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs transition-colors",
                    active ? "bg-tint font-medium text-accent" : "text-ink hover:bg-tint",
                  )}
                >
                  <span>{opt.label}</span>
                  {active && <Check size={11} className="text-accent" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Font Family & Size (Full mode directly visible; Compact mode in More menu) */}
      {!compact && (
        <>
          <div className="relative">
            <button
              type="button"
              aria-label="Font family"
              aria-haspopup="menu"
              aria-expanded={openMenu === "fontFamily"}
              title="Font family"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOpenMenu((prev) => (prev === "fontFamily" ? null : "fontFamily"))}
              className={cn(
                "flex h-6 items-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors duration-100",
                "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
                (openMenu === "fontFamily" || activeFontFamily) && "bg-tint text-accent",
              )}
            >
              <span>{activeFontFamily ? FONT_FAMILY_LABELS[activeFontFamily] : "Font"}</span>
              <ChevronDown size={11} className="text-muted" aria-hidden="true" />
            </button>
            {openMenu === "fontFamily" && (
              <div
                role="menu"
                aria-label="Font families"
                className="absolute left-0 top-full z-[var(--z-popover)] mt-1 w-32 rounded-lg border border-line bg-surface p-1"
              >
                <button
                  type="button"
                  role="menuitem"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyFontFamily(null)}
                  className={cn(
                    "flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs transition-colors",
                    !activeFontFamily ? "bg-tint font-medium text-accent" : "text-ink hover:bg-tint",
                  )}
                >
                  <span>Default</span>
                  {!activeFontFamily && <Check size={11} className="text-accent" aria-hidden="true" />}
                </button>
                {NOTE_FONT_FAMILIES.map((family) => {
                  const active = activeFontFamily === family;
                  return (
                    <button
                      key={family}
                      type="button"
                      role="menuitem"
                      data-font-family={family}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applyFontFamily(family)}
                      className={cn(
                        "flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs transition-colors",
                        active ? "bg-tint font-medium text-accent" : "text-ink hover:bg-tint",
                      )}
                    >
                      <span>{FONT_FAMILY_LABELS[family]}</span>
                      {active && <Check size={11} className="text-accent" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              aria-label="Font size"
              aria-haspopup="menu"
              aria-expanded={openMenu === "fontSize"}
              title="Font size"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOpenMenu((prev) => (prev === "fontSize" ? null : "fontSize"))}
              className={cn(
                "flex h-6 items-center gap-0.5 rounded-md px-1.5 text-xs font-medium tabular-nums transition-colors duration-100",
                "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
                (openMenu === "fontSize" || activeFontSize) && "bg-tint text-accent",
              )}
            >
              <span>{activeFontSize ? activeFontSize.replace("px", "") : "14"}</span>
              <ChevronDown size={11} className="text-muted" aria-hidden="true" />
            </button>
            {openMenu === "fontSize" && (
              <div
                role="menu"
                aria-label="Font sizes"
                className="absolute left-0 top-full z-[var(--z-popover)] mt-1 w-24 rounded-lg border border-line bg-surface p-1"
              >
                <button
                  type="button"
                  role="menuitem"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyFontSize(null)}
                  className={cn(
                    "flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs transition-colors",
                    !activeFontSize ? "bg-tint font-medium text-accent" : "text-ink hover:bg-tint",
                  )}
                >
                  <span>Default</span>
                  {!activeFontSize && <Check size={11} className="text-accent" aria-hidden="true" />}
                </button>
                {NOTE_FONT_SIZES.map((size) => {
                  const active = activeFontSize === size;
                  return (
                    <button
                      key={size}
                      type="button"
                      role="menuitem"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applyFontSize(size)}
                      className={cn(
                        "flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs tabular-nums transition-colors",
                        active ? "bg-tint font-medium text-accent" : "text-ink hover:bg-tint",
                      )}
                    >
                      <span>{size}</span>
                      {active && <Check size={11} className="text-accent" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      <ToolbarDivider />

      {/* Core Inline Marks */}
      <button
        type="button"
        aria-label="Bold"
        aria-pressed={editor.isActive("bold")}
        title="Bold (Ctrl+B)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.chain().focus().toggleBold().run()}
        className={iconBtnClass(editor.isActive("bold"))}
      >
        <Bold size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="Italic"
        aria-pressed={editor.isActive("italic")}
        title="Italic (Ctrl+I)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.chain().focus().toggleItalic().run()}
        className={iconBtnClass(editor.isActive("italic"))}
      >
        <Italic size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="Underline"
        aria-pressed={editor.isActive("underline")}
        title="Underline (Ctrl+U)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.chain().focus().toggleUnderline().run()}
        className={iconBtnClass(editor.isActive("underline"))}
      >
        <Underline size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="Strikethrough"
        aria-pressed={editor.isActive("strike")}
        title="Strikethrough (Ctrl+Shift+S)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.chain().focus().toggleStrike().run()}
        className={iconBtnClass(editor.isActive("strike"))}
      >
        <Strikethrough size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="Inline code"
        aria-pressed={editor.isActive("code")}
        title="Inline code (Ctrl+E)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.chain().focus().toggleCode().run()}
        className={iconBtnClass(editor.isActive("code"))}
      >
        <Code size={13} aria-hidden="true" />
      </button>

      {!compact && (
        <>
          <button
            type="button"
            aria-label="Superscript"
            aria-pressed={editor.isActive("superscript")}
            title="Superscript (Ctrl+.)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().toggleSuperscript().run()}
            className={iconBtnClass(editor.isActive("superscript"))}
          >
            <Superscript size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Subscript"
            aria-pressed={editor.isActive("subscript")}
            title="Subscript (Ctrl+,)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().toggleSubscript().run()}
            className={iconBtnClass(editor.isActive("subscript"))}
          >
            <Subscript size={13} aria-hidden="true" />
          </button>
        </>
      )}

      {/* Text Color Picker */}
      <div className="relative">
        <button
          type="button"
          aria-label="Text color"
          aria-expanded={openMenu === "textColor"}
          title="Text color"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setOpenMenu((prev) => (prev === "textColor" ? null : "textColor"))}
          className={cn(
            "flex h-6 w-6 shrink-0 flex-col items-center justify-center gap-0.5 rounded-md transition-colors duration-100",
            "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            (openMenu === "textColor" || Boolean(rawTextColor)) && "bg-tint",
          )}
        >
          <Palette size={12} aria-hidden="true" />
          <span
            className="h-0.5 w-3.5 rounded-full"
            style={{ backgroundColor: textColorPreview ?? "var(--ink)" }}
            aria-hidden="true"
          />
        </button>
        {openMenu === "textColor" && (
          <div
            role="group"
            aria-label="Text color palette"
            className="absolute left-0 top-full z-[var(--z-popover)] mt-1 w-52 rounded-lg border border-line bg-surface p-2"
          >
            <div className="flex flex-wrap items-center gap-1">
              {NOTE_TEXT_COLOR_TONES.map((tone) => {
                const active = rawTextColor === tone;
                return (
                  <button
                    key={tone}
                    type="button"
                    aria-label={`Text color ${tone}`}
                    title={tone}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      applyTextColor(tone);
                      setOpenMenu(null);
                    }}
                    className={cn(
                      "flex h-5 w-5 items-center justify-center rounded border border-line bg-canvas text-xs font-semibold transition-transform hover:scale-105",
                      active && "ring-2 ring-accent",
                    )}
                    style={{ color: TEXT_COLOR_CSS_VARS[tone] }}
                  >
                    A
                  </button>
                );
              })}
            </div>
            <div className="mt-2 flex items-center justify-between gap-2 border-t border-line pt-1.5">
              <label className="flex items-center gap-1.5 text-2xs text-muted">
                <span>Custom</span>
                <input
                  type="color"
                  aria-label="Custom text color"
                  value={rawTextColor?.startsWith("#") ? rawTextColor : customTextHex}
                  onChange={(event) => {
                    const hex = normalizeNoteHexColor(event.target.value);
                    if (hex) {
                      setCustomTextHex(hex);
                      applyTextColor(hex);
                    }
                  }}
                  className="h-5 w-6 cursor-pointer rounded border border-line bg-transparent p-0"
                />
              </label>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  applyTextColor(null);
                  setOpenMenu(null);
                }}
                className="rounded px-1.5 py-0.5 text-2xs font-medium text-muted hover:bg-tint hover:text-ink"
              >
                Reset
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Highlight Picker */}
      <div className="relative">
        <button
          type="button"
          aria-label="Highlight color"
          aria-expanded={openMenu === "highlight"}
          title="Highlight color"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setOpenMenu((prev) => (prev === "highlight" ? null : "highlight"))}
          className={cn(
            "flex h-6 w-6 shrink-0 flex-col items-center justify-center gap-0.5 rounded-md transition-colors duration-100",
            "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            (openMenu === "highlight" || Boolean(rawHighlight)) && "bg-tint",
          )}
        >
          <Highlighter size={12} aria-hidden="true" />
          <span
            className="h-0.5 w-3.5 rounded-full"
            style={{ backgroundColor: highlightPreview }}
            aria-hidden="true"
          />
        </button>
        {openMenu === "highlight" && (
          <div
            role="group"
            aria-label="Highlight color palette"
            className="absolute left-0 top-full z-[var(--z-popover)] mt-1 w-52 rounded-lg border border-line bg-surface p-2"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              {NOTE_HIGHLIGHT_TONES.map((tone) => {
                const active = rawHighlight === tone;
                return (
                  <button
                    key={tone}
                    type="button"
                    aria-label={`Highlight ${tone}`}
                    title={tone}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      applyHighlight(tone);
                      setOpenMenu(null);
                    }}
                    className={cn(
                      "h-4 w-4 rounded-full border border-line transition-transform hover:scale-110",
                      active && "ring-2 ring-accent",
                    )}
                    style={{ backgroundColor: HIGHLIGHT_SWATCH_COLORS[tone] }}
                  />
                );
              })}
            </div>
            <div className="mt-2 flex items-center justify-between gap-2 border-t border-line pt-1.5">
              <label className="flex items-center gap-1.5 text-2xs text-muted">
                <span>Custom</span>
                <input
                  type="color"
                  aria-label="Custom highlight color"
                  value={rawHighlight?.startsWith("#") ? rawHighlight : customHighlightHex}
                  onChange={(event) => {
                    const hex = normalizeNoteHexColor(event.target.value);
                    if (hex) {
                      setCustomHighlightHex(hex);
                      applyHighlight(hex);
                    }
                  }}
                  className="h-5 w-6 cursor-pointer rounded border border-line bg-transparent p-0"
                />
              </label>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  applyHighlight(null);
                  setOpenMenu(null);
                }}
                className="rounded px-1.5 py-0.5 text-2xs font-medium text-muted hover:bg-tint hover:text-ink"
              >
                None
              </button>
            </div>
          </div>
        )}
      </div>

      <ToolbarDivider />

      {/* Alignment */}
      {compact ? (
        <div className="relative">
          <button
            type="button"
            aria-label="Text alignment"
            aria-expanded={openMenu === "align"}
            title="Text alignment"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOpenMenu((prev) => (prev === "align" ? null : "align"))}
            className={iconBtnClass(openMenu === "align" || textAlign !== "left")}
          >
            <ActiveAlignIcon size={13} aria-hidden="true" />
          </button>
          {openMenu === "align" && (
            <div
              role="group"
              aria-label="Text alignment options"
              className="absolute right-0 top-full z-[var(--z-popover)] mt-1 flex items-center gap-0.5 rounded-lg border border-line bg-surface p-1"
            >
              {ALIGN_OPTIONS.map(({ value, label, Icon }) => (
                <button
                  key={value}
                  type="button"
                  aria-label={label}
                  aria-pressed={textAlign === value}
                  title={label}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    editor.chain().focus().setTextAlign(value).run();
                    setOpenMenu(null);
                  }}
                  className={iconBtnClass(textAlign === value)}
                >
                  <Icon size={13} aria-hidden="true" />
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        ALIGN_OPTIONS.map(({ value, label, Icon }) => (
          <button
            key={value}
            type="button"
            aria-label={label}
            aria-pressed={textAlign === value}
            title={label}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().setTextAlign(value).run()}
            className={iconBtnClass(textAlign === value)}
          >
            <Icon size={13} aria-hidden="true" />
          </button>
        ))
      )}

      <ToolbarDivider />

      {/* Lists */}
      <button
        type="button"
        aria-label="Bullet list"
        aria-pressed={editor.isActive("bulletList")}
        title="Bullet list"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.chain().focus().toggleBulletList().run()}
        className={iconBtnClass(editor.isActive("bulletList"))}
      >
        <List size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="Numbered list"
        aria-pressed={editor.isActive("orderedList")}
        title="Numbered list"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
        className={iconBtnClass(editor.isActive("orderedList"))}
      >
        <ListOrdered size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="To-do checklist"
        aria-pressed={editor.isActive("taskList")}
        title="To-do checklist"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.chain().focus().toggleTaskList().run()}
        className={iconBtnClass(editor.isActive("taskList"))}
      >
        <ListTodo size={13} aria-hidden="true" />
      </button>

      {/* Full mode: Indent, Line Height, Insert, Clear Formatting */}
      {!compact && (
        <>
          <button
            type="button"
            aria-label="Decrease indent"
            title="Decrease indent"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              outdentBlocks(editor);
              editor.commands.focus();
            }}
            className={iconBtnClass(false)}
          >
            <IndentDecrease size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Increase indent"
            title="Increase indent"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              indentBlocks(editor);
              editor.commands.focus();
            }}
            className={iconBtnClass(false)}
          >
            <IndentIncrease size={13} aria-hidden="true" />
          </button>

          <div className="relative">
            <button
              type="button"
              aria-label="Line spacing"
              aria-haspopup="menu"
              aria-expanded={openMenu === "lineHeight"}
              title="Line spacing"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOpenMenu((prev) => (prev === "lineHeight" ? null : "lineHeight"))}
              className={cn(
                "flex h-6 items-center gap-0.5 rounded-md px-1.5 text-xs font-medium tabular-nums transition-colors duration-100",
                "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
                (openMenu === "lineHeight" || Boolean(lineHeight)) && "bg-tint text-accent",
              )}
            >
              <span>{lineHeight ?? "1.5"}×</span>
              <ChevronDown size={10} className="text-muted" aria-hidden="true" />
            </button>
            {openMenu === "lineHeight" && (
              <div
                role="menu"
                aria-label="Line spacing options"
                className="absolute right-0 top-full z-[var(--z-popover)] mt-1 w-28 rounded-lg border border-line bg-surface p-1"
              >
                <button
                  type="button"
                  role="menuitem"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    editor.chain().focus().setLineHeight(null).run();
                    setOpenMenu(null);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs transition-colors",
                    !lineHeight ? "bg-tint font-medium text-accent" : "text-ink hover:bg-tint",
                  )}
                >
                  <span>Default</span>
                  {!lineHeight && <Check size={11} className="text-accent" aria-hidden="true" />}
                </button>
                {NOTE_LINE_HEIGHTS.map((lh) => {
                  const active = lineHeight === lh;
                  return (
                    <button
                      key={lh}
                      type="button"
                      role="menuitem"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        editor.chain().focus().setLineHeight(lh).run();
                        setOpenMenu(null);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs tabular-nums transition-colors",
                        active ? "bg-tint font-medium text-accent" : "text-ink hover:bg-tint",
                      )}
                    >
                      <span>{lh}×</span>
                      {active && <Check size={11} className="text-accent" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <ToolbarDivider />

          <button
            type="button"
            aria-label="Insert link"
            aria-pressed={editor.isActive("link")}
            title="Insert link (Ctrl+K)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onOpenLink}
            className={iconBtnClass(editor.isActive("link"))}
          >
            <Link2 size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Insert table"
            title="Insert 3×3 table"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insertTableWithSize(editor, 3, 3, true)}
            className={iconBtnClass(editor.isActive("table"))}
          >
            <Table size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Insert image"
            title="Insert image"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onInsertImage}
            className={iconBtnClass(false)}
          >
            <ImageIcon size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Insert divider"
            title="Insert horizontal divider"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().setHorizontalRule().run()}
            className={iconBtnClass(false)}
          >
            <Minus size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Insert formula"
            title="Insert inline formula"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().insertInlineMath("").run()}
            className={iconBtnClass(false)}
          >
            <Sigma size={13} aria-hidden="true" />
          </button>

          <ToolbarDivider />

          <button
            type="button"
            aria-label="Clear formatting"
            title="Clear formatting"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleClearFormatting}
            className={iconBtnClass(false)}
          >
            <RemoveFormatting size={13} aria-hidden="true" />
          </button>
        </>
      )}

      {/* Compact mode: Overflow "More formatting" popover */}
      {compact && (
        <div className="relative ml-auto">
          <button
            type="button"
            aria-label="More formatting"
            aria-expanded={openMenu === "more"}
            title="More formatting (font, size, spacing, insert)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOpenMenu((prev) => (prev === "more" ? null : "more"))}
            className={iconBtnClass(openMenu === "more")}
          >
            <MoreHorizontal size={13} aria-hidden="true" />
          </button>
          {openMenu === "more" && (
            <div
              role="menu"
              aria-label="More rich text formatting"
              className="absolute right-0 top-full z-[var(--z-popover)] mt-1 w-60 space-y-2 rounded-lg border border-line bg-surface p-2"
            >
              {/* Font family */}
              <div className="space-y-1">
                <span className="block text-2xs font-medium text-muted">Font family</span>
                <div className="grid grid-cols-4 gap-1">
                  {NOTE_FONT_FAMILIES.map((family) => {
                    const active = activeFontFamily === family;
                    return (
                      <button
                        key={family}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => applyFontFamily(active ? null : family)}
                        className={cn(
                          "rounded-md border px-1 py-0.5 text-2xs transition-colors",
                          active
                            ? "border-accent bg-tint font-medium text-accent"
                            : "border-line bg-canvas text-ink hover:bg-tint",
                        )}
                      >
                        {FONT_FAMILY_LABELS[family]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Font size */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-2xs font-medium text-muted">Font size</span>
                  {activeFontSize && (
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applyFontSize(null)}
                      className="text-2xs text-muted hover:text-ink"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {NOTE_FONT_SIZES.map((size) => {
                    const active = activeFontSize === size;
                    return (
                      <button
                        key={size}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => applyFontSize(size)}
                        className={cn(
                          "rounded-md border px-1 py-0.5 text-2xs tabular-nums transition-colors",
                          active
                            ? "border-accent bg-tint font-medium text-accent"
                            : "border-line bg-canvas text-ink hover:bg-tint",
                        )}
                      >
                        {size.replace("px", "")}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Line spacing */}
              <div className="space-y-1">
                <span className="block text-2xs font-medium text-muted">Line spacing</span>
                <div className="grid grid-cols-4 gap-1">
                  {NOTE_LINE_HEIGHTS.map((lh) => {
                    const active = lineHeight === lh;
                    return (
                      <button
                        key={lh}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          editor.chain().focus().setLineHeight(active ? null : lh).run();
                          setOpenMenu(null);
                        }}
                        className={cn(
                          "rounded-md border px-1 py-0.5 text-2xs tabular-nums transition-colors",
                          active
                            ? "border-accent bg-tint font-medium text-accent"
                            : "border-line bg-canvas text-ink hover:bg-tint",
                        )}
                      >
                        {lh}×
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Quick actions row */}
              <div className="flex flex-wrap items-center gap-0.5 border-t border-line pt-1.5">
                <button
                  type="button"
                  aria-label="Superscript"
                  title="Superscript"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleSuperscript().run()}
                  className={iconBtnClass(editor.isActive("superscript"))}
                >
                  <Superscript size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Subscript"
                  title="Subscript"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleSubscript().run()}
                  className={iconBtnClass(editor.isActive("subscript"))}
                >
                  <Subscript size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Decrease indent"
                  title="Decrease indent"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    outdentBlocks(editor);
                    editor.commands.focus();
                  }}
                  className={iconBtnClass(false)}
                >
                  <IndentDecrease size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Increase indent"
                  title="Increase indent"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    indentBlocks(editor);
                    editor.commands.focus();
                  }}
                  className={iconBtnClass(false)}
                >
                  <IndentIncrease size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Insert link"
                  title="Insert link"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenLink();
                  }}
                  className={iconBtnClass(editor.isActive("link"))}
                >
                  <Link2 size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Insert table"
                  title="Insert 3×3 table"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setOpenMenu(null);
                    insertTableWithSize(editor, 3, 3, true);
                  }}
                  className={iconBtnClass(false)}
                >
                  <Table size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Insert image"
                  title="Insert image"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setOpenMenu(null);
                    onInsertImage();
                  }}
                  className={iconBtnClass(false)}
                >
                  <ImageIcon size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Insert divider"
                  title="Insert divider"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setOpenMenu(null);
                    editor.chain().focus().setHorizontalRule().run();
                  }}
                  className={iconBtnClass(false)}
                >
                  <Minus size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Insert formula"
                  title="Insert formula"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setOpenMenu(null);
                    editor.chain().focus().insertInlineMath("").run();
                  }}
                  className={iconBtnClass(false)}
                >
                  <Sigma size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Clear formatting"
                  title="Clear formatting"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleClearFormatting}
                  className={iconBtnClass(false)}
                >
                  <RemoveFormatting size={13} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
