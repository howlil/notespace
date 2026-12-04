import { useState } from "react";
import { Trash2, X } from "lucide-react";
import { TagPropertyValueCell, type TagProperty } from "../../modules/note-editor";
import { Button, ConfirmDialog, IconButton } from "../../shared/ui";

type TagBulkActionBarProps = {
  selectedCount: number;
  loadedCount: number;
  tagOptions: ReadonlyArray<{ id: string; label: string }>;
  properties: readonly TagProperty[];
  cardTitles: ReadonlyMap<string, string>;
  busy: boolean;
  onSelectAll: () => void;
  onClear: () => void;
  onChangeTags: (addTagIds: string[], removeTagIds: string[]) => void;
  onSetProperty: (propertyId: string, value: unknown) => void;
  onTrash: () => void;
};

const SELECT_CLASS = "h-7 max-w-44 rounded-md border border-line bg-canvas px-1.5 text-xs text-ink";

export function TagBulkActionBar({
  selectedCount,
  loadedCount,
  tagOptions,
  properties,
  cardTitles,
  busy,
  onSelectAll,
  onClear,
  onChangeTags,
  onSetProperty,
  onTrash,
}: TagBulkActionBarProps) {
  const [tagId, setTagId] = useState("");
  const [propertyId, setPropertyId] = useState("");
  const [value, setValue] = useState<unknown>(null);
  const [confirmingTrash, setConfirmingTrash] = useState(false);
  const property = properties.find((p) => p.id === propertyId) ?? null;

  return (
    <div
      role="toolbar"
      aria-label="Bulk card actions"
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-tint px-5 py-1.5 text-xs text-ink"
    >
      <div className="flex items-center gap-1.5">
        <span className="font-medium tabular-nums">{selectedCount} selected</span>
        {selectedCount < loadedCount ? (
          <Button size="xs" variant="ghost" onClick={onSelectAll}>Select all {loadedCount}</Button>
        ) : null}
        <IconButton size="sm" aria-label="Clear selection" onClick={onClear}>
          <X className="size-3.5" aria-hidden="true" />
        </IconButton>
      </div>

      <div className="flex items-center gap-1.5">
        <select aria-label="Tag to add or remove" value={tagId} onChange={(e) => setTagId(e.target.value)} className={SELECT_CLASS}>
          <option value="">Tag…</option>
          {tagOptions.map((tag) => (
            <option key={tag.id} value={tag.id}>{tag.label}</option>
          ))}
        </select>
        <Button size="xs" variant="secondary" disabled={busy || !tagId} onClick={() => onChangeTags([tagId], [])}>
          Add tag
        </Button>
        <Button size="xs" variant="secondary" disabled={busy || !tagId} onClick={() => onChangeTags([], [tagId])}>
          Remove tag
        </Button>
      </div>

      {properties.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            aria-label="Property to set"
            value={property?.id ?? ""}
            onChange={(e) => {
              const next = properties.find((p) => p.id === e.target.value);
              setPropertyId(next?.id ?? "");
              setValue(next?.kind === "checkbox" ? false : null);
            }}
            className={SELECT_CLASS}
          >
            <option value="">Property…</option>
            {properties.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          {property ? (
            <>
              <TagPropertyValueCell
                key={property.id}
                property={property}
                value={value}
                compact
                cardTitles={cardTitles}
                onCommit={setValue}
              />
              <Button size="xs" variant="secondary" disabled={busy} onClick={() => onSetProperty(property.id, value)}>
                {value === null || value === "" ? "Clear value" : "Set value"}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      <Button size="xs" variant="ghost" className="ml-auto text-danger" disabled={busy} onClick={() => setConfirmingTrash(true)}>
        <Trash2 className="size-3.5" aria-hidden="true" />
        <span>Move to Trash</span>
      </Button>

      <ConfirmDialog
        open={confirmingTrash}
        title={`Move ${selectedCount} ${selectedCount === 1 ? "card" : "cards"} to Trash?`}
        description="You can restore them from Trash."
        confirmLabel="Move to Trash"
        onOpenChange={setConfirmingTrash}
        onConfirm={() => {
          setConfirmingTrash(false);
          onTrash();
        }}
      />
    </div>
  );
}
