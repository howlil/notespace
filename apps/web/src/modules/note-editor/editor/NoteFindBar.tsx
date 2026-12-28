import { ChevronDown, ChevronUp, Replace, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { cn } from "../../../shared/ui";

export type NoteFindBarProps = {
  open: boolean;
  showReplace: boolean;
  focusSignal: number;
  query: string;
  replaceQuery: string;
  caseSensitive: boolean;
  matchCount: number;
  activeIndex: number;
  onQueryChange: (query: string) => void;
  onReplaceQueryChange: (query: string) => void;
  onToggleCaseSensitive: () => void;
  onToggleReplace: () => void;
  onNext: () => void;
  onPrev: () => void;
  onReplace: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
};

export function NoteFindBar({
  open,
  showReplace,
  focusSignal,
  query,
  replaceQuery,
  caseSensitive,
  matchCount,
  activeIndex,
  onQueryChange,
  onReplaceQueryChange,
  onToggleCaseSensitive,
  onToggleReplace,
  onNext,
  onPrev,
  onReplace,
  onReplaceAll,
  onClose,
}: NoteFindBarProps) {
  const findInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, focusSignal]);

  if (!open) return null;

  const counterText = matchCount > 0 ? `${activeIndex + 1} / ${matchCount}` : "0 / 0";

  return (
    <div
      role="search"
      aria-label="Find and replace in note"
      data-note-find-bar=""
      className="absolute right-2 top-2 z-[var(--z-sticky)] flex w-[308px] flex-col gap-1.5 rounded-lg border border-line bg-surface p-2"
      onMouseDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label={showReplace ? "Hide replace" : "Show replace"}
          aria-expanded={showReplace}
          title={showReplace ? "Hide replace" : "Show replace"}
          className={cn(
            "flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors",
            "hover:bg-tint hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
            showReplace && "bg-tint text-ink",
          )}
          onClick={onToggleReplace}
        >
          <Replace size={12} aria-hidden="true" />
        </button>
        <input
          ref={findInputRef}
          type="text"
          value={query}
          placeholder="Find…"
          aria-label="Find text"
          className="h-6 min-w-0 flex-1 rounded-md border border-line bg-canvas px-2 text-xs text-ink placeholder:text-muted focus:border-accent focus-visible:outline-2 focus-visible:outline-accent"
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onClose();
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (event.shiftKey) onPrev();
              else onNext();
            }
          }}
        />
        <span className="shrink-0 px-1 text-2xs tabular-nums text-muted" aria-live="polite">
          {counterText}
        </span>
        <button
          type="button"
          aria-label="Match case"
          aria-pressed={caseSensitive}
          title="Match case"
          className={cn(
            "flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-2xs font-semibold transition-colors",
            caseSensitive ? "bg-tint text-accent" : "text-muted hover:bg-tint hover:text-ink",
          )}
          onClick={onToggleCaseSensitive}
        >
          Aa
        </button>
        <button
          type="button"
          aria-label="Previous match"
          title="Previous match (Shift+Enter)"
          disabled={matchCount === 0}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink disabled:opacity-50"
          onClick={onPrev}
        >
          <ChevronUp size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="Next match"
          title="Next match (Enter)"
          disabled={matchCount === 0}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink disabled:opacity-50"
          onClick={onNext}
        >
          <ChevronDown size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="Close find bar"
          title="Close (Escape)"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
          onClick={onClose}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>

      {showReplace && (
        <div className="flex items-center gap-1 pl-7">
          <input
            type="text"
            value={replaceQuery}
            placeholder="Replace with…"
            aria-label="Replace text"
            className="h-6 min-w-0 flex-1 rounded-md border border-line bg-canvas px-2 text-xs text-ink placeholder:text-muted focus:border-accent focus-visible:outline-2 focus-visible:outline-accent"
            onChange={(event) => onReplaceQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onClose();
              } else if (event.key === "Enter") {
                event.preventDefault();
                onReplace();
              }
            }}
          />
          <button
            type="button"
            disabled={matchCount === 0}
            className="h-6 shrink-0 rounded-md border border-line bg-canvas px-2 text-2xs font-medium text-ink transition-colors hover:bg-tint disabled:opacity-50"
            onClick={onReplace}
          >
            Replace
          </button>
          <button
            type="button"
            disabled={matchCount === 0}
            className="h-6 shrink-0 rounded-md border border-line bg-canvas px-2 text-2xs font-medium text-ink transition-colors hover:bg-tint disabled:opacity-50"
            onClick={onReplaceAll}
          >
            All
          </button>
        </div>
      )}
    </div>
  );
}
