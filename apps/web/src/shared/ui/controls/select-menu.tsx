import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "../class-names";
import { AnchoredPopover } from "../overlays/anchored-popover";

export type SelectMenuOption = {
  value: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  group?: string;
};

type SelectMenuSize = "xs" | "sm" | "md";

const triggerSizes: Record<SelectMenuSize, string> = {
  xs: "h-6 rounded-md px-2 text-xs gap-1",
  sm: "h-7 rounded-md px-2.5 text-xs gap-1.5",
  md: "h-8 rounded-md px-2.5 text-sm gap-1.5",
};

const iconTriggerSizes: Record<SelectMenuSize, string> = {
  xs: "size-6 rounded-md p-0 justify-center",
  sm: "size-7 rounded-md p-0 justify-center",
  md: "size-8 rounded-md p-0 justify-center",
};

export function SelectMenu({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
  prefix,
  size = "md",
  disabled = false,
  iconOnly = false,
  triggerIcon,
  title,
  active = false,
  horizontalAlignment = "start",
  className,
  menuWidth = 200,
}: {
  value: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<SelectMenuOption>;
  "aria-label": string;
  prefix?: string;
  size?: SelectMenuSize;
  disabled?: boolean;
  iconOnly?: boolean;
  triggerIcon?: ReactNode;
  title?: string;
  active?: boolean;
  horizontalAlignment?: "start" | "end";
  className?: string;
  menuWidth?: number;
}) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();

  const selectedIndex = options.findIndex((option) => option.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : options[0];
  const hasDescriptions = options.some((option) => Boolean(option.description));
  const estimatedHeight = Math.min(320, options.length * (hasDescriptions ? 48 : 32) + 12);

  useEffect(() => {
    if (!open) return;
    const initialIndex = selectedIndex >= 0 ? selectedIndex : 0;
    setHighlightedIndex(initialIndex);
    const frame = requestAnimationFrame(() => {
      optionRefs.current[initialIndex]?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, selectedIndex]);

  function closeMenu(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }

  function selectOption(optionValue: string) {
    if (optionValue !== value) {
      onChange(optionValue);
    }
    closeMenu(true);
  }

  function moveHighlight(delta: number) {
    if (options.length === 0) return;
    const nextIndex = (highlightedIndex + delta + options.length) % options.length;
    setHighlightedIndex(nextIndex);
    optionRefs.current[nextIndex]?.focus();
  }

  function handleMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveHighlight(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveHighlight(-1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setHighlightedIndex(0);
      optionRefs.current[0]?.focus();
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      const last = options.length - 1;
      setHighlightedIndex(last);
      optionRefs.current[last]?.focus();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      const target = options[highlightedIndex];
      if (target) {
        event.preventDefault();
        selectOption(target.value);
      }
    }
  }

  function handleTriggerKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled || options.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled || options.length === 0}
        aria-label={ariaLabel}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={handleTriggerKeyDown}
        className={cn(
          "inline-flex items-center border border-line bg-surface font-medium text-ink transition-[color,background-color,border-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-accent/60 hover:bg-tint/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50",
          iconOnly ? iconTriggerSizes[size] : cn("justify-between", triggerSizes[size]),
          (open || active) && "border-accent/60 bg-tint text-accent",
          className,
        )}
      >
        {iconOnly ? (
          <span className="flex items-center justify-center" aria-hidden="true">
            {triggerIcon ?? selectedOption?.icon ?? null}
          </span>
        ) : (
          <>
            <span className="flex min-w-0 items-center gap-1 truncate">
              {prefix && <span className="shrink-0 text-muted">{prefix}</span>}
              <span className="truncate">{selectedOption?.label ?? ""}</span>
            </span>
            <ChevronDown
              size={13}
              aria-hidden="true"
              className={cn(
                "shrink-0 text-muted transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
                open && "rotate-180 text-ink",
              )}
            />
          </>
        )}
      </button>

      <AnchoredPopover
        id={menuId}
        open={open}
        anchorRef={triggerRef}
        onClose={() => closeMenu(false)}
        width={menuWidth}
        height={estimatedHeight}
        preferredAxis="vertical"
        horizontalAlignment={horizontalAlignment}
        role="menu"
        aria-label={ariaLabel}
        className="max-h-[min(320px,calc(100dvh-16px))] rounded-lg p-1"
      >
        <div className="grid gap-0.5" style={{ width: menuWidth - 10 }} onKeyDown={handleMenuKeyDown}>
          {options.map((option, index) => {
            const isSelected = option.value === value;
            const isHighlighted = index === highlightedIndex;
            const prevGroup = index > 0 ? options[index - 1]?.group : undefined;
            const showGroupHeader = Boolean(option.group && option.group !== prevGroup);
            return (
              <div key={option.value} className="contents">
                {showGroupHeader && (
                  <div
                    role="presentation"
                    className={cn(
                      "px-2 pt-1.5 pb-0.5 text-2xs font-semibold uppercase tracking-wide text-muted",
                      index > 0 && "mt-1 border-t border-line/70",
                    )}
                  >
                    {option.group}
                  </div>
                )}
                <button
                  ref={(node) => {
                    optionRefs.current[index] = node;
                  }}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  tabIndex={isHighlighted ? 0 : -1}
                  onMouseEnter={() => setHighlightedIndex(index)}
                  onClick={() => selectOption(option.value)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-accent",
                    isSelected
                      ? "bg-tint text-accent"
                      : isHighlighted
                        ? "bg-tint/70 text-ink"
                        : "text-ink hover:bg-tint/70",
                  )}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    {option.icon && <span className="shrink-0 text-muted">{option.icon}</span>}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{option.label}</span>
                      {option.description && (
                        <span className="mt-0.5 block truncate text-xs text-muted">{option.description}</span>
                      )}
                    </span>
                  </span>
                  <Check
                    size={14}
                    strokeWidth={2}
                    aria-hidden="true"
                    className={cn("shrink-0 text-accent transition-opacity", isSelected ? "opacity-100" : "opacity-0")}
                  />
                </button>
              </div>
            );
          })}
        </div>
      </AnchoredPopover>
    </>
  );
}
