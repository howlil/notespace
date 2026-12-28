import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "@tanstack/react-router";
import { Check, ExternalLink, Link2, Mail, Phone, Plus, X } from "lucide-react";
import { noteFirstLine } from "../../../entities/note";
import { listNotes, type NoteSummary } from "../../../platform/api/note-api";
import {
  createTagProperty,
  getNoteProperties,
  putCardPropertyValue,
  updateTagProperty,
  type CardPropertyValue,
  type TagProperty,
  type TagPropertyKind,
  type TagPropertyOption,
} from "../../../platform/api/tag-api";
import { Button, Input, cn, computeFloatingRectPosition, type FloatingAnchorRect } from "../../../shared/ui";
import { TAG_OPTION_COLORS, TAG_PROPERTY_KINDS } from "../model/tag-database/tag-database";
import { useNoteSurfaceActions } from "../surfaces/note-surface-actions";
import { useCanvasNoteSnapshot, useSharedNoteStore } from "../store/use-note-store";

function optionToneClasses(colorId: string) {
  return TAG_OPTION_COLORS.find((c) => c.id === colorId) ?? TAG_OPTION_COLORS[0];
}

function InlineAddOptionTrigger({
  property,
  compact,
  smallInput = false,
  onUpdatePropertyOptions,
  onOptionCreated,
}: {
  property: TagProperty;
  compact: boolean;
  smallInput?: boolean;
  onUpdatePropertyOptions?: (nextOptions: TagPropertyOption[]) => Promise<void> | void;
  onOptionCreated: (createdOptionId: string) => Promise<void> | void;
}) {
  const [addingOption, setAddingOption] = useState(false);
  const [newOptionLabel, setNewOptionLabel] = useState("");
  const [savingOption, setSavingOption] = useState(false);

  if (!onUpdatePropertyOptions || compact) return null;

  if (!addingOption) {
    return (
      <button
        type="button"
        title="Add option"
        onClick={() => setAddingOption(true)}
        className="inline-flex size-5 items-center justify-center rounded text-muted hover:bg-tint hover:text-ink"
      >
        <Plus size={11} aria-hidden="true" />
      </button>
    );
  }

  return (
    <form
      className="flex items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        const label = newOptionLabel.trim();
        if (!label || savingOption) return;
        const opt: TagPropertyOption = {
          id: `opt-${Date.now().toString(36)}`,
          label,
          color: TAG_OPTION_COLORS[property.options.length % TAG_OPTION_COLORS.length].id,
        };
        setSavingOption(true);
        void (async () => {
          try {
            await onUpdatePropertyOptions([...property.options, opt]);
            await onOptionCreated(opt.id);
            setNewOptionLabel("");
            setAddingOption(false);
          } finally {
            setSavingOption(false);
          }
        })();
      }}
    >
      <input
        type="text"
        value={newOptionLabel}
        disabled={savingOption}
        onChange={(e) => setNewOptionLabel(e.target.value)}
        placeholder="Option"
        autoFocus
        onBlur={() => {
          if (!savingOption) setAddingOption(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            setAddingOption(false);
          }
        }}
        className={cn(
          "w-20 rounded border border-line bg-surface text-ink focus:border-accent focus:outline-none disabled:opacity-50",
          smallInput ? "h-5 px-1 text-2xs" : "h-6 px-1.5 text-xs",
        )}
      />
    </form>
  );
}

