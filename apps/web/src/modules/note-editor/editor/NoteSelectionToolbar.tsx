import {
  Bold,
  Check,
  ChevronDown,
  Code,
  FilePlus2,
  Highlighter,
  Italic,
  Link,
  MessageSquare,
  Palette,
  RemoveFormatting,
  Sigma,
  Strikethrough,
  Subscript,
  Superscript,
  Underline,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  normalizeNoteHexColor,
  type NoteHighlightTone,
  type NoteHighlightValue,
  type NoteTextColorTone,
  type NoteTextColorValue,
} from "../../../entities/note";
import { FloatingRectPortal, cn } from "../../../shared/ui";
import { HIGHLIGHT_SWATCH_COLORS } from "./InlineMarkPopover";
import type { NoteMentionAnchorRect } from "./NoteMentionPopover";

export type SelectionFormatAction =
  | "bold"
  | "italic"
  | "underline"
  | "strike"
  | "code"
  | "superscript"
  | "subscript"
  | "clear"
  | "link";

export type SelectionMarkState = boolean | "mixed";

export type SelectionFormatState = Partial<{
  bold: SelectionMarkState;
  italic: SelectionMarkState;
  underline: SelectionMarkState;
  strike: SelectionMarkState;
  code: SelectionMarkState;
  superscript: SelectionMarkState;
  subscript: SelectionMarkState;
  link: SelectionMarkState;
  inlineMath: SelectionMarkState;
}>;

export type SelectionBlockType =
  | "paragraph"
  | "text"
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "h5"
  | "h6"
  | "bullet"
  | "numbered"
  | "letter"
  | "roman"
  | "task"
  | "toggle"
  | "toggle_h1"
  | "toggle_h2"
  | "toggle_h3"
  | "quote"
  | "callout"
  | "code"
  | "math";

export type SelectionTurnIntoOption = {
  kind: SelectionBlockType;
  label: string;
  shortLabel: string;
};

export const SELECTION_TURN_INTO_OPTIONS: readonly SelectionTurnIntoOption[] = [
  { kind: "paragraph", label: "Paragraph", shortLabel: "Text" },
  { kind: "h1", label: "Heading 1", shortLabel: "H1" },
  { kind: "h2", label: "Heading 2", shortLabel: "H2" },
  { kind: "h3", label: "Heading 3", shortLabel: "H3" },
  { kind: "h4", label: "Heading 4", shortLabel: "H4" },
  { kind: "h5", label: "Heading 5", shortLabel: "H5" },
  { kind: "h6", label: "Heading 6", shortLabel: "H6" },
  { kind: "bullet", label: "Bullet list", shortLabel: "Bullet" },
  { kind: "numbered", label: "Numbered list", shortLabel: "Number" },
  { kind: "letter", label: "Letter list", shortLabel: "a. List" },
  { kind: "roman", label: "Roman list", shortLabel: "i. List" },
  { kind: "task", label: "To-do list", shortLabel: "To-do" },
  { kind: "toggle", label: "Toggle", shortLabel: "Toggle" },
  { kind: "toggle_h1", label: "Toggle H1", shortLabel: "Toggle H1" },
  { kind: "toggle_h2", label: "Toggle H2", shortLabel: "Toggle H2" },
  { kind: "toggle_h3", label: "Toggle H3", shortLabel: "Toggle H3" },
  { kind: "quote", label: "Quote", shortLabel: "Quote" },
  { kind: "callout", label: "Callout", shortLabel: "Callout" },
  { kind: "code", label: "Code block", shortLabel: "Code" },
];

export type NoteSelectionToolbarProps = {
  open: boolean;
  anchorRect: NoteMentionAnchorRect | null;
  formatState?: SelectionFormatState;
  activeBlockType?: SelectionBlockType | "mixed" | null;
  lastHighlightTone?: NoteHighlightValue;
  activeHighlight?: NoteHighlightValue | "mixed" | null;
  activeTextColor?: NoteTextColorValue | "mixed" | null;
  onFormat: (action: SelectionFormatAction) => void;
  onOpenLink?: () => void;
  onHighlightTone: (tone: NoteHighlightValue | null) => void;
  onTextColorTone: (tone: NoteTextColorValue | null) => void;
  onInlineMath?: () => void;
  onTurnInto?: (kind: SelectionBlockType) => void;
  onCreateNoteFromSelection?: () => void;
  extracting?: boolean;
};

