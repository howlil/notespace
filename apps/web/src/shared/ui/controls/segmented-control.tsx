import { motion, useReducedMotion } from "motion/react";
import { useId, type ReactNode } from "react";
import { cn } from "../class-names";

export type SegmentedOption<T extends string> = {
  value: T;
  label: string;
  icon?: ReactNode;
  title?: string;
};

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  variant = "pills",
  disabled = false,
  className,
  "aria-label": ariaLabel,
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  variant?: "pills" | "tabs" | "buttons";
  disabled?: boolean;
  className?: string;
  "aria-label": string;
}) {
  const indicatorId = useId();
  const reducedMotion = useReducedMotion();

  return (
    <div
      role={variant === "tabs" ? "tablist" : "group"}
      aria-label={ariaLabel}
      className={cn(
        variant === "buttons"
          ? "grid gap-1"
          : variant === "tabs"
            ? "inline-flex h-7 items-center gap-0.5 rounded-md border border-line bg-sidebar/70 p-0.5"
            : "inline-flex h-7 items-center gap-0.5 rounded-md border border-line bg-sidebar/70 p-0.5",
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        const roleProps = variant === "tabs"
          ? { role: "tab" as const, "aria-selected": active }
          : { "aria-pressed": active };

        return (
          <button
            key={option.value}
            type="button"
            disabled={disabled}
            title={option.title}
            {...roleProps}
            onClick={() => onChange(option.value)}
            className={cn(
              "relative inline-flex items-center justify-center gap-1 font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50",
              variant === "pills" && "h-full rounded px-2 text-xs",
              variant === "tabs" && "h-full shrink-0 rounded px-2 text-xs",
              variant === "buttons" && "h-7 rounded-md border px-2 text-xs",
              active
                ? variant === "buttons"
                  ? "border-accent bg-tint text-accent"
                  : "text-ink"
                : variant === "buttons"
                  ? "border-line bg-canvas text-ink hover:bg-tint hover:text-accent"
                  : "text-muted hover:text-ink",
            )}
          >
            {active && variant !== "buttons" && (
              <motion.span
                layoutId={indicatorId}
                aria-hidden="true"
                transition={reducedMotion ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 38 }}
                className={cn(
                  "pointer-events-none absolute inset-0 bg-surface ring-1 ring-inset ring-line/70",
                  variant === "pills" ? "rounded" : "rounded",
                )}
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1">
              {option.icon}
              <span>{option.label}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
