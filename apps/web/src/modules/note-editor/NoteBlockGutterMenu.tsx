import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  Code2,
  Copy,
  FilePlus2,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  IndentDecrease,
  IndentIncrease,
  LayoutTemplate,
  Link2,
  List,
  ListOrdered,
  ListTodo,
  MessageSquare,
  Palette,
  Pilcrow,
  Quote,
  RefreshCw,
  Sigma,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  type NoteHighlightTone,
  type NoteTextColorTone,
} from "../../entities/note";
import { Badge, FloatingRectPortal, cn } from "../../shared/ui";
import { HIGHLIGHT_SWATCH_COLORS } from "./InlineMarkPopover";
import type { BlockTransformKind } from "./model/markdown-commands";
import type { NoteMentionAnchorRect } from "./NoteMentionPopover";

export type BlockGutterActionId =
  | "turnInto"
  | "duplicate"
  | "delete"
  | "moveUp"
  | "moveDown"
  | "indent"
  | "outdent"
  | "color"
  | "copy"
  | "copyMarkdown"
  | "copyLink"
  | "turnIntoNewCard"
  | "createTemplate";

export type BlockGutterTurnIntoKind =
  | BlockTransformKind
  | "paragraph"
  | "h4"
  | "h5"
  | "h6"
  | "letter"
  | "roman"
  | "callout";

export type BlockGutterTurnIntoOption = {
  kind: BlockGutterTurnIntoKind;
  legacyKind?: BlockTransformKind;
  label: string;
};

export const BLOCK_GUTTER_TURN_INTO_OPTIONS: readonly BlockGutterTurnIntoOption[] = [
  { kind: "paragraph", legacyKind: "text", label: "Paragraph" },
  { kind: "h1", legacyKind: "h1", label: "Heading 1" },
  { kind: "h2", legacyKind: "h2", label: "Heading 2" },
  { kind: "h3", legacyKind: "h3", label: "Heading 3" },
  { kind: "h4", label: "Heading 4" },
  { kind: "h5", label: "Heading 5" },
  { kind: "h6", label: "Heading 6" },
  { kind: "bullet", legacyKind: "bullet", label: "Bullet list" },
  { kind: "numbered", legacyKind: "numbered", label: "Numbered list" },
  { kind: "letter", label: "Letter list" },
  { kind: "roman", label: "Roman list" },
  { kind: "task", legacyKind: "task", label: "To-do list" },
  { kind: "toggle", legacyKind: "toggle", label: "Toggle list" },
  { kind: "toggle_h1", legacyKind: "toggle_h1", label: "Toggle Heading 1" },
  { kind: "toggle_h2", legacyKind: "toggle_h2", label: "Toggle Heading 2" },
  { kind: "toggle_h3", legacyKind: "toggle_h3", label: "Toggle Heading 3" },
  { kind: "quote", legacyKind: "quote", label: "Quote" },
  { kind: "callout", label: "Callout" },
  { kind: "code", legacyKind: "code", label: "Code block" },
  { kind: "math", legacyKind: "math", label: "Math block" },
];

const TEXT_COLOR_CSS_VARS: Readonly<Record<NoteTextColorTone, string>> = {
  muted: "var(--note-tone-muted)",
  red: "var(--note-tone-red)",
  orange: "var(--note-tone-orange)",
  yellow: "var(--note-tone-yellow)",
  green: "var(--note-tone-green)",
  blue: "var(--note-tone-blue)",
  purple: "var(--note-tone-purple)",
};

const TONE_LABELS: Readonly<Record<NoteHighlightTone | NoteTextColorTone, string>> = {
  muted: "Muted",
  yellow: "Yellow",
  red: "Red",
  orange: "Orange",
  green: "Green",
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
};

