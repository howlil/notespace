import { Keyboard, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { FloatingRectPortal, type FloatingAnchorRect } from "../../shared/ui";

export type NativeMindmapShortcutsPopoverProps = {
  anchor: FloatingAnchorRect;
  onClose: () => void;
};

type ShortcutRow = {
  label: string;
  keys: readonly string[];
};

type ShortcutGroup = {
  title: string;
  items: readonly ShortcutRow[];
};

const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: "Create & Insert",
    items: [
      { label: "Add child", keys: ["Tab"] },
      { label: "Add sibling below", keys: ["Enter"] },
      { label: "Add sibling above", keys: ["Shift", "Enter"] },
      { label: "Insert parent in between", keys: ["Shift", "Tab"] },
      { label: "Insert before all children", keys: ["Alt", "Shift", "Tab"] },
    ],
  },
  {
    title: "Edit & Hidden Note",
    items: [
      { label: "Edit label", keys: ["F2"] },
      { label: "Open / edit hidden note", keys: ["Alt", "N"] },
      { label: "Collapse / expand branch", keys: ["Space"] },
    ],
  },
  {
    title: "Navigate & Delete",
    items: [
      { label: "Move selection", keys: ["Arrows"] },
      { label: "Delete branch", keys: ["Del"] },
      { label: "Delete node, keep children", keys: ["Alt", "Del"] },
    ],
  },
];

export function NativeMindmapShortcutsPopover({
  anchor,
  onClose,
}: NativeMindmapShortcutsPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!popoverRef.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose]);

  return (
    <FloatingRectPortal
      rect={anchor}
      width={296}
      height={348}
      placement="below"
      gap={6}
      role="dialog"
      ariaLabel="Mindmap keyboard shortcuts"
      className="z-[var(--z-popover)] w-[296px] overflow-hidden rounded-xl border border-line bg-surface p-0 text-ink"
      onMouseDown={(event) => event.stopPropagation()}
      dataAttr={{ "data-notespace-popover": "true", "data-mindmap-shortcuts-popover": "true" }}
    >
      <div
        ref={popoverRef}
        className="grid"
        onPointerDown={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
          <div className="flex items-center gap-1.5">
            <Keyboard className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
            <span className="text-xs font-medium text-ink">Mindmap Shortcuts</span>
          </div>
          <button
            type="button"
            title="Close (Esc)"
            aria-label="Close shortcuts"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
            onClick={onClose}
          >
            <X className="size-3.5" />
          </button>
        </div>

        <div className="grid gap-2.5 p-3">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} className="grid gap-1">
              <div className="text-xs font-medium text-muted">{group.title}</div>
              <div className="grid gap-1">
                {group.items.map((item) => (
                  <div
                    key={item.label}
                    className="flex items-center justify-between gap-2 text-xs text-ink"
                  >
                    <span className="truncate">{item.label}</span>
                    <span className="flex shrink-0 items-center gap-0.5">
                      {item.keys.map((key) => (
                        <kbd
                          key={key}
                          className="rounded-md border border-line bg-canvas px-1.5 py-0.5 font-mono text-2xs text-muted"
                        >
                          {key}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </FloatingRectPortal>
  );
}
