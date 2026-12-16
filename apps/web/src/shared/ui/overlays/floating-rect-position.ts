export type FloatingAnchorRect = {
  top: number;
  left: number;
  bottom: number;
};

export function computeFloatingRectPosition(
  rect: FloatingAnchorRect,
  options: {
    width: number;
    height: number;
    placement?: "below" | "above";
    gap?: number;
    margin?: number;
    minSpaceBelow?: number;
  },
): { top: number; left: number } {
  const {
    width,
    height,
    placement = "below",
    gap = 6,
    margin = 8,
    minSpaceBelow = height + gap,
  } = options;

  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1280;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 800;

  const left = Math.min(Math.max(margin, rect.left), Math.max(margin, viewportWidth - width - margin));
  const spaceBelow = viewportHeight - rect.bottom - margin;
  const spaceAbove = rect.top - margin;

  let top: number;
  if (placement === "above") {
    top = spaceAbove >= height + gap
      ? rect.top - height - gap
      : Math.min(viewportHeight - height - margin, rect.bottom + gap);
  } else {
    top = spaceBelow >= minSpaceBelow || spaceBelow >= rect.top
      ? rect.bottom + gap
      : Math.max(margin, rect.top - height - gap);
  }

  return { top, left };
}
