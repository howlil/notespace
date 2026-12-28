import { useState } from "react";
import { Check, MapPin, Plus } from "lucide-react";
import {
  formatPropertyDisplayValue,
  type NoteSummary,
  type TagProperty,
} from "../../../modules/note-editor";
import { Badge, Button, CardKindIcon, Input, cn } from "../../../shared/ui";

export type TagGalleryViewProps = {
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

export function TagGalleryView({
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
}: TagGalleryViewProps) {
  const [draftTitle, setDraftTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const selectionActive = selectedIds.size > 0;

  return (
    <div className="p-5">
      <div
        role="group"
        aria-label="Tag gallery"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
      >
        {cards.map((card) => {
          const selected = selectedIds.has(card.id);
          const title = card.label?.trim() || "Untitled card";
          const excerpt = card.excerpt?.trim() && card.excerpt.trim() !== title ? card.excerpt.trim() : "";

          return (
            <article
              key={card.id}
              data-tag-gallery-card={card.id}
              className={cn(
                "group relative flex min-h-[148px] flex-col rounded-lg border bg-surface transition-colors",
                selected
                  ? "border-accent bg-tint/40 ring-1 ring-inset ring-accent/25"
                  : "border-line/85 hover:border-accent/45 hover:bg-tint/15",
              )}
            >
              <button
                type="button"
                onClick={() => onOpenCard(card.id)}
                className="flex w-full min-w-0 flex-1 flex-col justify-start gap-2 rounded-lg p-3.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <div className="flex w-full items-start gap-1.5 pr-12">
                  {card.kind && card.kind !== "note" && (
                    <CardKindIcon kind={card.kind} size={12} className="mt-[3px] shrink-0 text-muted" />
                  )}
                  <span className="min-w-0 flex-1 line-clamp-2 break-words text-nav font-semibold leading-snug text-ink">
                    {title}
                  </span>
                </div>

                {excerpt && (
                  <p className="m-0 line-clamp-3 text-xs leading-relaxed text-muted">
                    {excerpt}
                  </p>
                )}

                {visibleProperties.length > 0 && (
                  <div className="mt-auto space-y-1 border-t border-line/60 pt-2">
                    {visibleProperties.map((prop) => {
                      const raw = resolveValue(card, prop);
                      const formatted = prop.kind === "rollup" || prop.kind === "formula"
                        ? (raw === null || raw === undefined || raw === "" ? "" : typeof raw === "boolean" ? (raw ? "Yes" : "No") : String(raw))
                        : formatPropertyDisplayValue(prop, raw, cardTitleById);
                      if (!formatted) return null;
                      return (
                        <div key={prop.id} className="flex items-center justify-between gap-2 text-2xs">
                          <span className="shrink-0 truncate text-muted">{prop.name}</span>
                          <span className="min-w-0 truncate font-medium text-ink tabular-nums">{formatted}</span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {card.tags && card.tags.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    {card.tags.slice(0, 3).map((tag) => (
                      <Badge key={tag.id} variant="neutral">#{tag.name}</Badge>
                    ))}
                    {card.tags.length > 3 && (
                      <span className="text-2xs text-muted">+{card.tags.length - 3}</span>
                    )}
                  </div>
                )}
              </button>

              <div className="absolute top-2 right-2 flex items-center gap-0.5">
                {onPlaceCard && (
                  <button
                    type="button"
                    aria-label={`Place ${title} in workspace`}
                    title="Place in workspace"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPlaceCard(card);
                    }}
                    className="inline-flex size-6 items-center justify-center rounded-md text-muted opacity-0 transition-opacity hover:bg-tint hover:text-ink group-hover:opacity-100 group-focus-within:opacity-100"
                  >
                    <MapPin size={12} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={selected}
                  aria-label={`Select ${title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleSelect(card.id);
                  }}
                  className={cn(
                    "inline-flex size-6 items-center justify-center rounded-md transition-opacity focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent",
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
              </div>
            </article>
          );
        })}

        <div className="flex min-h-[148px] flex-col justify-center rounded-lg border border-dashed border-line/85 bg-canvas/40 p-3.5">
          {adding ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                const title = draftTitle.trim();
                setDraftTitle("");
                setAdding(false);
                void onCreateCard(title || undefined);
              }}
            >
              <Input
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="Card title…"
                aria-label="New gallery card title"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setAdding(false);
                    setDraftTitle("");
                  }
                }}
                className="h-7 text-xs"
              />
              <div className="flex items-center gap-1.5">
                <Button type="submit" size="xs" variant="primary" disabled={creatingCard}>
                  Add card
                </Button>
                <Button type="button" size="xs" variant="ghost" onClick={() => { setAdding(false); setDraftTitle(""); }}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              disabled={creatingCard}
              onClick={() => setAdding(true)}
              className="flex h-full w-full flex-col items-center justify-center gap-1 rounded-md text-xs font-medium text-muted transition-colors hover:text-ink"
            >
              <Plus size={16} aria-hidden="true" />
              <span>New card</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
