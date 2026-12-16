import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

interface PanelPosition {
  top: number;
  left: number;
  vertical: "above" | "below";
  horizontal: "left" | "right";
  placement: "above" | "below" | "left" | "right";
}

interface AnchoredPanelOptions {
  preferredAxis?: "vertical" | "horizontal" | "rail";
  horizontalAlignment?: "start" | "end";
}

const viewportGap = 8;
const anchorGap = 8;
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function useAnchoredPanelPosition(
  anchorRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  open: boolean,
  fallbackWidth: number,
  fallbackHeight: number,
  options: AnchoredPanelOptions = {},
) {
  const [position, setPosition] = useState<PanelPosition | null>(null);

  const updatePosition = useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor || typeof window === "undefined") return;

    const anchorBounds = anchor.getBoundingClientRect();
    const measuredPanel = panelRef.current;
    const width = measuredPanel?.offsetWidth || fallbackWidth;
    const height = measuredPanel?.offsetHeight || fallbackHeight;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const rightSpace = viewportWidth - anchorBounds.right - anchorGap - viewportGap;
    const leftSpace = anchorBounds.left - anchorGap - viewportGap;
    const belowSpace = viewportHeight - anchorBounds.bottom - anchorGap - viewportGap;
    const aboveSpace = anchorBounds.top - anchorGap - viewportGap;
    const canOpenLeft = leftSpace >= width;
    const canOpenRight = rightSpace >= width;
    if (options.preferredAxis === "rail") {
      const rail = anchor.closest<HTMLElement>('[aria-label="Canvas tools"]')?.getBoundingClientRect();
      const railIsHorizontal = rail ? rail.width > rail.height : false;
      if (rail && !railIsHorizontal) {
        const left = Math.min(Math.max(viewportGap, rail.right + anchorGap), Math.max(viewportGap, viewportWidth - width - viewportGap));
        const top = Math.min(Math.max(viewportGap, rail.top), Math.max(viewportGap, viewportHeight - height - viewportGap));
        setPosition({ top, left, vertical: "below", horizontal: "right", placement: "right" });
        return;
      }
    }
    const useHorizontalPlacement = options.preferredAxis === "horizontal" && (canOpenLeft || canOpenRight);
    if (useHorizontalPlacement) {
      const openLeft = canOpenLeft || !canOpenRight;
      const preferredTop = anchorBounds.top + (anchorBounds.height - height) / 2;
      const preferredLeft = openLeft
        ? anchorBounds.left - width - anchorGap
        : anchorBounds.right + anchorGap;
      setPosition({
        top: Math.min(Math.max(viewportGap, preferredTop), Math.max(viewportGap, viewportHeight - height - viewportGap)),
        left: Math.min(Math.max(viewportGap, preferredLeft), Math.max(viewportGap, viewportWidth - width - viewportGap)),
        vertical: "below",
        horizontal: openLeft ? "left" : "right",
        placement: openLeft ? "left" : "right",
      });
      return;
    }

    const openAbove = belowSpace < height && aboveSpace > belowSpace;
    const openLeft = rightSpace < width && leftSpace >= width;
    const preferredTop = openAbove
      ? anchorBounds.top - height - anchorGap
      : anchorBounds.bottom + anchorGap;
    const preferredLeft = options.horizontalAlignment === "end"
      ? anchorBounds.right - width
      : options.horizontalAlignment === "start"
        ? anchorBounds.left
        : openLeft
          ? anchorBounds.left - width - anchorGap
          : anchorBounds.right + anchorGap;

    setPosition({
      top: Math.min(Math.max(viewportGap, preferredTop), Math.max(viewportGap, viewportHeight - height - viewportGap)),
      left: Math.min(Math.max(viewportGap, preferredLeft), Math.max(viewportGap, viewportWidth - width - viewportGap)),
      vertical: openAbove ? "above" : "below",
      horizontal: openLeft ? "left" : "right",
      placement: openAbove ? "above" : "below",
    });
  }, [anchorRef, fallbackHeight, fallbackWidth, options.horizontalAlignment, options.preferredAxis, panelRef]);

  useIsomorphicLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return undefined;
    }

    updatePosition();
    const frame = window.requestAnimationFrame(updatePosition);
    const panel = panelRef.current;
    const resizeObserver = panel && typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(updatePosition)
      : null;
    if (resizeObserver && panel) resizeObserver.observe(panel);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, panelRef, updatePosition]);

  return position;
}

export function useAnchoredPanelDismiss(
  open: boolean,
  panelRef: RefObject<HTMLElement | null>,
  anchorRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  options: { insideSelector?: string } = {},
) {
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const insideSelector = options.insideSelector;

  useEffect(() => {
    if (!open || typeof document === "undefined") {
      restoreFocusRef.current = null;
      return undefined;
    }

    if (!restoreFocusRef.current && document.activeElement instanceof HTMLElement) {
      restoreFocusRef.current = document.activeElement;
    }

    const isInsideSurface = (target: EventTarget | null) => {
      const node = target instanceof Node ? target : null;
      const element = node instanceof Element ? node : null;
      return Boolean(node && (
        panelRef.current?.contains(node)
        || anchorRef.current?.contains(node)
        || (insideSelector && element?.closest(insideSelector))
      ));
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (!isInsideSurface(event.target)) {
        onClose();
      }
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (!isInsideSurface(event.target)) {
        onClose();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      const restoreFocus = restoreFocusRef.current;
      if (restoreFocus?.isConnected) restoreFocus.focus({ preventScroll: true });
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("focusin", handleFocusIn);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [anchorRef, insideSelector, onClose, open, panelRef]);
}