function RelationPropertyCell({
  selectedIds,
  cardTitles,
  onOpenCard,
  onCommit,
}: {
  selectedIds: string[];
  cardTitles?: ReadonlyMap<string, string>;
  onOpenCard?: (noteId: string) => void;
  onCommit: (nextValue: unknown) => Promise<void> | void;
}) {
  const router = useRouter({ warn: false });
  const surfaceActions = useNoteSurfaceActions();
  const store = useSharedNoteStore();
  const snapshot = useCanvasNoteSnapshot(store);
  const [relationQuery, setRelationQuery] = useState("");
  const [relationOpen, setRelationOpen] = useState(false);
  const [relationResults, setRelationResults] = useState<NoteSummary[]>([]);
  const [pickedTitles, setPickedTitles] = useState<Record<string, string>>({});
  const [anchorRect, setAnchorRect] = useState<FloatingAnchorRect | null>(null);
  const linkButtonRef = useRef<HTMLButtonElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const missingIds = selectedIds.filter(
      (id) => id && !cardTitles?.has(id) && !pickedTitles[id] && !snapshot.entries[id],
    );
    if (missingIds.length > 0) {
      store.ensure(missingIds);
    }
  }, [cardTitles, pickedTitles, selectedIds, snapshot.entries, store]);

  useEffect(() => {
    if (!relationOpen) return undefined;
    let active = true;
    const timer = window.setTimeout(() => {
      void listNotes({ q: relationQuery.trim() || undefined, limit: 8 })
        .then((items) => {
          if (active) setRelationResults(items);
        })
        .catch(() => {
          if (active) setRelationResults([]);
        });
    }, 80);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [relationOpen, relationQuery]);

  useEffect(() => {
    if (!relationOpen) return undefined;
    const syncRect = () => {
      const rect = linkButtonRef.current?.getBoundingClientRect();
      if (rect) {
        setAnchorRect({ top: rect.top, left: rect.left, bottom: rect.bottom });
      }
    };
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (portalRef.current?.contains(target) || linkButtonRef.current?.contains(target))) {
        return;
      }
      setRelationOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setRelationOpen(false);
        linkButtonRef.current?.focus();
      }
    };
    window.addEventListener("scroll", syncRect, true);
    window.addEventListener("resize", syncRect);
    document.addEventListener("mousedown", handleMouseDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("scroll", syncRect, true);
      window.removeEventListener("resize", syncRect);
      document.removeEventListener("mousedown", handleMouseDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [relationOpen]);

  const resolveCardTitle = (id: string): string => {
    const explicit = cardTitles?.get(id)?.trim();
    if (explicit) return explicit;
    const picked = pickedTitles[id]?.trim();
    if (picked) return picked;
    const entry = snapshot.entries[id];
    if (entry?.status === "ready" || entry?.status === "trashed") {
      return noteFirstLine(entry.note.document).trim() || "Untitled card";
    }
    if (entry?.status === "missing") return "Missing card";
    if (entry?.status === "failed") return "Unavailable card";
    return "Loading…";
  };

  const openRelatedCard = (id: string, altKey: boolean) => {
    if (altKey && surfaceActions.openInSideCards) {
      surfaceActions.openInSideCards(id);
      return;
    }
    if (onOpenCard) {
      onOpenCard(id);
      return;
    }
    if (router) {
      void router.navigate({ to: "/cards/$noteId", params: { noteId: id } });
      return;
    }
    surfaceActions.openInSideCards?.(id);
  };

  const portalPos = anchorRect
    ? computeFloatingRectPosition(anchorRect, { width: 224, height: 196, placement: "below" })
    : null;

  return (
    <div className="flex flex-wrap items-center gap-1">
      {selectedIds.map((id) => {
        const label = resolveCardTitle(id);
        return (
          <span
            key={id}
            className="inline-flex items-center gap-1 rounded bg-tint px-1.5 py-0.5 text-2xs font-medium text-ink"
          >
            <button
              type="button"
              title={`Open ${label}`}
              onClick={(event) => {
                event.stopPropagation();
                openRelatedCard(id, event.altKey);
              }}
              className="inline-flex max-w-[140px] items-center gap-1 truncate text-left text-ink transition-colors hover:text-accent hover:underline"
            >
              <Link2 size={10} className="shrink-0 text-muted" aria-hidden="true" />
              <span className="truncate">{label}</span>
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                const next = selectedIds.filter((item) => item !== id);
                void onCommit(next.length > 0 ? next : null);
              }}
              className="text-muted hover:text-danger"
              aria-label={`Remove relation ${label}`}
            >
              ×
            </button>
          </span>
        );
      })}
      <button
        ref={linkButtonRef}
        type="button"
        aria-expanded={relationOpen}
        aria-haspopup="listbox"
        onClick={() => {
          if (relationOpen) {
            setRelationOpen(false);
            return;
          }
          const rect = linkButtonRef.current?.getBoundingClientRect();
          if (rect) {
            setAnchorRect({ top: rect.top, left: rect.left, bottom: rect.bottom });
          }
          setRelationQuery("");
          setRelationOpen(true);
        }}
        className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-2xs text-muted hover:bg-tint hover:text-ink"
      >
        <Plus size={10} aria-hidden="true" />
        <span>Link</span>
      </button>
      {relationOpen && portalPos && typeof document !== "undefined" && createPortal(
        <div
          ref={portalRef}
          role="dialog"
          aria-label="Link card"
          style={{ top: portalPos.top, left: portalPos.left }}
          onMouseDown={(event) => event.stopPropagation()}
          className="fixed z-[var(--z-popover)] w-56 rounded-lg border border-line bg-surface p-1.5 text-ink"
        >
          <input
            type="text"
            value={relationQuery}
            onChange={(e) => setRelationQuery(e.target.value)}
            placeholder="Find card…"
            aria-label="Search cards to link"
            autoFocus
            className="mb-1 h-6 w-full rounded border border-line bg-canvas px-1.5 text-xs text-ink focus:border-accent focus:outline-none"
          />
          <div role="listbox" aria-label="Matching cards" className="max-h-36 space-y-0.5 overflow-y-auto no-scrollbar">
            {relationResults.length === 0 ? (
              <div className="px-1.5 py-2 text-center text-2xs text-muted">No matching cards</div>
            ) : (
              relationResults.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={selectedIds.includes(item.id)}
                  onClick={() => {
                    const itemLabel = item.label?.trim() || "Untitled card";
                    setPickedTitles((prev) => ({ ...prev, [item.id]: itemLabel }));
                    if (!selectedIds.includes(item.id)) {
                      void onCommit([...selectedIds, item.id]);
                    }
                    setRelationOpen(false);
                  }}
                  className="flex w-full items-center truncate rounded px-1.5 py-1 text-left text-xs text-ink hover:bg-tint"
                >
                  {item.label || "Untitled card"}
                </button>
              ))
            )}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