export type NoteBlockGutterMenuProps = {
  open: boolean;
  anchorRect: NoteMentionAnchorRect | null;
  selectedCount?: number;
  applicableActions?: Partial<Record<BlockGutterActionId, boolean>>;
  compatibleBlockTypes?: readonly BlockGutterTurnIntoKind[];
  activeBlockType?: BlockGutterTurnIntoKind | null;
  activeBgColor?: NoteHighlightTone | null;
  activeTextColor?: NoteTextColorTone | null;
  onClose: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onTurnInto?: (kind: BlockTransformKind) => void;
  onTurnIntoBlock?: (kind: BlockGutterTurnIntoKind) => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onIndent?: () => void;
  onOutdent?: () => void;
  onBgColorChange?: (tone: NoteHighlightTone | null) => void;
  onTextColorChange?: (tone: NoteTextColorTone | null) => void;
  onCopy?: () => void;
  onCopyLink: () => void;
  onCopyMarkdown: () => void;
  onCreateTemplate: () => void;
  onTurnIntoNewCard: (mode: "mention" | "embed") => void;
};

type GutterMenuItem = {
  id: string;
  label: string;
  section?: string;
  icon?: ReactNode;
  shortcut?: string;
  hasSubmenu?: boolean;
  checked?: boolean;
  danger?: boolean;
  onSelect: () => void;
};

type SubmenuKind = "main" | "turnInto" | "color" | "newCard";

function renderTurnIntoIcon(kind: BlockGutterTurnIntoKind): ReactNode {
  const cls = "shrink-0 text-muted";
  switch (kind) {
    case "paragraph":
    case "text":
      return <Pilcrow size={13} className={cls} aria-hidden="true" />;
    case "h1":
      return <Heading1 size={13} className={cls} aria-hidden="true" />;
    case "h2":
      return <Heading2 size={13} className={cls} aria-hidden="true" />;
    case "h3":
      return <Heading3 size={13} className={cls} aria-hidden="true" />;
    case "h4":
      return <Heading4 size={13} className={cls} aria-hidden="true" />;
    case "h5":
      return <Heading5 size={13} className={cls} aria-hidden="true" />;
    case "h6":
      return <Heading6 size={13} className={cls} aria-hidden="true" />;
    case "bullet":
      return <List size={13} className={cls} aria-hidden="true" />;
    case "numbered":
    case "letter":
    case "roman":
      return <ListOrdered size={13} className={cls} aria-hidden="true" />;
    case "task":
      return <ListTodo size={13} className={cls} aria-hidden="true" />;
    case "toggle":
    case "toggle_h1":
    case "toggle_h2":
    case "toggle_h3":
      return <ChevronRight size={13} className={cls} aria-hidden="true" />;
    case "quote":
      return <Quote size={13} className={cls} aria-hidden="true" />;
    case "callout":
      return <MessageSquare size={13} className={cls} aria-hidden="true" />;
    case "code":
      return <Code2 size={13} className={cls} aria-hidden="true" />;
    case "math":
      return <Sigma size={13} className={cls} aria-hidden="true" />;
    default:
      return <Pilcrow size={13} className={cls} aria-hidden="true" />;
  }
}

function turnIntoSection(kind: BlockGutterTurnIntoKind): string {
  if (kind === "paragraph" || kind === "text" || kind === "h1" || kind === "h2" || kind === "h3" || kind === "h4" || kind === "h5" || kind === "h6") {
    return "text";
  }
  if (kind === "bullet" || kind === "numbered" || kind === "letter" || kind === "roman" || kind === "task" || kind === "toggle" || kind === "toggle_h1" || kind === "toggle_h2" || kind === "toggle_h3") {
    return "lists";
  }
  return "blocks";
}

function normalizeBlockKind(kind: BlockGutterTurnIntoKind | null | undefined): BlockGutterTurnIntoKind | null {
  if (!kind) return null;
  return kind === "text" ? "paragraph" : kind;
}