const INLINE_MARK_ACTIONS: readonly {
  id: Exclude<SelectionFormatAction, "link" | "clear">;
  label: string;
  shortcut: string;
  Icon: typeof Bold;
}[] = [
  { id: "bold", label: "Bold", shortcut: "Ctrl+B", Icon: Bold },
  { id: "italic", label: "Italic", shortcut: "Ctrl+I", Icon: Italic },
  { id: "underline", label: "Underline", shortcut: "Ctrl+U", Icon: Underline },
  { id: "strike", label: "Strikethrough", shortcut: "Ctrl+Shift+S", Icon: Strikethrough },
  { id: "code", label: "Inline code", shortcut: "Ctrl+E", Icon: Code },
  { id: "superscript", label: "Superscript", shortcut: "Ctrl+.", Icon: Superscript },
  { id: "subscript", label: "Subscript", shortcut: "Ctrl+,", Icon: Subscript },
];

const TEXT_COLOR_CSS_VARS: Readonly<Record<NoteTextColorTone, string>> = {
  muted: "var(--note-tone-muted)",
  red: "var(--note-tone-red)",
  orange: "var(--note-tone-orange)",
  yellow: "var(--note-tone-yellow)",
  green: "var(--note-tone-green)",
  blue: "var(--note-tone-blue)",
  purple: "var(--note-tone-purple)",
};

function toAriaPressed(state: SelectionMarkState | undefined): boolean | "mixed" {
  if (state === "mixed") return "mixed";
  return Boolean(state);
}

function markButtonStateClass(state: SelectionMarkState | undefined): string {
  if (state === true) return "bg-tint text-accent";
  if (state === "mixed") return "bg-tint/60 text-ink";
  return "text-ink hover:bg-tint";
}

function normalizeActiveBlockType(blockType: SelectionBlockType | "mixed" | null | undefined): SelectionBlockType | "mixed" | null {
  if (!blockType) return null;
  if (blockType === "text") return "paragraph";
  return blockType;
}

function MixedIndicator() {
  return (
    <span
      className="pointer-events-none absolute bottom-0.5 left-1/2 h-0.5 w-2.5 -translate-x-1/2 rounded-full bg-accent/75"
      aria-hidden="true"
    />
  );
}

