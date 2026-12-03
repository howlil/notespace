import {
  AlertTriangle,
  ArrowLeft,
  AtSign,
  Bookmark,
  Calendar,
  CheckSquare,
  ChevronRight,
  Clock,
  Code,
  File,
  FileText,
  Film,
  GitBranch,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Highlighter,
  Image as ImageIcon,
  Info,
  LayoutGrid,
  LayoutTemplate,
  Lightbulb,
  Link2,
  List,
  ListOrdered,
  Minus,
  MonitorPlay,
  Music,
  Quote,
  ShieldAlert,
  Sigma,
  StickyNote,
  Table,
  Type,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { NoteCalloutTone } from "../../entities/note";
import type { NoteHighlight } from "../../platform/api/note-highlight-api";
import { Badge, FloatingRectPortal, MenuSection, Skeleton, cn } from "../../shared/ui";
import type { SlashCommand } from "./model/markdown-commands";
import type { NoteMentionAnchorRect } from "./NoteMentionPopover";

export type SlashCommandCategory =
  | "basic"
  | "lists"
  | "technical"
  | "media"
  | "references";

export type SlashBlockCommand = SlashCommand & {
  category: SlashCommandCategory;
  calloutTone?: NoteCalloutTone;
  shortcutHint?: string;
};

export const SLASH_COMMAND_CATEGORIES: readonly {
  id: SlashCommandCategory;
  label: string;
}[] = [
  { id: "basic", label: "Basic blocks" },
  { id: "lists", label: "Lists" },
  { id: "technical", label: "Technical" },
  { id: "media", label: "Media" },
  { id: "references", label: "References" },
];

export const SLASH_TABLE_PRESETS: readonly { label: string; rows: number; cols: number }[] = [
  { label: "2×2", rows: 2, cols: 2 },
  { label: "3×3", rows: 3, cols: 3 },
  { label: "4×3", rows: 4, cols: 3 },
];

function buildMarkdownTable(rows: number, cols: number): string {
  const header = `| ${Array.from({ length: cols }, (_, i) => `Column ${i + 1}`).join(" | ")} |`;
  const sep = `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`;
  const bodyRows = Array.from(
    { length: Math.max(1, rows - 1) },
    () => `| ${Array.from({ length: cols }, () => " ").join(" | ")} |`,
  );
  return [header, sep, ...bodyRows].join("\n");
}

export const SLASH_BLOCK_COMMANDS: readonly SlashBlockCommand[] = [
  // Basic blocks
  {
    id: "text",
    category: "basic",
    label: "Paragraph",
    description: "Plain text block",
    keywords: ["text", "paragraph", "plain", "p"],
    insert: "",
  },
  {
    id: "h1",
    category: "basic",
    label: "Heading 1",
    description: "Large section heading",
    keywords: ["h1", "heading", "title", "#"],
    insert: "# ",
    shortcutHint: "#",
  },
  {
    id: "h2",
    category: "basic",
    label: "Heading 2",
    description: "Medium section heading",
    keywords: ["h2", "heading", "subtitle", "##"],
    insert: "## ",
    shortcutHint: "##",
  },
  {
    id: "h3",
    category: "basic",
    label: "Heading 3",
    description: "Small section heading",
    keywords: ["h3", "heading", "###"],
    insert: "### ",
    shortcutHint: "###",
  },
  {
    id: "h4",
    category: "basic",
    label: "Heading 4",
    description: "Sub-section heading",
    keywords: ["h4", "heading", "####"],
    insert: "#### ",
    shortcutHint: "####",
  },
  {
    id: "h5",
    category: "basic",
    label: "Heading 5",
    description: "Minor heading",
    keywords: ["h5", "heading", "#####"],
    insert: "##### ",
    shortcutHint: "#####",
  },
  {
    id: "h6",
    category: "basic",
    label: "Heading 6",
    description: "Compact heading",
    keywords: ["h6", "heading", "######"],
    insert: "###### ",
    shortcutHint: "######",
  },
  {
    id: "quote",
    category: "basic",
    label: "Quote",
    description: "Blockquote excerpt",
    keywords: ["quote", "blockquote", "citation", ">"],
    insert: "> ",
    shortcutHint: ">",
  },
  {
    id: "callout_note",
    category: "basic",
    calloutTone: "note",
    label: "Callout — Note",
    description: "Neutral callout container",
    keywords: ["callout", "note", "admonition", "box", "aside"],
    insert: "> [!NOTE]\n> ",
  },
  {
    id: "callout_info",
    category: "basic",
    calloutTone: "info",
    label: "Callout — Info",
    description: "Informational callout",
    keywords: ["callout", "info", "information", "admonition"],
    insert: "> [!INFO]\n> ",
  },
  {
    id: "callout_tip",
    category: "basic",
    calloutTone: "tip",
    label: "Callout — Tip",
    description: "Helpful tip or best practice",
    keywords: ["callout", "tip", "hint", "admonition"],
    insert: "> [!TIP]\n> ",
  },
  {
    id: "callout_warning",
    category: "basic",
    calloutTone: "warning",
    label: "Callout — Warning",
    description: "Caution or caveat callout",
    keywords: ["callout", "warning", "caution", "alert", "admonition"],
    insert: "> [!WARNING]\n> ",
  },
  {
    id: "callout_danger",
    category: "basic",
    calloutTone: "danger",
    label: "Callout — Danger",
    description: "Critical warning callout",
    keywords: ["callout", "danger", "error", "critical", "admonition"],
    insert: "> [!DANGER]\n> ",
  },
  {
    id: "divider",
    category: "basic",
    label: "Divider",
    description: "Horizontal rule separator",
    keywords: ["divider", "hr", "rule", "separator", "line"],
    insert: "---\n",
    shortcutHint: "---",
  },

  // Lists
  {
    id: "bullet",
    category: "lists",
    label: "Bullet list",
    description: "Unordered list item",
    keywords: ["ul", "bullet", "unordered", "list"],
    insert: "- ",
    shortcutHint: "-",
  },
  {
    id: "numbered",
    category: "lists",
    label: "Numbered list",
    description: "Ordered list (1. 2. 3.)",
    keywords: ["ol", "number", "numbered", "ordered", "list"],
    insert: "1. ",
    shortcutHint: "1.",
  },
  {
    id: "letter",
    category: "lists",
    label: "Letter list",
    description: "Alphabetical list (a. b. c.)",
    keywords: ["letter", "alpha", "alphabetical", "abc", "list", "a."],
    insert: "a. ",
    shortcutHint: "a.",
  },
  {
    id: "roman",
    category: "lists",
    label: "Roman list",
    description: "Roman numeral list (i. ii. iii.)",
    keywords: ["roman", "numeral", "ordered", "list", "i."],
    insert: "i. ",
    shortcutHint: "i.",
  },
  {
    id: "task",
    category: "lists",
    label: "To-do list",
    description: "Trackable checklist item",
    keywords: ["todo", "to-do", "task", "checkbox", "checklist"],
    insert: "- [ ] ",
    shortcutHint: "[]",
  },
  {
    id: "toggle",
    category: "lists",
    label: "Toggle list",
    description: "Collapsible toggle block",
    keywords: ["toggle", "details", "collapse", "accordion"],
    insert: "<details open><summary>Toggle</summary>\n\n</details>",
    cursorOffset: "<details open><summary>Toggle</summary>\n".length,
  },
  {
    id: "toggle_h1",
    category: "lists",
    label: "Toggle Heading 1",
    description: "Collapsible H1 section",
    keywords: ["toggle", "h1", "heading", "collapse"],
    insert: "<details open><summary># Heading 1</summary>\n\n</details>",
    cursorOffset: "<details open><summary># Heading 1</summary>\n".length,
  },
  {
    id: "toggle_h2",
    category: "lists",
    label: "Toggle Heading 2",
    description: "Collapsible H2 section",
    keywords: ["toggle", "h2", "heading", "collapse"],
    insert: "<details open><summary>## Heading 2</summary>\n\n</details>",
    cursorOffset: "<details open><summary>## Heading 2</summary>\n".length,
  },
  {
    id: "toggle_h3",
    category: "lists",
    label: "Toggle Heading 3",
    description: "Collapsible H3 section",
    keywords: ["toggle", "h3", "heading", "collapse"],
    insert: "<details open><summary>### Heading 3</summary>\n\n</details>",
    cursorOffset: "<details open><summary>### Heading 3</summary>\n".length,
  },

  // Technical
  {
    id: "code",
    category: "technical",
    label: "Code block",
    description: "Syntax-highlighted code block",
    keywords: ["code", "fence", "pre", "snippet", "programming"],
    insert: "```\n\n```",
    cursorOffset: 4,
    shortcutHint: "```",
  },
  {
    id: "math",
    category: "technical",
    label: "Math equation block",
    description: "Display LaTeX equation",
    keywords: ["math", "latex", "katex", "equation", "formula"],
    insert: "$$\n\n$$",
    cursorOffset: 3,
    shortcutHint: "$$",
  },
  {
    id: "inline_math",
    category: "technical",
    label: "Inline math",
    description: "Inline KaTeX formula",
    keywords: ["inline", "math", "latex", "formula", "$"],
    insert: "$$",
    cursorOffset: 1,
    inline: true,
    shortcutHint: "$",
  },
  {
    id: "table",
    category: "technical",
    label: "Table",
    description: "Structured grid table",
    keywords: ["table", "grid", "columns", "rows", "spreadsheet"],
    insert: buildMarkdownTable(3, 3),
    cursorOffset: 2,
  },
  {
    id: "mermaid",
    category: "technical",
    label: "Mermaid diagram",
    description: "Flowchart, sequence, or graph diagram",
    keywords: ["mermaid", "diagram", "flowchart", "chart", "graph"],
    insert: "```mermaid\ngraph TD\n  A[Start] --> B[End]\n```",
    cursorOffset: "```mermaid\n".length,
  },

  // Media
  {
    id: "image",
    category: "media",
    label: "Image",
    description: "Upload or insert an image",
    keywords: ["image", "picture", "photo", "png", "jpg", "webp"],
    insert: "",
  },
  {
    id: "video",
    category: "media",
    label: "Video",
    description: "Upload or link a video",
    keywords: ["video", "mp4", "webm", "movie", "clip"],
    insert: "[video-placeholder]()\n",
  },
  {
    id: "audio",
    category: "media",
    label: "Audio",
    description: "Upload or link an audio file",
    keywords: ["audio", "mp3", "wav", "podcast", "voice"],
    insert: "[audio-placeholder]()\n",
  },
  {
    id: "pdf",
    category: "media",
    label: "PDF",
    description: "Upload PDF as a linked PDF card",
    keywords: ["pdf", "document", "paper", "reader"],
    insert: "",
  },
  {
    id: "file",
    category: "media",
    label: "File attachment",
    description: "Attach any file to this note",
    keywords: ["file", "attachment", "upload", "download"],
    insert: "",
  },
  {
    id: "bookmark",
    category: "media",
    label: "Web bookmark",
    description: "Rich web link preview card",
    keywords: ["bookmark", "web", "url", "link", "preview"],
    insert: "",
  },
  {
    id: "embed",
    category: "media",
    label: "External media embed",
    description: "Embed YouTube or supported media URL",
    keywords: ["embed", "youtube", "vimeo", "iframe", "external", "video"],
    insert: "",
  },

  // References
  {
    id: "card",
    category: "references",
    label: "Note mention",
    description: "Link or embed another note (@)",
    keywords: ["card", "note", "mention", "link", "@", "reference"],
    insert: "",
    inline: true,
    shortcutHint: "@",
  },
  {
    id: "block_embed",
    category: "references",
    label: "Block embed",
    description: "Embed a live block from another note",
    keywords: ["block", "embed", "transclude", "reference", "quote"],
    insert: "",
  },
  {
    id: "whiteboard",
    category: "references",
    label: "Whiteboard / Canvas",
    description: "Reference a whiteboard canvas",
    keywords: ["whiteboard", "board", "workspace", "canvas", "reference"],
    insert: "",
    inline: true,
  },
  {
    id: "date",
    category: "references",
    label: "Date",
    description: "Insert a journal date chip",
    keywords: ["date", "day", "calendar", "journal", "today", "tomorrow"],
    insert: "",
    inline: true,
  },
  {
    id: "highlight",
    category: "references",
    label: "Highlight",
    description: "Insert a PDF or media highlight",
    keywords: ["highlight", "quote", "excerpt", "pdf", "annotation"],
    insert: "",
    inline: true,
  },
  {
    id: "template",
    category: "references",
    label: "Template",
    description: "Insert from reusable templates",
    keywords: ["template", "snippet", "literature", "meeting", "concept"],
    insert: "",
  },
];

export function filterSlashBlockCommands(query: string): readonly SlashBlockCommand[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return SLASH_BLOCK_COMMANDS;
  return SLASH_BLOCK_COMMANDS.filter(
    (command) =>
      command.label.toLowerCase().includes(normalized) ||
      command.description.toLowerCase().includes(normalized) ||
      command.keywords.some((keyword) => keyword.includes(normalized)),
  );
}

const FALLBACK_CATEGORY_BY_ID: Readonly<Record<string, SlashCommandCategory>> = {
  text: "basic",
  paragraph: "basic",
  h1: "basic",
  h2: "basic",
  h3: "basic",
  h4: "basic",
  h5: "basic",
  h6: "basic",
  quote: "basic",
  callout: "basic",
  callout_note: "basic",
  callout_info: "basic",
  callout_tip: "basic",
  callout_warning: "basic",
  callout_danger: "basic",
  divider: "basic",
  bullet: "lists",
  numbered: "lists",
  letter: "lists",
  roman: "lists",
  task: "lists",
  toggle: "lists",
  toggle_h1: "lists",
  toggle_h2: "lists",
  toggle_h3: "lists",
  code: "technical",
  math: "technical",
  inline_math: "technical",
  table: "technical",
  mermaid: "technical",
  image: "media",
  video: "media",
  audio: "media",
  pdf: "media",
  file: "media",
  bookmark: "media",
  embed: "media",
  card: "references",
  mention: "references",
  block_embed: "references",
  whiteboard: "references",
  date: "references",
  now: "references",
  highlight: "references",
  template: "references",
};

function inferCategory(command: SlashCommand | SlashBlockCommand): SlashCommandCategory {
  if ("category" in command && command.category) {
    return command.category;
  }
  return FALLBACK_CATEGORY_BY_ID[command.id] ?? "basic";
}

export type NoteTemplateItem = {
  id: string;
  label: string;
  description?: string;
  source: "builtin" | "card";
  content?: string;
};

export const BUILTIN_CARD_TEMPLATES: readonly NoteTemplateItem[] = [
  {
    id: "builtin:literature",
    label: "Literature Note",
    description: "Source, key ideas, quotes, and takeaways",
    source: "builtin",
    content: "# Literature Note\n\n**Source:** \n**Author:** \n\n## Key Ideas\n- \n\n## Quotes & Excerpts\n> \n\n## Takeaways\n- ",
  },
  {
    id: "builtin:meeting",
    label: "Meeting Notes",
    description: "Date, attendees, agenda, notes, and action items",
    source: "builtin",
    content: "# Meeting Notes\n\n**Date:** \n**Attendees:** \n\n## Agenda\n- \n\n## Notes\n- \n\n## Action Items\n- [ ] ",
  },
  {
    id: "builtin:concept",
    label: "Concept Card",
    description: "Definition, examples, and related cards",
    source: "builtin",
    content: "# Concept\n\n## Definition\n\n\n## Examples\n- \n\n## Related\n- ",
  },
];

export type NoteSlashPopoverMode = "commands" | "templates" | "dates" | "highlights" | "table";

export type NoteSlashPopoverProps = {
  open: boolean;
  anchorRect: NoteMentionAnchorRect | null;
  query: string;
  commands?: readonly (SlashCommand | SlashBlockCommand)[];
  selectedIndex: number;
  onSelectedIndexChange: (index: number) => void;
  onSelectCommand: (command: SlashCommand) => void;
  onSelectTableSize?: (rows: number, cols: number) => void;
  onQueryChange?: (query: string) => void;
  searchable?: boolean;
  mode?: NoteSlashPopoverMode;
  templates?: readonly NoteTemplateItem[];
  templatesLoading?: boolean;
  onSelectTemplate?: (template: NoteTemplateItem) => void;
  highlights?: readonly NoteHighlight[];
  highlightsLoading?: boolean;
  onSelectHighlight?: (highlight: NoteHighlight, embed?: boolean) => void;
  onSelectDate?: (dateStr: string) => void;
  onBackFromTemplates?: () => void;
  onClose?: () => void;
};

const COMMAND_ICONS: Readonly<Record<string, LucideIcon>> = {
  text: Type,
  paragraph: Type,
  h1: Heading1,
  h2: Heading2,
  h3: Heading3,
  h4: Heading4,
  h5: Heading5,
  h6: Heading6,
  card: AtSign,
  mention: AtSign,
  block_embed: Link2,
  whiteboard: LayoutGrid,
  highlight: Highlighter,
  date: Calendar,
  now: Clock,
  task: CheckSquare,
  bullet: List,
  numbered: ListOrdered,
  letter: ListOrdered,
  roman: ListOrdered,
  toggle: ChevronRight,
  table: Table,
  mermaid: GitBranch,
  image: ImageIcon,
  video: Film,
  audio: Music,
  file: File,
  pdf: FileText,
  bookmark: Bookmark,
  embed: MonitorPlay,
  divider: Minus,
  quote: Quote,
  callout: StickyNote,
  callout_note: StickyNote,
  callout_info: Info,
  callout_tip: Lightbulb,
  callout_warning: AlertTriangle,
  callout_danger: ShieldAlert,
  code: Code,
  math: Sigma,
  inline_math: Sigma,
  toggle_h1: Heading1,
  toggle_h2: Heading2,
  toggle_h3: Heading3,
  template: LayoutTemplate,
};

function offsetLocalDate(deltaDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + deltaDays);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function getSlashDatePresets(): Array<{ label: string; date: string }> {
  return [
    { label: "Today", date: offsetLocalDate(0) },
    { label: "Tomorrow", date: offsetLocalDate(1) },
    { label: "Yesterday", date: offsetLocalDate(-1) },
  ];
}

export function NoteSlashPopover({
  open,
  anchorRect,
  query,
  commands,
  selectedIndex,
  onSelectedIndexChange,
  onSelectCommand,
  onSelectTableSize,
  onQueryChange,
  searchable = false,
  mode = "commands",
  templates = BUILTIN_CARD_TEMPLATES,
  templatesLoading = false,
  onSelectTemplate,
  highlights = [],
  highlightsLoading = false,
  onSelectHighlight,
  onSelectDate,
  onBackFromTemplates,
  onClose,
}: NoteSlashPopoverProps) {
  const [tableHover, setTableHover] = useState<{ rows: number; cols: number }>({ rows: 3, cols: 3 });
  const [internalTablePicker, setInternalTablePicker] = useState(false);
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const searchInputRef = useRef<HTMLInputElement>(null);

  const resolvedCommands = useMemo<readonly (SlashCommand | SlashBlockCommand)[]>(
    () => commands ?? filterSlashBlockCommands(query),
    [commands, query],
  );

  const groupedCommands = useMemo(() => {
    const groups = new Map<SlashCommandCategory, Array<{ command: SlashCommand | SlashBlockCommand; index: number }>>();
    for (const cat of SLASH_COMMAND_CATEGORIES) {
      groups.set(cat.id, []);
    }
    resolvedCommands.forEach((command, index) => {
      const cat = inferCategory(command);
      groups.get(cat)?.push({ command, index });
    });
    return SLASH_COMMAND_CATEGORIES
      .map((cat) => ({ ...cat, items: groups.get(cat.id) ?? [] }))
      .filter((group) => group.items.length > 0);
  }, [resolvedCommands]);

  const effectiveMode: NoteSlashPopoverMode = internalTablePicker ? "table" : mode;

  useEffect(() => {
    if (!open || !anchorRect) {
      setInternalTablePicker(false);
      return;
    }
    if (searchable) {
      const frame = requestAnimationFrame(() => searchInputRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
    return undefined;
  }, [anchorRect, open, searchable]);

  useEffect(() => {
    if (!open) return;
    const activeEl = itemRefs.current.get(selectedIndex);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [open, selectedIndex, effectiveMode]);

  if (!open || !anchorRect) {
    return null;
  }

  const handleChooseTable = (rows: number, cols: number, baseCommand?: SlashCommand) => {
    setInternalTablePicker(false);
    if (onSelectTableSize) {
      onSelectTableSize(rows, cols);
      return;
    }
    const fallback = baseCommand ?? SLASH_BLOCK_COMMANDS.find((c) => c.id === "table");
    if (fallback) {
      onSelectCommand({
        ...fallback,
        insert: buildMarkdownTable(rows, cols),
        cursorOffset: 2,
      });
    }
  };

  const datePresets = getSlashDatePresets();

  const handleContainerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (internalTablePicker) {
        setInternalTablePicker(false);
      } else if (effectiveMode !== "commands" && onBackFromTemplates) {
        onBackFromTemplates();
      } else {
        onClose?.();
      }
      return;
    }

    if (effectiveMode === "commands") {
      if (resolvedCommands.length === 0) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        onSelectedIndexChange((selectedIndex + 1) % resolvedCommands.length);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        onSelectedIndexChange((selectedIndex - 1 + resolvedCommands.length) % resolvedCommands.length);
      } else if (event.key === "Enter") {
        const chosen = resolvedCommands[selectedIndex];
        if (!chosen) return;
        event.preventDefault();
        event.stopPropagation();
        onSelectCommand(chosen);
      }
      return;
    }

    if (effectiveMode === "dates") {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        onSelectedIndexChange((selectedIndex + 1) % datePresets.length);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        onSelectedIndexChange((selectedIndex - 1 + datePresets.length) % datePresets.length);
      } else if (event.key === "Enter") {
        const preset = datePresets[selectedIndex];
        if (preset) {
          event.preventDefault();
          event.stopPropagation();
          onSelectDate?.(preset.date);
        }
      }
      return;
    }

    if (effectiveMode === "templates" && templates.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        onSelectedIndexChange((selectedIndex + 1) % templates.length);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        onSelectedIndexChange((selectedIndex - 1 + templates.length) % templates.length);
      } else if (event.key === "Enter") {
        const tpl = templates[selectedIndex];
        if (tpl) {
          event.preventDefault();
          event.stopPropagation();
          onSelectTemplate?.(tpl);
        }
      }
      return;
    }

    if (effectiveMode === "highlights" && highlights.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        onSelectedIndexChange((selectedIndex + 1) % highlights.length);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        onSelectedIndexChange((selectedIndex - 1 + highlights.length) % highlights.length);
      } else if (event.key === "Enter") {
        const hl = highlights[selectedIndex];
        if (hl) {
          event.preventDefault();
          event.stopPropagation();
          onSelectHighlight?.(hl, event.shiftKey);
        }
      }
    }
  };

  itemRefs.current.clear();

  const ariaLabel =
    effectiveMode === "templates"
      ? "Insert template"
      : effectiveMode === "dates"
        ? "Insert date"
        : effectiveMode === "highlights"
          ? "Insert highlight"
          : effectiveMode === "table"
            ? "Insert table"
            : "Insert block";

  return (
    <FloatingRectPortal
      rect={anchorRect}
      width={304}
      height={320}
      placement="below"
      role="listbox"
      ariaLabel={ariaLabel}
      dataAttr={{ "data-note-slash-popover": "" }}
      className="w-[304px] max-h-[320px] overflow-y-auto overscroll-contain no-scrollbar"
    >
      <div onKeyDown={handleContainerKeyDown}>
        {effectiveMode === "table" ? (
          <div className="space-y-2 p-1.5">
            <div className="flex items-center justify-between gap-2 text-2xs font-medium text-muted">
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-muted transition-colors hover:bg-tint hover:text-ink"
                onClick={() => {
                  if (internalTablePicker) {
                    setInternalTablePicker(false);
                  } else {
                    onBackFromTemplates?.();
                  }
                }}
              >
                <ArrowLeft size={11} aria-hidden="true" />
                <span>Back</span>
              </button>
              <span className="tabular-nums">
                Table {tableHover.rows} × {tableHover.cols}
              </span>
            </div>

            <div className="flex items-center gap-1">
              {SLASH_TABLE_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="flex-1 rounded-md border border-line bg-canvas px-2 py-1 text-xs font-medium text-ink transition-colors hover:bg-tint"
                  onClick={() => handleChooseTable(preset.rows, preset.cols)}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div
              className="grid grid-cols-6 gap-1 rounded-md border border-line bg-canvas p-1.5"
              role="grid"
              aria-label="Pick table dimensions"
            >
              {Array.from({ length: 6 }, (_, rowIdx) =>
                Array.from({ length: 6 }, (_, colIdx) => {
                  const r = rowIdx + 1;
                  const c = colIdx + 1;
                  const active = r <= tableHover.rows && c <= tableHover.cols;
                  return (
                    <button
                      key={`${r}x${c}`}
                      type="button"
                      aria-label={`Insert ${r} by ${c} table`}
                      className={cn(
                        "h-4 rounded-sm border transition-colors",
                        active
                          ? "border-accent bg-tint"
                          : "border-line bg-surface hover:border-accent/60",
                      )}
                      onMouseEnter={() => setTableHover({ rows: r, cols: c })}
                      onClick={() => handleChooseTable(r, c)}
                    />
                  );
                }),
              )}
            </div>
          </div>
        ) : effectiveMode === "dates" ? (
          <div className="space-y-1 p-1" onMouseDown={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 px-1 py-0.5 text-2xs font-medium text-muted">
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-muted transition-colors hover:bg-tint hover:text-ink"
                onClick={() => onBackFromTemplates?.()}
              >
                <ArrowLeft size={11} aria-hidden="true" />
                <span>Back</span>
              </button>
              <span>Pick a date</span>
            </div>
            {datePresets.map((preset, index) => {
              const isSelected = index === selectedIndex;
              return (
                <button
                  key={preset.label}
                  ref={(el) => {
                    if (el) itemRefs.current.set(index, el);
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={cn(
                    "flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors duration-75",
                    isSelected ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
                  )}
                  onMouseEnter={() => onSelectedIndexChange(index)}
                  onClick={() => onSelectDate?.(preset.date)}
                >
                  <span className="font-medium">{preset.label}</span>
                  <span className="text-2xs tabular-nums text-muted">{preset.date}</span>
                </button>
              );
            })}
            <div className="border-t border-line/70 pt-1">
              <input
                type="date"
                aria-label="Custom date"
                onChange={(event) => {
                  if (event.target.value) onSelectDate?.(event.target.value);
                }}
                className="h-7 w-full rounded-md border border-line bg-canvas px-2 text-xs text-ink focus:border-accent focus:outline-none"
              />
            </div>
          </div>
        ) : effectiveMode === "highlights" ? (
          <>
            <div className="flex items-center justify-between gap-2 px-2 py-1 text-2xs font-medium text-muted">
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-muted transition-colors hover:bg-tint hover:text-ink"
                onClick={() => onBackFromTemplates?.()}
              >
                <ArrowLeft size={11} aria-hidden="true" />
                <span>Back</span>
              </button>
              <span>Highlights</span>
            </div>
            {highlightsLoading && highlights.length === 0 ? (
              <div className="grid gap-1 p-1" role="status" aria-live="polite" aria-label="Loading highlights">
                <Skeleton className="h-7 w-full" />
                <Skeleton className="h-7 w-full" />
              </div>
            ) : highlights.length === 0 ? (
              <p className="m-0 px-2.5 py-3 text-center text-xs text-muted">No highlights yet</p>
            ) : (
              <div className="grid gap-0.5">
                {highlights.map((hl, index) => {
                  const isSelected = index === selectedIndex;
                  return (
                    <button
                      key={hl.id}
                      ref={(el) => {
                        if (el) itemRefs.current.set(index, el);
                      }}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-75",
                        isSelected ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
                      )}
                      onMouseEnter={() => onSelectedIndexChange(index)}
                      onClick={(event) => onSelectHighlight?.(hl, event.shiftKey)}
                    >
                      <Highlighter size={12} className="shrink-0 text-muted" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">
                        {hl.quote || hl.label || "Highlight"}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        ) : effectiveMode === "templates" ? (
          <>
            <div className="flex items-center justify-between gap-2 px-2 py-1 text-2xs font-medium text-muted">
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-muted transition-colors hover:bg-tint hover:text-ink"
                onClick={() => onBackFromTemplates?.()}
              >
                <ArrowLeft size={11} aria-hidden="true" />
                <span>Back</span>
              </button>
              <span>Card templates</span>
            </div>
            {templatesLoading && templates.length === 0 ? (
              <div className="grid gap-1 p-1" role="status" aria-live="polite" aria-label="Loading templates">
                <Skeleton className="h-7 w-full" />
                <Skeleton className="h-7 w-full" />
              </div>
            ) : templates.length === 0 ? (
              <p className="m-0 px-2.5 py-3 text-center text-xs text-muted">
                No templates available
              </p>
            ) : (
              <div className="grid gap-0.5">
                {templates.map((template, index) => {
                  const isSelected = index === selectedIndex;
                  return (
                    <button
                      key={template.id}
                      ref={(el) => {
                        if (el) itemRefs.current.set(index, el);
                      }}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-75",
                        isSelected ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
                      )}
                      onMouseEnter={() => onSelectedIndexChange(index)}
                      onClick={() => onSelectTemplate?.(template)}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <FileText size={13} className="shrink-0 text-muted" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium">{template.label}</span>
                          {template.description && (
                            <span className="block truncate text-2xs text-muted">{template.description}</span>
                          )}
                        </span>
                      </span>
                      {template.source === "card" && (
                        <Badge variant="neutral">#template</Badge>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 px-2 py-1 text-2xs font-medium text-muted">
              <span>Insert block</span>
              {query.trim() && <span className="max-w-[140px] truncate">/{query.trim()}</span>}
            </div>

            {searchable && onQueryChange && (
              <div className="px-1 pb-1" onMouseDown={(e) => e.stopPropagation()}>
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(event) => {
                    onQueryChange(event.target.value);
                    onSelectedIndexChange(0);
                  }}
                  placeholder="Filter commands…"
                  aria-label="Filter slash commands"
                  className="h-7 w-full rounded-md border border-line bg-canvas px-2 text-xs text-ink placeholder:text-muted focus:border-accent focus:outline-none"
                />
              </div>
            )}

            {groupedCommands.length === 0 ? (
              <p className="m-0 px-2.5 py-3 text-center text-xs text-muted">
                No matching commands
              </p>
            ) : (
              <div className="space-y-1">
                {groupedCommands.map((group) => (
                  <MenuSection key={group.id} label={group.label}>
                    {group.items.map(({ command, index }) => {
                      const Icon = COMMAND_ICONS[command.id] ?? Code;
                      const isSelected = index === selectedIndex;
                      const shortcutHint = "shortcutHint" in command ? command.shortcutHint : undefined;
                      const isTable = command.id === "table";
                      return (
                        <div
                          key={command.id}
                          className={cn(
                            "flex w-full items-center gap-1 rounded-md transition-colors duration-75",
                            isSelected ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
                          )}
                          onMouseEnter={() => onSelectedIndexChange(index)}
                        >
                          <button
                            ref={(el) => {
                              if (el) itemRefs.current.set(index, el);
                            }}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left focus-visible:outline-none"
                            onClick={() => onSelectCommand(command)}
                          >
                            <Icon
                              size={13}
                              className={cn("shrink-0", isSelected ? "text-accent" : "text-muted")}
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-medium">{command.label}</span>
                              <span className="block truncate text-2xs text-muted">{command.description}</span>
                            </span>
                            {shortcutHint && !isTable && (
                              <span className="shrink-0 rounded border border-line bg-canvas px-1 py-0.5 font-mono text-2xs text-muted">
                                {shortcutHint}
                              </span>
                            )}
                          </button>

                          {isTable && (
                            <div className="flex shrink-0 items-center gap-0.5 pr-1">
                              {SLASH_TABLE_PRESETS.map((preset) => (
                                <button
                                  key={preset.label}
                                  type="button"
                                  aria-label={`Insert ${preset.label} table`}
                                  title={`Insert ${preset.label} table`}
                                  className="rounded border border-line bg-canvas px-1 py-0.5 text-2xs font-medium tabular-nums text-muted transition-colors hover:border-accent hover:text-ink"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    handleChooseTable(preset.rows, preset.cols, command);
                                  }}
                                >
                                  {preset.label}
                                </button>
                              ))}
                              <button
                                type="button"
                                aria-label="Custom table grid"
                                title="Custom table grid"
                                className="flex h-5 w-5 items-center justify-center rounded text-muted transition-colors hover:bg-canvas hover:text-ink"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setInternalTablePicker(true);
                                }}
                              >
                                <ChevronRight size={11} aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </MenuSection>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </FloatingRectPortal>
  );
}