function MultiSelectPropertyCell({
  property,
  selectedIds,
  compact,
  onCommit,
  onUpdatePropertyOptions,
}: {
  property: TagProperty;
  selectedIds: string[];
  compact: boolean;
  onCommit: (nextValue: unknown) => Promise<void> | void;
  onUpdatePropertyOptions?: (nextOptions: TagPropertyOption[]) => Promise<void> | void;
}) {
  const [open, setOpen] = useState(false);
  const [anchorRect, setAnchorRect] = useState<FloatingAnchorRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const syncRect = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (rect) {
        setAnchorRect({ top: rect.top, left: rect.left, bottom: rect.bottom });
      }
    };
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (portalRef.current?.contains(target) || triggerRef.current?.contains(target))) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("scroll", syncRect, true);
    window.addEventListener("resize", syncRect);
    document.addEventListener("mousedown", handleMouseDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("scroll", syncRect, true);
      window.removeEventListener("resize", syncRect);
      document.removeEventListener("mousedown", handleMouseDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  const toggleOption = (optId: string) => {
    const active = selectedIds.includes(optId);
    const next = active ? selectedIds.filter((id) => id !== optId) : [...selectedIds, optId];
    void onCommit(next.length > 0 ? next : null);
  };

  const selectedOptions = selectedIds
    .map((id) => property.options.find((o) => o.id === id))
    .filter((o): o is TagPropertyOption => Boolean(o));

  const portalPos = anchorRect
    ? computeFloatingRectPosition(anchorRect, { width: 204, height: Math.min(240, 44 + property.options.length * 28), placement: "below" })
    : null;

  return (
    <div className="flex flex-wrap items-center gap-1">
      {selectedOptions.map((opt) => {
        const tone = optionToneClasses(opt.color);
        return (
          <span
            key={opt.id}
            className={cn(
              "inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-2xs font-medium",
              tone.bg,
              tone.text,
            )}
          >
            <span className="max-w-[110px] truncate">{opt.label}</span>
            <button
              type="button"
              aria-label={`Remove ${opt.label}`}
              onClick={(event) => {
                event.stopPropagation();
                toggleOption(opt.id);
              }}
              className="opacity-70 transition-opacity hover:opacity-100"
            >
              <X className="size-2.5" aria-hidden="true" />
            </button>
          </span>
        );
      })}
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Edit ${property.name}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          if (open) {
            setOpen(false);
          } else {
            const rect = event.currentTarget.getBoundingClientRect();
            setAnchorRect({ top: rect.top, left: rect.left, bottom: rect.bottom });
            setOpen(true);
          }
        }}
        className="inline-flex h-5 items-center gap-0.5 rounded border border-dashed border-line px-1.5 text-2xs text-muted transition-colors hover:border-accent hover:text-ink"
      >
        <Plus className="size-2.5" aria-hidden="true" />
        {selectedOptions.length === 0 && <span>Add</span>}
      </button>

      {open && portalPos && typeof document !== "undefined" && createPortal(
        <div
          ref={portalRef}
          role="listbox"
          aria-multiselectable="true"
          aria-label={`Select ${property.name}`}
          style={{
            position: "fixed",
            top: portalPos.top,
            left: portalPos.left,
            width: 204,
          }}
          className="z-[var(--z-popover)] rounded-lg border border-line bg-surface p-1.5"
        >
          <div className="max-h-48 space-y-0.5 overflow-y-auto no-scrollbar">
            {property.options.length === 0 ? (
              <div className="px-2 py-1.5 text-2xs text-muted">No options yet</div>
            ) : (
              property.options.map((opt) => {
                const active = selectedIds.includes(opt.id);
                const tone = optionToneClasses(opt.color);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => toggleOption(opt.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-tint"
                  >
                    <span className={cn("truncate rounded px-1.5 py-0.5 text-2xs font-medium", tone.bg, tone.text)}>
                      {opt.label}
                    </span>
                    {active && <Check className="size-3 shrink-0 text-accent" aria-hidden="true" />}
                  </button>
                );
              })
            )}
          </div>
          {onUpdatePropertyOptions && !compact && (
            <div className="mt-1 border-t border-line/70 pt-1">
              <InlineAddOptionTrigger
                property={property}
                compact={false}
                smallInput
                onUpdatePropertyOptions={onUpdatePropertyOptions}
                onOptionCreated={(createdOptionId) => onCommit([...selectedIds, createdOptionId])}
              />
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

export function TagPropertyValueCell({
  property,
  value,
  compact = false,
  wrap = false,
  cardTitles,
  onOpenCard,
  onCommit,
  onUpdatePropertyOptions,
}: {
  property: TagProperty;
  value: unknown;
  compact?: boolean;
  wrap?: boolean;
  cardTitles?: ReadonlyMap<string, string>;
  onOpenCard?: (noteId: string) => void;
  onCommit: (nextValue: unknown) => Promise<void> | void;
  onUpdatePropertyOptions?: (nextOptions: TagPropertyOption[]) => Promise<void> | void;
}) {
  const [textDraft, setTextDraft] = useState<string>(value === null || value === undefined ? "" : String(value));
  // Escape abandons the typed draft: the blur it causes must not commit it.
  const cancelledRef = useRef(false);

  useEffect(() => {
    if (
      property.kind !== "select"
      && property.kind !== "multi_select"
      && property.kind !== "checkbox"
      && property.kind !== "relation"
      && property.kind !== "rollup"
      && property.kind !== "formula"
    ) {
      setTextDraft(value === null || value === undefined ? "" : String(value));
    }
  }, [property.kind, value]);

  if (property.kind === "rollup" || property.kind === "formula") {
    const empty = value === null || value === undefined || value === "";
    const text = empty ? "—" : typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);
    const isErr = text === "#ERR" || text === "#CYCLE";
    return (
      <span
        className={cn(
          "inline-block max-w-full text-xs tabular-nums",
          wrap ? "whitespace-normal break-words" : "truncate",
          isErr ? "font-medium text-danger" : empty ? "text-muted/60" : "text-ink",
        )}
        title={isErr ? "Check property configuration" : text}
      >
        {text}
      </span>
    );
  }

  if (property.kind === "checkbox") {
    return (
      <label className="inline-flex cursor-pointer items-center gap-1.5">
        <input
          type="checkbox"
          checked={value === true}
          onChange={(e) => void onCommit(e.target.checked)}
          className="size-3.5 cursor-pointer accent-accent"
          aria-label={property.name}
        />
      </label>
    );
  }

  if (property.kind === "select") {
    const selectedId = typeof value === "string" ? value : "";
    const selectedOpt = property.options.find((o) => o.id === selectedId);
    const tone = optionToneClasses(selectedOpt?.color ?? "neutral");
    return (
      <div className="flex flex-wrap items-center gap-1">
        <select
          aria-label={property.name}
          value={selectedId}
          onChange={(e) => void onCommit(e.target.value || null)}
          className={cn(
            "h-6 max-w-full rounded border border-line/70 px-1.5 text-xs font-medium focus:border-accent focus:outline-none",
            selectedOpt ? `${tone.bg} ${tone.text}` : "bg-canvas text-muted",
          )}
        >
          <option value="">Empty</option>
          {property.options.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
        <InlineAddOptionTrigger
          property={property}
          compact={compact}
          onUpdatePropertyOptions={onUpdatePropertyOptions}
          onOptionCreated={(createdOptionId) => onCommit(createdOptionId)}
        />
      </div>
    );
  }

  if (property.kind === "multi_select") {
    const selectedIds = Array.isArray(value) ? value.map(String) : [];
    return (
      <MultiSelectPropertyCell
        property={property}
        selectedIds={selectedIds}
        compact={compact}
        onCommit={onCommit}
        onUpdatePropertyOptions={onUpdatePropertyOptions}
      />
    );
  }

  if (property.kind === "relation") {
    const selectedIds = Array.isArray(value) ? value.map(String) : typeof value === "string" && value ? [value] : [];
    return (
      <RelationPropertyCell
        selectedIds={selectedIds}
        cardTitles={cardTitles}
        onOpenCard={onOpenCard}
        onCommit={onCommit}
      />
    );
  }

  const inputType = property.kind === "number"
    ? "number"
    : property.kind === "date"
      ? "date"
      : property.kind === "url"
        ? "url"
        : property.kind === "email"
          ? "email"
          : property.kind === "phone"
            ? "tel"
            : "text";

  const commitDraft = () => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      return;
    }
    const trimmed = textDraft.trim();
    if (!trimmed) {
      if (value !== null && value !== undefined && value !== "") {
        void onCommit(null);
      }
      return;
    }
    if (property.kind === "number") {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n !== value) {
        void onCommit(n);
      }
      return;
    }
    if (trimmed !== String(value ?? "")) {
      void onCommit(trimmed);
    }
  };

  const safeExternalUrl = (() => {
    if (property.kind !== "url") return null;
    const raw = textDraft.trim();
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
    } catch {
      return null;
    }
  })();

  return (
    <div className="flex items-center gap-1">
      <input
        type={inputType}
        aria-label={property.name}
        value={textDraft}
        placeholder="Empty"
        onChange={(e) => setTextDraft(e.target.value)}
        onBlur={commitDraft}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            cancelledRef.current = true;
            setTextDraft(value === null || value === undefined ? "" : String(value));
            e.currentTarget.blur();
          }
        }}
        className="h-6 min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 text-xs text-ink placeholder:text-muted/60 hover:border-line/70 focus:border-accent focus:bg-surface focus:outline-none"
      />
      {property.kind === "url" && safeExternalUrl && (
        <a
          href={safeExternalUrl}
          target="_blank"
          rel="noopener noreferrer"
          title="Open URL"
          className="text-muted hover:text-accent"
        >
          <ExternalLink size={11} aria-hidden="true" />
        </a>
      )}
      {property.kind === "url" && textDraft.trim() && !safeExternalUrl && (
        <span
          title="Only http:// and https:// URLs can be opened"
          className="text-2xs text-danger"
        >
          Invalid
        </span>
      )}
      {property.kind === "email" && textDraft.trim() && (
        <a href={`mailto:${textDraft.trim()}`} title="Send email" className="text-muted hover:text-accent">
          <Mail size={11} aria-hidden="true" />
        </a>
      )}
      {property.kind === "phone" && textDraft.trim() && (
        <a href={`tel:${textDraft.trim()}`} title="Call" className="text-muted hover:text-accent">
          <Phone size={11} aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

export function CardTagPropertiesSection({
  noteId,
  tagIdsKey,
  firstTagId,
  cardTitles,
  onOpenCard,
}: {
  noteId: string;
  tagIdsKey: string;
  firstTagId?: string;
  cardTitles?: ReadonlyMap<string, string>;
  onOpenCard?: (noteId: string) => void;
}) {
  const [properties, setProperties] = useState<TagProperty[]>([]);
  const [values, setValues] = useState<CardPropertyValue[]>([]);
  const [addingOpen, setAddingOpen] = useState(false);
  const [newPropName, setNewPropName] = useState("");
  const [newPropKind, setNewPropKind] = useState<TagPropertyKind>("text");

  const reload = useCallback(() => {
    if (!noteId || !tagIdsKey) {
      setProperties([]);
      setValues([]);
      return;
    }
    void getNoteProperties(noteId)
      .then((res) => {
        setProperties(res.properties ?? []);
        setValues(res.values ?? []);
      })
      .catch(() => {
        setProperties([]);
        setValues([]);
      });
  }, [noteId, tagIdsKey]);

  useEffect(() => {
    reload();
  }, [reload]);

  const valueByPropId = useMemo(() => {
    const map = new Map<string, unknown>();
    for (const v of values) map.set(v.propertyId, v.value);
    return map;
  }, [values]);

  if (!tagIdsKey) return null;
  if (properties.length === 0 && !firstTagId) return null;

  return (
    <div className="mt-2 space-y-1.5 rounded-lg border border-line/70 bg-canvas/50 p-2.5" data-card-properties="">
      {properties.map((prop) => (
        <div key={prop.id} className="grid grid-cols-[120px_1fr] items-center gap-2 text-xs">
          <span className="truncate font-medium text-muted" title={prop.name}>
            {prop.name}
          </span>
          <TagPropertyValueCell
            property={prop}
            value={valueByPropId.get(prop.id) ?? null}
            cardTitles={cardTitles}
            onOpenCard={onOpenCard}
            onCommit={async (nextValue) => {
              const saved = await putCardPropertyValue(noteId, prop.id, nextValue);
              setValues((prev) => [
                ...prev.filter((item) => item.propertyId !== prop.id),
                saved,
              ]);
            }}
            onUpdatePropertyOptions={async (nextOptions) => {
              const updated = await updateTagProperty(prop.tagId, prop.id, { options: nextOptions });
              setProperties((prev) => prev.map((p) => (p.id === prop.id ? updated : p)));
            }}
          />
        </div>
      ))}

      {firstTagId && (
        addingOpen ? (
          <form
            className="flex flex-wrap items-center gap-1.5 pt-1"
            onSubmit={(e) => {
              e.preventDefault();
              const trimmed = newPropName.trim();
              if (!trimmed) return;
              void createTagProperty(firstTagId, { name: trimmed, kind: newPropKind })
                .then((created) => {
                  setProperties((prev) => [...prev, created]);
                  setNewPropName("");
                  setAddingOpen(false);
                });
            }}
          >
            <Input
              value={newPropName}
              onChange={(e) => setNewPropName(e.target.value)}
              placeholder="Property name"
              className="h-6 w-32 text-xs"
              autoFocus
            />
            <select
              value={newPropKind}
              onChange={(e) => setNewPropKind(e.target.value as TagPropertyKind)}
              className="h-6 rounded border border-line bg-surface px-1.5 text-xs text-ink"
            >
              {TAG_PROPERTY_KINDS.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {k.label}
                </option>
              ))}
            </select>
            <Button type="submit" size="xs" variant="primary">Add</Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => setAddingOpen(false)}>Cancel</Button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setAddingOpen(true)}
            className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-2xs font-medium text-muted hover:bg-tint hover:text-ink"
          >
            <Plus size={11} aria-hidden="true" />
            <span>Add property</span>
          </button>
        )
      )}
    </div>
  );
}
