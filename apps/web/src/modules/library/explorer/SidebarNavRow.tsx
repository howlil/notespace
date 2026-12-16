import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../../shared/ui";

export type SidebarNavRowProps = HTMLAttributes<HTMLDivElement> & {
  active?: boolean;
  dropTarget?: boolean;
  dragging?: boolean;
  disabled?: boolean;
  trailing?: ReactNode;
  children: ReactNode;
};

/**
 * Shared compact navigation row for app shortcuts, tab folders, pinned tabs, and normal tabs.
 * Uses Notespace semantic tokens (32px height, 6px radius, flat surfaces, 13px nav label).
 */
export function SidebarNavRow({
  active = false,
  dropTarget = false,
  dragging = false,
  disabled = false,
  trailing,
  className,
  children,
  ...rest
}: SidebarNavRowProps) {
  return (
    <div
      data-active={active ? "true" : undefined}
      data-dragging={dragging ? "true" : undefined}
      data-drop-target={dropTarget ? "true" : undefined}
      className={cn(
        "group/row relative flex h-8 min-w-0 items-center gap-1.5 rounded-md px-2 text-nav transition-[background-color,color,opacity] duration-150",
        active
          ? "bg-surface font-medium text-ink ring-1 ring-inset ring-line/60"
          : "text-ink/85 hover:bg-ink/[0.05] hover:text-ink",
        dropTarget && "bg-tint/60 ring-1 ring-accent",
        dragging && "opacity-45",
        disabled && "pointer-events-none opacity-45",
        className,
      )}
      {...rest}
    >
      {children}
      {trailing}
    </div>
  );
}