export function NoteBlockGutterMenu({
  open,
  anchorRect,
  selectedCount = 1,
  applicableActions,
  compatibleBlockTypes,
  activeBlockType = null,
  activeBgColor = null,
  activeTextColor = null,
  onClose,
  onDelete,
  onDuplicate,
  onTurnInto,
  onTurnIntoBlock,
  onMoveUp,
  onMoveDown,
  onIndent,
  onOutdent,
  onBgColorChange,
  onTextColorChange,
  onCopy,
  onCopyLink,
  onCopyMarkdown,
  onCreateTemplate,
  onTurnIntoNewCard,
}: NoteBlockGutterMenuProps) {
  const [search, setSearch] = useState("");
  const [submenu, setSubmenu] = useState<SubmenuKind>("main");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const menuBodyRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open || !anchorRect) {
      setSearch("");
      setSubmenu("main");
      setSelectedIndex(0);
      return;
    }
    const frame = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, anchorRect]);

  useEffect(() => {
    if (!open || !anchorRect) return undefined;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && menuBodyRef.current?.contains(target)) return;
      onClose();
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (submenu !== "main") {
          setSubmenu("main");
          setSearch("");
          setSelectedIndex(0);
        } else {
          onClose();
        }
      }
    };
    document.addEventListener("mousedown", handleMouseDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [anchorRect, onClose, open, submenu]);

  const menuItems = useMemo<GutterMenuItem[]>(() => {
    const q = search.trim().toLowerCase();
    const isApplicable = (id: BlockGutterActionId) => applicableActions?.[id] !== false;
    const normalizedActive = normalizeBlockKind(activeBlockType);

    if (submenu === "turnInto") {
      const baseOptions = onTurnIntoBlock
        ? BLOCK_GUTTER_TURN_INTO_OPTIONS
        : BLOCK_GUTTER_TURN_INTO_OPTIONS.filter((opt) => opt.legacyKind !== undefined);
      const compatibleSet = compatibleBlockTypes
        ? new Set(compatibleBlockTypes.map((k) => normalizeBlockKind(k)))
        : null;
      return baseOptions
        .filter((opt) => !compatibleSet || compatibleSet.has(opt.kind))
        .filter((opt) => !q || opt.label.toLowerCase().includes(q))
        .map((opt) => ({
          id: `turnInto:${opt.kind}`,
          label: opt.label,
          section: turnIntoSection(opt.kind),
          icon: renderTurnIntoIcon(opt.kind),
          checked: normalizedActive !== null && (opt.kind === normalizedActive || opt.legacyKind === normalizedActive),
          onSelect: () => {
            if (onTurnIntoBlock) {
              onTurnIntoBlock(opt.kind);
            } else if (onTurnInto && opt.legacyKind) {
              onTurnInto(opt.legacyKind);
            }
            onClose();
          },
        }));
    }

    if (submenu === "color") {
      const items: GutterMenuItem[] = [];
      if (onBgColorChange) {
        items.push({
          id: "bg:default",
          section: "Background color",
          label: "Default background",
          checked: activeBgColor === null,
          icon: (
            <span
              className="inline-block h-3 w-3 rounded-full border border-line bg-surface"
              aria-hidden="true"
            />
          ),
          onSelect: () => {
            onBgColorChange(null);
            onClose();
          },
        });
        for (const tone of NOTE_HIGHLIGHT_TONES) {
          items.push({
            id: `bg:${tone}`,
            section: "Background color",
            label: `${TONE_LABELS[tone]} background`,
            checked: activeBgColor === tone,
            icon: (
              <span
                className="inline-block h-3 w-3 rounded-full border border-line"
                style={{ backgroundColor: HIGHLIGHT_SWATCH_COLORS[tone] }}
                aria-hidden="true"
              />
            ),
            onSelect: () => {
              onBgColorChange(tone);
              onClose();
            },
          });
        }
      }
      if (onTextColorChange) {
        items.push({
          id: "tc:default",
          section: "Text color",
          label: "Default text",
          checked: activeTextColor === null,
          icon: (
            <span
              className="inline-flex h-4 w-4 items-center justify-center rounded border border-line bg-canvas text-2xs font-semibold text-ink"
              aria-hidden="true"
            >
              A
            </span>
          ),
          onSelect: () => {
            onTextColorChange(null);
            onClose();
          },
        });
        for (const tone of NOTE_TEXT_COLOR_TONES) {
          items.push({
            id: `tc:${tone}`,
            section: "Text color",
            label: `${TONE_LABELS[tone]} text`,
            checked: activeTextColor === tone,
            icon: (
              <span
                className="inline-flex h-4 w-4 items-center justify-center rounded border border-line bg-canvas text-2xs font-semibold"
                style={{ color: TEXT_COLOR_CSS_VARS[tone] }}
                aria-hidden="true"
              >
                A
              </span>
            ),
            onSelect: () => {
              onTextColorChange(tone);
              onClose();
            },
          });
        }
      }
      return q ? items.filter((item) => item.label.toLowerCase().includes(q)) : items;
    }

    if (submenu === "newCard") {
      const cardItems: GutterMenuItem[] = [
        {
          id: "newCard:mention",
          label: "Reference (link)",
          onSelect: () => {
            onTurnIntoNewCard("mention");
            onClose();
          },
        },
        {
          id: "newCard:embed",
          label: "Embed (live card)",
          onSelect: () => {
            onTurnIntoNewCard("embed");
            onClose();
          },
        },
      ];
      return q ? cardItems.filter((item) => item.label.toLowerCase().includes(q)) : cardItems;
    }

    const mainItems: GutterMenuItem[] = [];

    if (isApplicable("turnInto") && (onTurnIntoBlock || onTurnInto)) {
      mainItems.push({
        id: "turnInto",
        label: "Turn into",
        icon: <RefreshCw size={13} className="text-muted" aria-hidden="true" />,
        hasSubmenu: true,
        onSelect: () => {
          setSubmenu("turnInto");
          setSearch("");
          setSelectedIndex(0);
        },
      });
    }

    if (isApplicable("duplicate")) {
      mainItems.push({
        id: "duplicate",
        label: "Duplicate",
        icon: <Copy size={13} className="text-muted" aria-hidden="true" />,
        shortcut: "Ctrl+D",
        onSelect: () => {
          onDuplicate();
          onClose();
        },
      });
    }

    if (isApplicable("delete")) {
      mainItems.push({
        id: "delete",
        label: "Delete",
        icon: <Trash2 size={13} aria-hidden="true" />,
        shortcut: "Del",
        danger: true,
        onSelect: () => {
          onDelete();
          onClose();
        },
      });
    }

    if (isApplicable("moveUp") && onMoveUp) {
      mainItems.push({
        id: "moveUp",
        section: "Arrange",
        label: "Move up",
        icon: <ArrowUp size={13} className="text-muted" aria-hidden="true" />,
        shortcut: "Ctrl+Shift+↑",
        onSelect: () => {
          onMoveUp();
          onClose();
        },
      });
    }

    if (isApplicable("moveDown") && onMoveDown) {
      mainItems.push({
        id: "moveDown",
        section: "Arrange",
        label: "Move down",
        icon: <ArrowDown size={13} className="text-muted" aria-hidden="true" />,
        shortcut: "Ctrl+Shift+↓",
        onSelect: () => {
          onMoveDown();
          onClose();
        },
      });
    }

    if (isApplicable("indent") && onIndent) {
      mainItems.push({
        id: "indent",
        section: "Arrange",
        label: "Indent",
        icon: <IndentIncrease size={13} className="text-muted" aria-hidden="true" />,
        shortcut: "Tab",
        onSelect: () => {
          onIndent();
          onClose();
        },
      });
    }

    if (isApplicable("outdent") && onOutdent) {
      mainItems.push({
        id: "outdent",
        section: "Arrange",
        label: "Outdent",
        icon: <IndentDecrease size={13} className="text-muted" aria-hidden="true" />,
        shortcut: "Shift+Tab",
        onSelect: () => {
          onOutdent();
          onClose();
        },
      });
    }

    if (isApplicable("color") && (onBgColorChange || onTextColorChange)) {
      mainItems.push({
        id: "color",
        section: "Style",
        label: "Color",
        icon: <Palette size={13} className="text-muted" aria-hidden="true" />,
        hasSubmenu: true,
        onSelect: () => {
          setSubmenu("color");
          setSearch("");
          setSelectedIndex(0);
        },
      });
    }

    if (isApplicable("copy") && onCopy) {
      mainItems.push({
        id: "copy",
        section: "Copy",
        label: "Copy",
        icon: <ClipboardCopy size={13} className="text-muted" aria-hidden="true" />,
        shortcut: "Ctrl+C",
        onSelect: () => {
          onCopy();
          onClose();
        },
      });
    }

    if (isApplicable("copyMarkdown")) {
      mainItems.push({
        id: "copyMarkdown",
        section: "Copy",
        label: "Copy as Markdown",
        icon: <FileText size={13} className="text-muted" aria-hidden="true" />,
        shortcut: "Ctrl+Shift+C",
        onSelect: () => {
          onCopyMarkdown();
          onClose();
        },
      });
    }

    if (isApplicable("copyLink")) {
      mainItems.push({
        id: "copyLink",
        section: "Copy",
        label: "Copy block link",
        icon: <Link2 size={13} className="text-muted" aria-hidden="true" />,
        onSelect: () => {
          onCopyLink();
          onClose();
        },
      });
    }

    if (isApplicable("turnIntoNewCard")) {
      mainItems.push({
        id: "newCard",
        section: "Extract",
        label: "Turn into new card",
        icon: <FilePlus2 size={13} className="text-muted" aria-hidden="true" />,
        hasSubmenu: true,
        onSelect: () => {
          setSubmenu("newCard");
          setSearch("");
          setSelectedIndex(0);
        },
      });
    }

    if (isApplicable("createTemplate")) {
      mainItems.push({
        id: "createTemplate",
        section: "Extract",
        label: "Create template",
        icon: <LayoutTemplate size={13} className="text-muted" aria-hidden="true" />,
        onSelect: () => {
          onCreateTemplate();
          onClose();
        },
      });
    }

    return q ? mainItems.filter((item) => item.label.toLowerCase().includes(q)) : mainItems;
  }, [
    activeBgColor,
    activeBlockType,
    activeTextColor,
    applicableActions,
    compatibleBlockTypes,
    onBgColorChange,
    onClose,
    onCopy,
    onCopyLink,
    onCopyMarkdown,
    onCreateTemplate,
    onDelete,
    onDuplicate,
    onIndent,
    onMoveDown,
    onMoveUp,
    onOutdent,
    onTextColorChange,
    onTurnInto,
    onTurnIntoBlock,
    onTurnIntoNewCard,
    search,
    submenu,
  ]);

  const effectiveIndex = menuItems.length > 0 ? Math.min(selectedIndex, menuItems.length - 1) : -1;

  useEffect(() => {
    if (!open || effectiveIndex < 0) return;
    itemRefs.current[effectiveIndex]?.scrollIntoView({ block: "nearest" });
  }, [effectiveIndex, open]);

  if (!open || !anchorRect) return null;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      if (menuItems.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      setSelectedIndex((prev) => (prev + 1) % menuItems.length);
      return;
    }
    if (event.key === "ArrowUp") {
      if (menuItems.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      setSelectedIndex((prev) => (prev - 1 + menuItems.length) % menuItems.length);
      return;
    }
    if (event.key === "ArrowRight" && search === "") {
      const chosen = effectiveIndex >= 0 ? menuItems[effectiveIndex] : undefined;
      if (chosen?.hasSubmenu) {
        event.preventDefault();
        event.stopPropagation();
        chosen.onSelect();
      }
      return;
    }
    if (event.key === "ArrowLeft" && search === "" && submenu !== "main") {
      event.preventDefault();
      event.stopPropagation();
      setSubmenu("main");
      setSelectedIndex(0);
      return;
    }
    if (event.key === "Enter") {
      const chosen = effectiveIndex >= 0 ? menuItems[effectiveIndex] : undefined;
      if (!chosen) return;
      event.preventDefault();
      event.stopPropagation();
      chosen.onSelect();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (submenu !== "main") {
        setSubmenu("main");
        setSearch("");
        setSelectedIndex(0);
      } else {
        onClose();
      }
    }
  };

  const submenuTitle =
    submenu === "turnInto"
      ? "Turn into"
      : submenu === "color"
        ? "Color"
        : "Turn into new card";

  let lastSection: string | undefined;

  return (
    <FloatingRectPortal
      rect={anchorRect}
      width={252}
      height={348}
      placement="below"
      role="menu"
      ariaLabel="Block actions"
      dataAttr={{ "data-note-block-gutter-menu": "" }}
      onMouseDown={(event) => event.stopPropagation()}
      className="w-[252px] max-h-[348px] overflow-y-auto overscroll-contain p-1.5 no-scrollbar"
    >
      <div
        ref={menuBodyRef}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="space-y-1"
      >
        {selectedCount > 1 && (
          <div className="flex items-center justify-between px-1 pb-0.5 text-2xs text-muted">
            <span>Selection</span>
            <Badge variant="neutral">{selectedCount} blocks</Badge>
          </div>
        )}

        <input
          ref={searchInputRef}
          type="text"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setSelectedIndex(0);
          }}
          placeholder="Search actions…"
          aria-label="Search block actions"
          className="h-7 w-full rounded-md bg-tint/60 px-2 text-xs text-ink placeholder:text-muted focus:bg-tint focus:outline-none"
        />

        {submenu !== "main" && (
          <div className="border-b border-line/70 pb-1">
            <button
              type="button"
              onClick={() => {
                setSubmenu("main");
                setSearch("");
                setSelectedIndex(0);
              }}
              className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs font-medium text-muted transition-colors hover:bg-tint hover:text-ink"
            >
              <ChevronLeft size={13} aria-hidden="true" />
              <span>{submenuTitle}</span>
            </button>
          </div>
        )}

        {menuItems.length === 0 ? (
          <p className="m-0 px-2 py-2 text-center text-xs text-muted">No matching actions</p>
        ) : (
          <div className="space-y-0.5">
            {menuItems.map((item, index) => {
              const active = index === effectiveIndex;
              const showSectionHeader =
                item.section && item.section !== lastSection && (submenu === "color" || index > 0);
              const showDivider = (submenu === "main" || submenu === "turnInto") && item.section && item.section !== lastSection && index > 0;
              lastSection = item.section;
              return (
                <div key={item.id}>
                  {showDivider && <div className="my-1 border-t border-line/80" role="separator" />}
                  {submenu === "color" && showSectionHeader && (
                    <div className="px-2 pt-1 pb-0.5 text-2xs font-medium text-muted">
                      {item.section}
                    </div>
                  )}
                  <button
                    ref={(el) => {
                      itemRefs.current[index] = el;
                    }}
                    type="button"
                    role="menuitem"
                    aria-checked={item.checked}
                    data-active={active ? "true" : undefined}
                    onMouseEnter={() => setSelectedIndex(index)}
                    onClick={item.onSelect}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                      item.danger ? "text-danger" : "text-ink",
                      active
                        ? item.danger
                          ? "bg-danger/10"
                          : "bg-tint"
                        : item.danger
                          ? "hover:bg-danger/10"
                          : "hover:bg-tint/60",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {item.icon}
                      <span className="truncate">{item.label}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {item.checked && <Check size={12} className="text-accent" aria-hidden="true" />}
                      {item.shortcut ? (
                        <span className="text-2xs text-muted">{item.shortcut}</span>
                      ) : item.hasSubmenu ? (
                        <ChevronRight size={13} className="text-muted" aria-hidden="true" />
                      ) : null}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </FloatingRectPortal>
  );
}
