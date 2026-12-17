import type { MouseEventHandler, ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "../class-names";
import { computeFloatingRectPosition, type FloatingAnchorRect } from "./floating-rect-position";

export { computeFloatingRectPosition, type FloatingAnchorRect };

export function FloatingRectPortal({
  rect,
  width,
  height,
  placement,
  gap,
  margin,
  minSpaceBelow,
  className,
  role,
  ariaLabel,
  onMouseDown = (event) => event.preventDefault(),
  dataAttr,
  children,
}: {
  rect: FloatingAnchorRect;
  width: number;
  height: number;
  placement?: "below" | "above";
  gap?: number;
  margin?: number;
  minSpaceBelow?: number;
  className?: string;
  role?: string;
  ariaLabel?: string;
  onMouseDown?: MouseEventHandler<HTMLDivElement>;
  dataAttr?: Record<string, string | boolean | undefined>;
  children: ReactNode;
}) {
  if (typeof document === "undefined") return null;

  const pos = computeFloatingRectPosition(rect, {
    width,
    height,
    placement,
    gap,
    margin,
    minSpaceBelow,
  });

  return createPortal(
    <div
      role={role}
      aria-label={ariaLabel}
      className={cn(
        "fixed z-[var(--z-popover)] animate-float-in rounded-lg border border-line bg-surface p-1 text-ink",
        className,
      )}
      style={{ top: pos.top, left: pos.left }}
      onMouseDown={onMouseDown}
      {...dataAttr}
    >
      {children}
    </div>,
    document.body,
  );
}
