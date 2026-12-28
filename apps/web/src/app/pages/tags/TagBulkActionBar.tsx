import { useMemo, useState } from "react";
import { MapPin, Trash2, X } from "lucide-react";
import { TagPropertyValueCell, type TagProperty } from "../../../modules/note-editor";
import { Button, ConfirmDialog, IconButton, SelectMenu } from "../../../shared/ui";

type TagBulkActionBarProps = {
  selectedCount: number;
  loadedCount: number;
  tagOptions: ReadonlyArray<{ id: string; label: string }>;
  properties: readonly TagProperty[];
  cardTitles: ReadonlyMap<string, string>;
  busy: boolean;
  onSelectAll: () => void;
  onClear: () => void;
  onPlace?: () => void;
  onChangeTags: (addTagIds: string[], removeTagIds: string[]) => void;
  onSetProperty: (propertyId: string, value: unknown) => void;
  onTrash: () => void;
};

export function TagBulkActionBar({
  selectedCount,
  loadedCount,
  tagOptions,
  properties,
  cardTitles,
  busy,
  onSelectAll,
  onClear,
  onPlace,
  onChangeTags,
  onSetProperty,
  onTrash,
}: TagBulkActionBarProps) {
  const [tagId, setTagId] = useState("");
  const [propertyId, setPropertyId] = useState("");
  const [value, setValue] = useState<unknown>(null);
  const [confirmingTrash, setConfirmingTrash] = useState(false);
  const editableProperties = useMemo(
    () => properties.filter((p) => p.kind !== "rollup" && p.kind !== "formula"),
    [properties],
  );
  const property = editableProperties.find((p) => p.id === propertyId) ?? null;

  const tagMenuOptions = useMemo(
    () => [
      { value: "", label: "Tag…" },
      ...tagOptions.map((tag) => ({ value: tag.id, label: tag.label })),
    ],
    [tagOptions],
  );

  const propertyMenuOptions = useMemo(
    () => [
      { value: "", label: "Property…" },
      ...editableProperties.map((p) => ({ value: p.id, label: p.name })),
    ],
    [editableProperties],
  );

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
        <IconButton size="xs" aria-label="Clear selection" onClick={onClear}>
          <X className="size-3.5" aria-hidden="true" />
        </IconButton>
      </div>

      {onPlace ? (
        <Button size="xs" variant="secondary" disabled={busy} onClick={onPlace}>
          <MapPin className="size-3.5" aria-hidden="true" />
          <span>Place in workspace</span>
        </Button>
      ) : null}

      <div className="flex items-center gap-1.5">
        <SelectMenu
          aria-label="Tag to add or remove"
          size="xs"
          value={tagId}
          onChange={setTagId}
          options={tagMenuOptions}
          className="max-w-44"
        />
        <Button size="xs" variant="secondary" disabled={busy || !tagId} onClick={() => onChangeTags([tagId], [])}>
          Add tag
        </Button>
        <Button size="xs" variant="secondary" disabled={busy || !tagId} onClick={() => onChangeTags([], [tagId])}>
          Remove tag
        </Button>
      </div>

      {editableProperties.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <SelectMenu
            aria-label="Property to set"
            size="xs"
            value={property?.id ?? ""}
            onChange={(nextId) => {
              const next = editableProperties.find((p) => p.id === nextId);
              setPropertyId(next?.id ?? "");
              setValue(next?.kind === "checkbox" ? false : null);
            }}
            options={propertyMenuOptions}
            className="max-w-44"
          />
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
