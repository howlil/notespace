import {
  Bold,
  Code,
  FilePlus2,
  Highlighter,
  Italic,
  Link,
  Palette,
  Strikethrough,
  Underline,
} from "lucide-react";
import { useState } from "react";
import {
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  type NoteHighlightTone,
  type NoteTextColorTone,
} from "../../entities/note";
import { FloatingRectPortal, cn } from "../../shared/ui";
import type { NoteMentionAnchorRect } from "./NoteMentionPopover";

export type SelectionFormatAction =
  | "bold"
  | "italic"
  | "underline"
  | "strike"
  | "code"
  | "link";

export type NoteSelectionToolbarProps = {
  open: boolean;
  anchorRect: NoteMentionAnchorRect | null;
  onFormat: (action: SelectionFormatAction) => void;
  onHighlightTone: (tone: NoteHighlightTone | null) => void;
  onTextColorTone: (tone: NoteTextColorTone | null) => void;
  onExtractToCard?: () => void;
  extracting?: boolean;
};

const ACTIONS: readonly {
  id: SelectionFormatAction;
  label: string;
  Icon: typeof Bold;
}[] = [
  { id: "bold", label: "Bold", Icon: Bold },
  { id: "italic", label: "Italic", Icon: Italic },
  { id: "underline", label: "Underline", Icon: Underline },
  { id: "strike", label: "Strikethrough", Icon: Strikethrough },
  { id: "code", label: "Inline code", Icon: Code },
  { id: "link", label: "Link", Icon: Link },
];

const HIGHLIGHT_SWATCH_COLORS: Readonly<Record<NoteHighlightTone, string>> = {
  yellow: "#fae588",
  green: "#b4e8bc",
  blue: "#b5d8fc",
  pink: "#f8c4d4",
  purple: "#e0c6fa",
  orange: "#fbd2a2",
};

const TEXT_COLOR_CSS_VARS: Readonly<Record<NoteTextColorTone, string>> = {
  muted: "var(--note-tone-muted)",
  red: "var(--note-tone-red)",
  orange: "var(--note-tone-orange)",
  yellow: "var(--note-tone-yellow)",
  green: "var(--note-tone-green)",
  blue: "var(--note-tone-blue)",
  purple: "var(--note-tone-purple)",
};

export function NoteSelectionToolbar({
  open,
  anchorRect,
  onFormat,
  onHighlightTone,
  onTextColorTone,
  onExtractToCard,
  extracting = false,
}: NoteSelectionToolbarProps) {
  const [activePicker, setActivePicker] = useState<"highlight" | "textColor" | null>(null);

  if (!open || !anchorRect) {
    return null;
  }

  return (
    <FloatingRectPortal
      rect={anchorRect}
      width={276}
      height={activePicker ? 68 : 34}
      gap={6}
      placement="above"
      role="toolbar"
      ariaLabel="Format selection"
      dataAttr={{ "data-note-selection-toolbar": "" }}
      className="flex flex-col gap-1"
    >
      <div className="flex items-center gap-0.5">
        {ACTIONS.slice(0, 5).map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            aria-label={label}
            title={label}
            className={cn(
              "flex h-6 w-7 items-center justify-center rounded-md text-ink transition-colors duration-75",
              "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            )}
            onClick={() => {
              setActivePicker(null);
              onFormat(id);
            }}
          >
            <Icon size={13} aria-hidden="true" />
          </button>
        ))}

        <button
          type="button"
          aria-label="Highlight color"
          aria-expanded={activePicker === "highlight"}
          title="Highlight color"
          className={cn(
            "flex h-6 w-7 items-center justify-center rounded-md text-ink transition-colors duration-75",
            "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            activePicker === "highlight" && "bg-tint",
          )}
          onClick={() => setActivePicker((prev) => (prev === "highlight" ? null : "highlight"))}
        >
          <Highlighter size={13} aria-hidden="true" />
        </button>

        <button
          type="button"
          aria-label="Text color"
          aria-expanded={activePicker === "textColor"}
          title="Text color"
          className={cn(
            "flex h-6 w-7 items-center justify-center rounded-md text-ink transition-colors duration-75",
            "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            activePicker === "textColor" && "bg-tint",
          )}
          onClick={() => setActivePicker((prev) => (prev === "textColor" ? null : "textColor"))}
        >
          <Palette size={13} aria-hidden="true" />
        </button>

        <button
          type="button"
          aria-label="Link"
          title="Link"
          className={cn(
            "flex h-6 w-7 items-center justify-center rounded-md text-ink transition-colors duration-75",
            "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
          )}
          onClick={() => {
            setActivePicker(null);
            onFormat("link");
          }}
        >
          <Link size={13} aria-hidden="true" />
        </button>

        {onExtractToCard && (
          <button
            type="button"
            aria-label="Extract to new card"
            title="Extract selection to new card"
            disabled={extracting}
            className={cn(
              "flex h-6 w-7 items-center justify-center rounded-md text-ink transition-colors duration-75 disabled:opacity-50",
              "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            )}
            onClick={() => {
              setActivePicker(null);
              onExtractToCard();
            }}
          >
            <FilePlus2 size={13} aria-hidden="true" />
          </button>
        )}
      </div>

      {activePicker === "highlight" && (
        <div
          role="group"
          aria-label="Highlight tones"
          className="flex items-center justify-between gap-1 border-t border-line pt-1"
        >
          <div className="flex items-center gap-1">
            {NOTE_HIGHLIGHT_TONES.map((tone) => (
              <button
                key={tone}
                type="button"
                aria-label={`Highlight ${tone}`}
                title={`Highlight ${tone}`}
                className="h-4 w-4 rounded-full border border-line transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                style={{ backgroundColor: HIGHLIGHT_SWATCH_COLORS[tone] }}
                onClick={() => {
                  onHighlightTone(tone);
                  setActivePicker(null);
                }}
              />
            ))}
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
            {NOTE_TEXT_COLOR_TONES.map((tone) => (
              <button
                key={tone}
                type="button"
                aria-label={`Text color ${tone}`}
                title={`Text color ${tone}`}
                className="flex h-5 w-5 items-center justify-center rounded border border-line bg-canvas text-xs font-semibold transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                style={{ color: TEXT_COLOR_CSS_VARS[tone] }}
                onClick={() => {
                  onTextColorTone(tone);
                  setActivePicker(null);
                }}
              >
                A
              </button>
            ))}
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
