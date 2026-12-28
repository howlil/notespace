import { useEffect, useMemo, useRef, useState } from "react";
import { Filter, Plus, X } from "lucide-react";
import { subscribeLibraryChanges } from "../../../platform/api/library-invalidation";
import {
  listTagProperties,
  type Tag,
  type TagFilterGroup,
  type TagFilterOperator,
  type TagFilterRule,
  type TagProperty,
} from "../../../platform/api/tag-api";
import { AnchoredPopover, Button, IconButton, Input, SelectMenu, type SelectMenuOption } from "../../../shared/ui";
import { SYSTEM_FILTER_FIELDS, operatorNeedsValue, operatorsForField } from "../model/tag-database/tag-database";

export type CardFilterMenuProps = {
  value: TagFilterGroup;
  onChange: (next: TagFilterGroup) => void;
  /** Number of complete rules currently narrowing the list. */
  activeCount: number;
  /** Tags the library is filtered by: only their properties are offered (Heptabase v1.111). */
  filteredTagIds: readonly string[];
  tags: readonly Tag[];
};

const CONJUNCTION_OPTIONS: ReadonlyArray<SelectMenuOption> = [
  { value: "and", label: "All rules" },
  { value: "or", label: "Any rule" },
];

let ruleSeq = 0;
function newRuleId(): string {
  ruleSeq += 1;
  return `cflt_${Date.now().toString(36)}_${ruleSeq}`;
}

/**
 * Card Library filter by built-in dates/title and Tag properties. Rules use the Tag Database
 * semantics and are evaluated by the server; half-filled rules are ignored until completed.
 */
