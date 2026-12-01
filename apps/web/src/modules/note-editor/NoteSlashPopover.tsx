import {
  ArrowLeft,
  CheckSquare,
  ChevronRight,
  Code,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Info,
  LayoutTemplate,
  List,
  ListOrdered,
  Minus,
  Sigma,
  Table,
  type LucideIcon,
} from "lucide-react";
import { Badge, FloatingRectPortal, Skeleton, cn } from "../../shared/ui";
import type { SlashCommand } from "./model/markdown-commands";
import type { NoteMentionAnchorRect } from "./NoteMentionPopover";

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

export type NoteSlashPopoverProps = {
  open: boolean;
  anchorRect: NoteMentionAnchorRect | null;
  query: string;
  commands: readonly SlashCommand[];
  selectedIndex: number;
  onSelectedIndexChange: (index: number) => void;
  onSelectCommand: (command: SlashCommand) => void;
  mode?: "commands" | "templates";
  templates?: readonly NoteTemplateItem[];
  templatesLoading?: boolean;
  onSelectTemplate?: (template: NoteTemplateItem) => void;
  onBackFromTemplates?: () => void;
};

const COMMAND_ICONS: Readonly<Record<string, LucideIcon>> = {
  h1: Heading1,
  h2: Heading2,
  h3: Heading3,
  task: CheckSquare,
  bullet: List,
  numbered: ListOrdered,
  callout: Info,
  toggle: ChevronRight,
  code: Code,
  math: Sigma,
  table: Table,
  divider: Minus,
  template: LayoutTemplate,
};

export function NoteSlashPopover({
  open,
  anchorRect,
  query,
  commands,
  selectedIndex,
  onSelectedIndexChange,
  onSelectCommand,
  mode = "commands",
  templates = BUILTIN_CARD_TEMPLATES,
  templatesLoading = false,
  onSelectTemplate,
  onBackFromTemplates,
}: NoteSlashPopoverProps) {
  if (!open || !anchorRect) {
    return null;
  }

  return (
    <FloatingRectPortal
      rect={anchorRect}
      width={280}
      height={260}
      placement="below"
      role="listbox"
      ariaLabel={mode === "templates" ? "Insert template" : "Insert block"}
      dataAttr={{ "data-note-slash-popover": "" }}
      className="w-[280px] max-h-[260px] overflow-y-auto overscroll-contain no-scrollbar"
    >
      {mode === "templates" ? (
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
          <div className="flex items-center justify-between px-2 py-1 text-2xs font-medium text-muted">
            <span>Insert block</span>
            {query.trim() && <span className="truncate max-w-[140px]">/{query.trim()}</span>}
          </div>

          {commands.length === 0 ? (
            <p className="m-0 px-2.5 py-3 text-center text-xs text-muted">
              No matching commands
            </p>
          ) : (
            <div className="grid gap-0.5">
              {commands.map((command, index) => {
                const Icon = COMMAND_ICONS[command.id] ?? Code;
                const isSelected = index === selectedIndex;
                return (
                  <button
                    key={command.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-75",
                      isSelected ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
                    )}
                    onMouseEnter={() => onSelectedIndexChange(index)}
                    onClick={() => onSelectCommand(command)}
                  >
                    <Icon size={13} className="shrink-0 text-muted" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium">{command.label}</span>
                      <span className="block truncate text-2xs text-muted">{command.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
    </FloatingRectPortal>
  );
}