export function NoteSelectionToolbar({
  open,
  anchorRect,
  formatState,
  activeBlockType,
  lastHighlightTone = "yellow",
  activeHighlight = null,
  activeTextColor = null,
  onFormat,
  onOpenLink,
  onHighlightTone,
  onTextColorTone,
  onInlineMath,
  onTurnInto,
  onCreateNoteFromSelection,
  extracting = false,
}: NoteSelectionToolbarProps) {
  const [activePicker, setActivePicker] = useState<"highlight" | "textColor" | "turnInto" | null>(null);

  useEffect(() => {
    if (!open || !anchorRect) {
      setActivePicker(null);
    }
  }, [open, anchorRect]);

  if (!open || !anchorRect) {
    return null;
  }

  const resolvedHighlight: NoteHighlightValue | "mixed" | null = activeHighlight;
  const normalizedBlock = normalizeActiveBlockType(activeBlockType);
  const canTurnInto = Boolean(onTurnInto);
  const turnIntoOptions = SELECTION_TURN_INTO_OPTIONS;

  const activeBlockOption =
    normalizedBlock && normalizedBlock !== "mixed"
      ? turnIntoOptions.find((opt) => opt.kind === normalizedBlock)
      : undefined;
  const turnIntoLabel =
    normalizedBlock === "mixed"
      ? "Mixed"
      : activeBlockOption?.shortLabel ?? "Turn into";

  const createNoteHandler = onCreateNoteFromSelection;
  const linkState = formatState?.link;
  const inlineMathState = formatState?.inlineMath;

  const resolveHighlightBarColor = (val: NoteHighlightValue): string =>
    val.startsWith("#") ? val : HIGHLIGHT_SWATCH_COLORS[val as NoteHighlightTone];

  const highlightBarColor =
    resolvedHighlight && resolvedHighlight !== "mixed"
      ? resolveHighlightBarColor(resolvedHighlight)
      : resolveHighlightBarColor(lastHighlightTone);

  const textColorIndicator =
    activeTextColor && activeTextColor !== "mixed"
      ? activeTextColor.startsWith("#")
        ? activeTextColor
        : TEXT_COLOR_CSS_VARS[activeTextColor as NoteTextColorTone]
      : undefined;

  const handleSelectTurnInto = (option: SelectionTurnIntoOption) => {
    onTurnInto?.(option.kind);
    setActivePicker(null);
  };

  return (
    <FloatingRectPortal
      rect={anchorRect}
      width={canTurnInto ? 516 : 440}
      height={activePicker === "turnInto" ? 216 : activePicker ? 68 : 34}
      gap={6}
      placement="above"
      role="toolbar"
      ariaLabel="Format selection"
      onMouseDown={(event) => event.preventDefault()}
      dataAttr={{ "data-note-selection-toolbar": "" }}
      className="flex flex-col gap-1"
    >
      <div className="flex items-center gap-0.5">
        {canTurnInto && (
          <>
            <button
              type="button"
              aria-label="Turn into"
              aria-expanded={activePicker === "turnInto"}
              data-state={normalizedBlock === "mixed" ? "mixed" : undefined}
              title="Turn into block type"
              className={cn(
                "flex h-6 max-w-[84px] items-center gap-0.5 rounded-md px-1.5 text-xs font-medium text-ink transition-colors duration-75",
                "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
                activePicker === "turnInto" && "bg-tint text-accent",
              )}
              onClick={() => setActivePicker((prev) => (prev === "turnInto" ? null : "turnInto"))}
            >
              <span className="truncate">{turnIntoLabel}</span>
              <ChevronDown size={11} className="shrink-0 text-muted" aria-hidden="true" />
            </button>
            <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
          </>
        )}

        {INLINE_MARK_ACTIONS.map(({ id, label, shortcut, Icon }) => {
          const state = formatState?.[id];
          return (
            <button
              key={id}
              type="button"
              aria-label={label}
              aria-pressed={toAriaPressed(state)}
              data-state={state === "mixed" ? "mixed" : state ? "active" : "inactive"}
              title={`${label} (${shortcut})`}
              className={cn(
                "relative flex h-6 w-7 items-center justify-center rounded-md transition-colors duration-75",
                "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
                markButtonStateClass(state),
              )}
              onClick={() => {
                setActivePicker(null);
                onFormat(id);
              }}
            >
              <Icon size={13} aria-hidden="true" />
              {state === "mixed" && <MixedIndicator />}
            </button>
          );
        })}

        {onInlineMath && (
          <button
            type="button"
            aria-label="Inline math"
            aria-pressed={toAriaPressed(inlineMathState)}
            data-state={inlineMathState === "mixed" ? "mixed" : inlineMathState ? "active" : "inactive"}
            title="Inline math ($)"
            className={cn(
              "relative flex h-6 w-7 items-center justify-center rounded-md transition-colors duration-75",
              "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
              markButtonStateClass(inlineMathState),
            )}
            onClick={() => {
              setActivePicker(null);
              onInlineMath();
            }}
          >
            <Sigma size={13} aria-hidden="true" />
            {inlineMathState === "mixed" && <MixedIndicator />}
          </button>
        )}

        <button
          type="button"
          aria-label="Link"
          aria-pressed={toAriaPressed(linkState)}
          data-state={linkState === "mixed" ? "mixed" : linkState ? "active" : "inactive"}
          title="Link (Ctrl+K)"
          className={cn(
            "relative flex h-6 w-7 items-center justify-center rounded-md transition-colors duration-75",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            markButtonStateClass(linkState),
          )}
          onClick={() => {
            setActivePicker(null);
            if (onOpenLink) {
              onOpenLink();
            } else {
              onFormat("link");
            }
          }}
        >
          <Link size={13} aria-hidden="true" />
          {linkState === "mixed" && <MixedIndicator />}
        </button>

        <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />

        <div className="flex items-center rounded-md">
          <button
            type="button"
            aria-label="Highlight (Ctrl+Shift+H)"
            aria-pressed={resolvedHighlight === "mixed" ? "mixed" : Boolean(resolvedHighlight)}
            data-state={resolvedHighlight === "mixed" ? "mixed" : resolvedHighlight ? "active" : "inactive"}
            title="Highlight (Ctrl+Shift+H)"
            className={cn(
              "relative flex h-6 w-6 flex-col items-center justify-center gap-0.5 rounded-l-md text-ink transition-colors duration-75",
              "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
              resolvedHighlight === "mixed" ? "bg-tint/60" : resolvedHighlight && "bg-tint text-accent",
            )}
            onClick={() => {
              setActivePicker(null);
              onHighlightTone(resolvedHighlight === lastHighlightTone ? null : lastHighlightTone);
            }}
          >
            <Highlighter size={12} aria-hidden="true" />
            <span
              className={cn(
                "h-0.5 w-3.5 rounded-full",
                resolvedHighlight === "mixed" && "opacity-70",
              )}
              style={{ backgroundColor: highlightBarColor }}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            aria-label="Choose highlight color"
            aria-expanded={activePicker === "highlight"}
            title="Choose highlight color"
            className={cn(
              "flex h-6 w-3.5 items-center justify-center rounded-r-md text-muted transition-colors duration-75",
              "hover:bg-tint hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
              activePicker === "highlight" && "bg-tint text-ink",
            )}
            onClick={() => setActivePicker((prev) => (prev === "highlight" ? null : "highlight"))}
          >
            <ChevronDown size={10} aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          aria-label="Text color"
          aria-expanded={activePicker === "textColor"}
          aria-pressed={activeTextColor === "mixed" ? "mixed" : Boolean(activeTextColor)}
          data-state={activeTextColor === "mixed" ? "mixed" : activeTextColor ? "active" : "inactive"}
          title="Text color"
          className={cn(
            "relative flex h-6 w-7 flex-col items-center justify-center gap-0.5 rounded-md text-ink transition-colors duration-75",
            "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            (activePicker === "textColor" || (activeTextColor && activeTextColor !== "mixed")) && "bg-tint",
            activeTextColor === "mixed" && "bg-tint/60",
          )}
          onClick={() => setActivePicker((prev) => (prev === "textColor" ? null : "textColor"))}
        >
          <Palette size={12} aria-hidden="true" />
          {textColorIndicator ? (
            <span
              className="h-0.5 w-3.5 rounded-full"
              style={{ backgroundColor: textColorIndicator }}
              aria-hidden="true"
            />
          ) : activeTextColor === "mixed" ? (
            <MixedIndicator />
          ) : null}
        </button>

        <button
          type="button"
          aria-label="Clear formatting"
          title="Clear formatting"
          className={cn(
            "flex h-6 w-7 items-center justify-center rounded-md text-ink transition-colors duration-75",
            "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
          )}
          onClick={() => {
            setActivePicker(null);
            onFormat("clear");
          }}
        >
          <RemoveFormatting size={13} aria-hidden="true" />
        </button>

        {createNoteHandler && (
          <>
            <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
            <button
              type="button"
              aria-label="Create note from selection"
              title="Create note from selection"
              disabled={extracting}
              className={cn(
                "flex h-6 w-7 items-center justify-center rounded-md text-ink transition-colors duration-75 disabled:opacity-50",
                "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
              )}
              onClick={() => {
                setActivePicker(null);
                createNoteHandler();
              }}
            >
              <FilePlus2 size={13} aria-hidden="true" />
            </button>
          </>
        )}

        {!createNoteHandler && (
          <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
        )}
        <button
          type="button"
          aria-label="Ask AI about selection"
          title="Ask AI about selection"
          className={cn(
            "flex h-6 w-7 items-center justify-center rounded-md text-ink transition-colors duration-75",
            "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
          )}
          onClick={() => {
            const quote = typeof window !== "undefined"
              ? window.getSelection()?.toString().trim() ?? ""
              : "";
            setActivePicker(null);
            if (!quote || typeof window === "undefined") return;
            window.dispatchEvent(
              new CustomEvent("notespace:ask-ai", {
                detail: { quote },
              }),
            );
          }}
        >
          <MessageSquare size={13} aria-hidden="true" />
        </button>
      </div>

      {activePicker === "turnInto" && canTurnInto && (
        <div
          role="menu"
          aria-label="Turn block into"
          className="grid max-h-[172px] grid-cols-3 gap-0.5 overflow-y-auto overscroll-contain border-t border-line pt-1 no-scrollbar"
        >
          {turnIntoOptions.map((opt) => {
            const isActive =
              normalizedBlock !== null &&
              normalizedBlock !== "mixed" &&
              opt.kind === normalizedBlock;
            return (
              <button
                key={opt.kind}
                type="button"
                role="menuitem"
                aria-checked={isActive}
                className={cn(
                  "flex items-center justify-between gap-1 rounded px-1.5 py-1 text-left text-2xs font-medium transition-colors",
                  isActive ? "bg-tint text-accent" : "text-ink hover:bg-tint",
                )}
                onClick={() => handleSelectTurnInto(opt)}
              >
                <span className="truncate">{opt.label}</span>
                {isActive && <Check size={10} className="shrink-0 text-accent" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}

      {activePicker === "highlight" && (
        <div
          role="group"
          aria-label="Highlight tones"
          className="flex items-center justify-between gap-1 border-t border-line pt-1"
        >
          <div className="flex items-center gap-1">
            {NOTE_HIGHLIGHT_TONES.map((tone) => {
              const isActive = resolvedHighlight === tone;
              return (
                <button
                  key={tone}
                  type="button"
                  aria-label={`Highlight ${tone}`}
                  aria-pressed={isActive}
                  title={`Highlight ${tone}`}
                  className={cn(
                    "h-4 w-4 rounded-full border border-line transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
                    isActive && "ring-2 ring-accent",
                  )}
                  style={{ backgroundColor: HIGHLIGHT_SWATCH_COLORS[tone] }}
                  onClick={() => {
                    onHighlightTone(tone);
                    setActivePicker(null);
                  }}
                />
              );
            })}
            <input
              type="color"
              aria-label="Custom highlight color"
              title="Custom highlight color"
              value={resolvedHighlight && resolvedHighlight !== "mixed" && resolvedHighlight.startsWith("#") ? resolvedHighlight : "#fae588"}
              onMouseDown={(event) => event.stopPropagation()}
              onChange={(event) => {
                const hex = normalizeNoteHexColor(event.target.value);
                if (hex) onHighlightTone(hex);
              }}
              className="h-4 w-5 cursor-pointer rounded border border-line bg-transparent p-0"
            />
          </div>
          <button
            type="button"
            aria-label="Clear highlight"
            className="rounded px-1.5 py-0.5 text-2xs font-medium text-muted transition-colors hover:bg-tint hover:text-ink"
            onClick={() => {
              onHighlightTone(null);
              setActivePicker(null);
            }}
          >
            None
          </button>
        </div>
      )}

      {activePicker === "textColor" && (
        <div
          role="group"
          aria-label="Text colors"
          className="flex items-center justify-between gap-1 border-t border-line pt-1"
        >
          <div className="flex items-center gap-1">
            {NOTE_TEXT_COLOR_TONES.map((tone) => {
              const isActive = activeTextColor === tone;
              return (
                <button
                  key={tone}
                  type="button"
                  aria-label={`Text color ${tone}`}
                  aria-pressed={isActive}
                  title={`Text color ${tone}`}
                  className={cn(
                    "flex h-5 w-5 items-center justify-center rounded border border-line bg-canvas text-xs font-semibold transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
                    isActive && "ring-2 ring-accent",
                  )}
                  style={{ color: TEXT_COLOR_CSS_VARS[tone] }}
                  onClick={() => {
                    onTextColorTone(tone);
                    setActivePicker(null);
                  }}
                >
                  A
                </button>
              );
            })}
            <input
              type="color"
              aria-label="Custom text color"
              title="Custom text color"
              value={activeTextColor && activeTextColor !== "mixed" && activeTextColor.startsWith("#") ? activeTextColor : "#1b5bd8"}
              onMouseDown={(event) => event.stopPropagation()}
              onChange={(event) => {
                const hex = normalizeNoteHexColor(event.target.value);
                if (hex) onTextColorTone(hex);
              }}
              className="h-5 w-6 cursor-pointer rounded border border-line bg-transparent p-0"
            />
          </div>
          <button
            type="button"
            aria-label="Default text color"
            className="rounded px-1.5 py-0.5 text-2xs font-medium text-muted transition-colors hover:bg-tint hover:text-ink"
            onClick={() => {
              onTextColorTone(null);
              setActivePicker(null);
            }}
          >
            Default
          </button>
        </div>
      )}
    </FloatingRectPortal>
  );
}
