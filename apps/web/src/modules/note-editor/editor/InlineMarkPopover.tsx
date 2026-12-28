import { Eraser, FilePlus2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { NOTE_HIGHLIGHT_TONES, type NoteHighlightTone } from "../../../entities/note";
import { FloatingRectPortal, cn, type FloatingAnchorRect } from "../../../shared/ui";

export const HIGHLIGHT_SWATCH_COLORS: Readonly<Record<NoteHighlightTone, string>> = {
  yellow: "#fae588",
  red: "#fca5a5",
  orange: "#fbd2a2",
  green: "#b4e8bc",
  blue: "#b5d8fc",
  purple: "#e0c6fa",
  pink: "#f8c4d4",
};

export type InlineMarkPopoverProps = {
  open: boolean;
  anchorRect: FloatingAnchorRect | null;
  activeTone: string | null;
  onSelectTone: (tone: NoteHighlightTone) => void;
  onRemove: () => void;
  onExtractToCard?: () => void;
  extracting?: boolean;
  onClose: () => void;
};

export function InlineMarkPopover({
  open,
  anchorRect,
  activeTone,
  onSelectTone,
  onRemove,
  onExtractToCard,
  extracting = false,
  onClose,
}: InlineMarkPopoverProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !anchorRect) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && containerRef.current?.contains(target)) return;
      onClose();
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [anchorRect, onClose, open]);

  if (!open || !anchorRect) {
    return null;
  }

  return (
    <FloatingRectPortal
      rect={anchorRect}
      width={onExtractToCard ? 226 : 196}
      height={34}
      placement="above"
      gap={6}
      role="toolbar"
      ariaLabel="Highlight actions"
      dataAttr={{ "data-inline-mark-popover": "" }}
      className="flex items-center"
    >
      <div
        ref={containerRef}
        className="flex items-center gap-1"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div role="group" aria-label="Highlight tones" className="flex items-center gap-1 px-0.5">
          {NOTE_HIGHLIGHT_TONES.map((tone) => {
            const isActive = activeTone === tone;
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
                onClick={() => onSelectTone(tone)}
              />
            );
          })}
        </div>

        <span className="h-3.5 w-px bg-line" aria-hidden="true" />

        <button
          type="button"
          aria-label="Remove highlight"
          title="Remove highlight"
          className="flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors duration-75 hover:bg-tint hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          onClick={onRemove}
        >
          <Eraser size={13} aria-hidden="true" />
        </button>

        {onExtractToCard && (
          <button
            type="button"
            aria-label="Extract highlight to new card"
            title="Extract highlight to new card"
            disabled={extracting}
            className="flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors duration-75 hover:bg-tint hover:text-ink disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            onClick={onExtractToCard}
          >
            <FilePlus2 size={13} aria-hidden="true" />
          </button>
        )}
      </div>
    </FloatingRectPortal>
  );
}
