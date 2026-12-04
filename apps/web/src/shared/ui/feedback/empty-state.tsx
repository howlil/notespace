import type { ReactNode } from "react";
import { cn } from "../class-names";

export function EmptyState({
  message,
  title,
  icon,
  action,
  compact = false,
  className,
}: {
  message: string;
  title?: string;
  icon?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        compact
          ? "rounded-md border border-line bg-canvas px-3 py-4 text-center text-xs text-muted"
          : "flex flex-col items-center justify-center gap-2 rounded-lg border border-line bg-surface px-6 py-12 text-center",
        className,
      )}
    >
      {icon && (
        <div className={cn("flex items-center justify-center text-muted", compact ? "mb-1" : "mb-1")}>
          {icon}
        </div>
      )}
      {title && (
        <p className={cn("font-medium text-ink", compact ? "text-xs" : "text-sm")}>
          {title}
        </p>
      )}
      <p className={cn("text-muted", compact ? "text-xs" : "max-w-sm text-xs")}>
        {message}
      </p>
      {action && (
        <div className={cn("flex items-center justify-center", compact ? "mt-2" : "mt-3")}>
          {action}
        </div>
      )}
    </div>
  );
}