export function CardFilterMenu({ value, onChange, activeCount, filteredTagIds, tags }: CardFilterMenuProps) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [properties, setProperties] = useState<TagProperty[]>([]);

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    const load = () => {
      void listTagProperties()
        .then((next) => { if (alive) setProperties(next); })
        .catch(() => undefined);
    };
    load();
    const unsubscribe = subscribeLibraryChanges(load);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [open]);

  const tagNameById = useMemo(() => new Map(tags.map((tag) => [tag.id, tag.name])), [tags]);
  const propertiesById = useMemo(() => new Map(properties.map((p) => [p.id, p])), [properties]);
  const offeredProperties = useMemo(() => {
    const scoped = filteredTagIds.length > 0
      ? properties.filter((p) => filteredTagIds.includes(p.tagId))
      : properties;
    // Keep a property a rule already uses, even when the tag filter changed since.
    const used = new Set(value.rules.map((r) => r.field));
    const extra = properties.filter((p) => used.has(p.id) && !scoped.includes(p));
    return [...scoped, ...extra];
  }, [filteredTagIds, properties, value.rules]);

  const propertyGroups = useMemo(() => {
    const groups = new Map<string, TagProperty[]>();
    for (const prop of offeredProperties) {
      const bucket = groups.get(prop.tagId);
      if (bucket) bucket.push(prop);
      else groups.set(prop.tagId, [prop]);
    }
    return [...groups.entries()].map(([tagId, props]) => ({
      tagId,
      label: `#${tagNameById.get(tagId) ?? "Tag"}`,
      props,
    }));
  }, [offeredProperties, tagNameById]);

  const updateRule = (index: number, patch: Partial<TagFilterRule>) => {
    onChange({ ...value, rules: value.rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)) });
  };

  const changeField = (index: number, field: string) => {
    const rule = value.rules[index];
    const ops = operatorsForField(field, propertiesById);
    const operator = ops.some((op) => op.value === rule.operator) ? rule.operator : (ops[0]?.value ?? "contains");
    updateRule(index, { field, operator, value: "" });
  };

  const addRule = () => {
    const field = offeredProperties[0]?.id ?? "created_at";
    const operator = operatorsForField(field, propertiesById)[0]?.value ?? "is";
    onChange({ ...value, rules: [...value.rules, { id: newRuleId(), field, operator, value: "" }] });
  };

  const fieldOptions = useMemo<SelectMenuOption[]>(() => {
    const items: SelectMenuOption[] = SYSTEM_FILTER_FIELDS.map((f) => ({
      value: f.field,
      label: f.label,
      group: "Card",
    }));
    for (const group of propertyGroups) {
      for (const prop of group.props) {
        items.push({ value: prop.id, label: prop.name, group: group.label });
      }
    }
    return items;
  }, [propertyGroups]);

  const label = activeCount > 0 ? `Filter (${activeCount})` : "Filter";

  return (
    <>
      <Button
        ref={anchorRef}
        type="button"
        size="sm"
        variant={activeCount > 0 ? "secondary" : "ghost"}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Filter size={13} aria-hidden="true" />
        <span>{label}</span>
      </Button>
      <AnchoredPopover
        open={open}
        anchorRef={anchorRef}
        onClose={() => setOpen(false)}
        width={440}
        height={360}
        role="dialog"
        aria-label="Filter cards"
        insideSelector="[role='menu']"
        className="w-[440px] max-w-[calc(100vw-2rem)] p-3"
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <span>Match</span>
            <SelectMenu
              aria-label="Match rules"
              size="sm"
              value={value.conjunction}
              onChange={(next) => onChange({ ...value, conjunction: next as "and" | "or" })}
              options={CONJUNCTION_OPTIONS}
              menuWidth={148}
            />
          </div>
          <IconButton type="button" size="xs" aria-label="Close filter" onClick={() => setOpen(false)}>
            <X size={13} aria-hidden="true" />
          </IconButton>
        </div>

        {value.rules.length === 0 ? (
          <p className="m-0 py-2 text-xs text-muted">
            {filteredTagIds.length > 0
              ? "Filter by when cards were created or edited, or by the filtered tags' properties."
              : "Filter by when cards were created or edited, or by tag properties."}
          </p>
        ) : (
          <ul className="m-0 list-none space-y-1.5 p-0">
            {value.rules.map((rule, index) => {
              const ops = operatorsForField(rule.field, propertiesById);
              const operator = ops.some((op) => op.value === rule.operator) ? rule.operator : (ops[0]?.value ?? "contains");
              const prop = propertiesById.get(rule.field);
              const isDate = rule.field === "created_at" || rule.field === "updated_at" || prop?.kind === "date";
              const operatorOptions: SelectMenuOption[] = ops.map((op) => ({ value: op.value, label: op.label }));
              const propValueOptions: SelectMenuOption[] = prop && (prop.kind === "select" || prop.kind === "multi_select")
                ? [
                    { value: "", label: "Choose option…" },
                    ...prop.options.map((opt) => ({ value: opt.id, label: opt.label })),
                  ]
                : [];
              return (
                <li key={rule.id || `${rule.field}-${index}`} className="flex items-center gap-1.5">
                  <SelectMenu
                    aria-label="Filter field"
                    size="sm"
                    className="w-32 shrink-0"
                    menuWidth={200}
                    value={rule.field}
                    onChange={(nextField) => changeField(index, nextField)}
                    options={fieldOptions}
                  />
                  <SelectMenu
                    aria-label="Filter condition"
                    size="sm"
                    className="w-28 shrink-0"
                    menuWidth={172}
                    value={operator}
                    onChange={(nextOp) => {
                      const next = nextOp as TagFilterOperator;
                      updateRule(index, { operator: next, value: operatorNeedsValue(next) ? (rule.value ?? "") : "" });
                    }}
                    options={operatorOptions}
                  />
                  {!operatorNeedsValue(operator) ? (
                    <span className="flex-1" />
                  ) : (prop?.kind === "select" || prop?.kind === "multi_select") ? (
                    <SelectMenu
                      aria-label="Filter value"
                      size="sm"
                      className="min-w-0 flex-1"
                      menuWidth={184}
                      value={rule.value ?? ""}
                      onChange={(nextVal) => updateRule(index, { value: nextVal })}
                      options={propValueOptions}
                    />
                  ) : (
                    <Input
                      aria-label="Filter value"
                      type={isDate ? "date" : prop?.kind === "number" ? "number" : "text"}
                      value={rule.value ?? ""}
                      placeholder="Value…"
                      onChange={(e) => updateRule(index, { value: e.target.value })}
                      className="h-7 min-w-0 flex-1 text-xs"
                    />
                  )}
                  <IconButton
                    type="button"
                    size="xs"
                    aria-label="Remove filter rule"
                    onClick={() => onChange({ ...value, rules: value.rules.filter((_, i) => i !== index) })}
                  >
                    <X size={12} aria-hidden="true" />
                  </IconButton>
                </li>
              );
            })}
          </ul>
        )}

        <div className="mt-2 flex items-center justify-between">
          <Button type="button" size="xs" variant="ghost" onClick={addRule}>
            <Plus size={13} aria-hidden="true" />
            <span>Add filter</span>
          </Button>
          {value.rules.length > 0 && (
            <Button type="button" size="xs" variant="ghost" onClick={() => onChange({ ...value, rules: [] })}>
              Clear
            </Button>
          )}
        </div>
      </AnchoredPopover>
    </>
  );
}
