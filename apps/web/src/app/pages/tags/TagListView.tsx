import { useState } from "react";
import { Check, MapPin, Plus } from "lucide-react";
import {
  formatPropertyDisplayValue,
  type NoteSummary,
  type TagProperty,
} from "../../../modules/note-editor";
import { Badge, Button, CardKindIcon, Input, cn } from "../../../shared/ui";

export type TagListViewProps = {
  cards: readonly NoteSummary[];
  visibleProperties: readonly TagProperty[];
  resolveValue: (card: NoteSummary, prop: TagProperty) => unknown;
  cardTitleById: ReadonlyMap<string, string>;
  selectedIds: ReadonlySet<string>;
  onToggleSelect: (cardId: string) => void;
  onOpenCard: (cardId: string) => void;
  onPlaceCard?: (card: NoteSummary) => void;
  onCreateCard: (title?: string) => Promise<void>;
  creatingCard?: boolean;
};

export function TagListView({
  cards,
  visibleProperties,
  resolveValue,
  cardTitleById,
  selectedIds,
  onToggleSelect,
  onOpenCard,
  onPlaceCard,
  onCreateCard,
  creatingCard = false,
}: TagListViewProps) {
  const [draftTitle, setDraftTitle] = useState("");
  const selectionActive = selectedIds.size > 0;

  return (
    <div className="mx-auto w-full max-w-[960px] p-5">
      <div role="list" aria-label="Tag list" className="divide-y divide-line/60 rounded-lg border border-line/85 bg-surface">
        {cards.map((card) => {
          const selected = selectedIds.has(card.id);
          const title = card.label?.trim() || "Untitled card";

          return (
            <div
              key={card.id}
              role="listitem"
              data-tag-list-row={card.id}
              className={cn(
                "group flex items-center gap-2 px-3 py-2 transition-colors",
                selected ? "bg-tint/50" : "hover:bg-tint/25",
              )}
            >
              <button
                type="button"
                role="checkbox"
                aria-checked={selected}
                aria-label={`Select ${title}`}
                onClick={() => onToggleSelect(card.id)}
                className={cn(
                  "inline-flex size-5 shrink-0 items-center justify-center rounded transition-opacity focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent",
                  selected || selectionActive
                    ? "opacity-100"
                    : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                )}
              >
                <span
                  className={cn(
                    "inline-flex size-4 items-center justify-center rounded border transition-colors",
                    selected
                      ? "border-accent bg-accent text-button-text"
                      : "border-line bg-surface text-transparent hover:border-accent/60",
                  )}
                >
                  <Check size={11} strokeWidth={2.5} aria-hidden="true" />
                </span>
              </button>

              <button
                type="button"
                onClick={() => onOpenCard(card.id)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-2 focus-visible:outline-accent"
              >
                {card.kind && card.kind !== "note" && (
                  <CardKindIcon kind={card.kind} size={12} className="shrink-0 text-muted" />
                )}
                <span className="truncate text-nav font-medium text-ink">{title}</span>
              </button>

              <div className="flex shrink-0 items-center gap-2">
                {visibleProperties.map((prop) => {
                  const raw = resolveValue(card, prop);
                  const formatted = prop.kind === "rollup" || prop.kind === "formula"
                    ? (raw === null || raw === undefined || raw === "" ? "" : typeof raw === "boolean" ? (raw ? "Yes" : "No") : String(raw))
                    : formatPropertyDisplayValue(prop, raw, cardTitleById);
                  if (!formatted) return null;
                  return (
                    <Badge key={prop.id} variant="neutral" className="max-w-[140px] truncate tabular-nums" title={`${prop.name}: ${formatted}`}>
                      {formatted}
                    </Badge>
                  );
                })}

                {onPlaceCard && (
                  <button
                    type="button"
                    aria-label={`Place ${title} in workspace`}
                    title="Place in workspace"
                    onClick={() => onPlaceCard(card)}
                    className="inline-flex size-6 items-center justify-center rounded-md text-muted opacity-0 transition-opacity hover:bg-tint hover:text-ink group-hover:opacity-100 group-focus-within:opacity-100"
                  >
                    <MapPin size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          );
        })}

        <form
          className="flex items-center gap-2 px-3 py-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            const title = draftTitle.trim();
            if (!title) return;
            setDraftTitle("");
            void onCreateCard(title);
          }}
        >
          <Plus size={13} className="shrink-0 text-muted" aria-hidden="true" />
          <Input
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            placeholder="Quick add card… (press Enter)"
            aria-label="Quick add card to list"
            disabled={creatingCard}
            className="h-7 flex-1 border-transparent bg-transparent px-1 text-xs focus:border-line focus:bg-surface"
          />
          {draftTitle.trim() && (
            <Button type="submit" size="xs" variant="primary" disabled={creatingCard}>
              Add
            </Button>
          )}
        </form>
      </div>
    </div>
  );
}
