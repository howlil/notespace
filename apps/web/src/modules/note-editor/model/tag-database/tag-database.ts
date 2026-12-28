import type {
  Tag,
  TagFilterGroup,
  TagFilterOperator,
  TagFilterRule,
  TagProperty,
  TagPropertyKind,
  TagSortRule,
} from "../../../../platform/api/tag-api.ts";

// ---------------------------------------------------------------------------
// Filter rule vocabulary (shared by the Tag Database and the Card Library)
// ---------------------------------------------------------------------------

export type FilterOperatorOption = { value: TagFilterOperator; label: string };

const NUMBER_OPERATORS: ReadonlyArray<FilterOperatorOption> = [
  { value: "is", label: "=" },
  { value: "is_not", label: "≠" },
  { value: "gt", label: ">" },
  { value: "lt", label: "<" },
  { value: "is_empty", label: "Is empty" },
  { value: "is_not_empty", label: "Is not empty" },
];

const CHECKBOX_OPERATORS: ReadonlyArray<FilterOperatorOption> = [
  { value: "is_checked", label: "Is checked" },
  { value: "is_unchecked", label: "Is unchecked" },
];

const SYSTEM_DATE_OPERATORS: ReadonlyArray<FilterOperatorOption> = [
  { value: "is", label: "Is" },
  { value: "lt", label: "Is before" },
  { value: "gt", label: "Is after" },
];

const DATE_OPERATORS: ReadonlyArray<FilterOperatorOption> = [
  ...SYSTEM_DATE_OPERATORS,
  { value: "is_empty", label: "Is empty" },
  { value: "is_not_empty", label: "Is not empty" },
];

const SELECT_OPERATORS: ReadonlyArray<FilterOperatorOption> = [
  { value: "is", label: "Is" },
  { value: "is_not", label: "Is not" },
  { value: "is_empty", label: "Is empty" },
  { value: "is_not_empty", label: "Is not empty" },
];

const MULTI_SELECT_OPERATORS: ReadonlyArray<FilterOperatorOption> = [
  { value: "is", label: "Has" },
  { value: "is_not", label: "Does not have" },
  { value: "is_empty", label: "Is empty" },
  { value: "is_not_empty", label: "Is not empty" },
];

const TEXT_OPERATORS: ReadonlyArray<FilterOperatorOption> = [
  { value: "contains", label: "Contains" },
  { value: "does_not_contain", label: "Does not contain" },
  { value: "is", label: "Is" },
  { value: "is_empty", label: "Is empty" },
  { value: "is_not_empty", label: "Is not empty" },
];

/** Built-in fields every card has, besides Tag properties. */
export const SYSTEM_FILTER_FIELDS: ReadonlyArray<{ field: string; label: string }> = [
  { field: "title", label: "Title" },
  { field: "created_at", label: "Created" },
  { field: "updated_at", label: "Last edited" },
];

/** Membership fields available in Tag Database filtering (Whiteboard, Tag, Card type). */
export const TAG_DB_MEMBERSHIP_FILTER_FIELDS: ReadonlyArray<{ field: string; label: string }> = [
  { field: "workspace_id", label: "Whiteboard" },
  { field: "tag_id", label: "Tag" },
  { field: "kind", label: "Card type" },
];

export function operatorsForField(
  field: string,
  propertiesById: ReadonlyMap<string, Pick<TagProperty, "kind">>,
): ReadonlyArray<FilterOperatorOption> {
  if (field === "title") return TEXT_OPERATORS;
  if (field === "created_at" || field === "updated_at") return SYSTEM_DATE_OPERATORS;
  if (field === "workspace_id" || field === "tag_id") return MULTI_SELECT_OPERATORS;
  if (field === "kind") return SELECT_OPERATORS;
  switch (propertiesById.get(field)?.kind) {
    case "number":
      return NUMBER_OPERATORS;
    case "checkbox":
      return CHECKBOX_OPERATORS;
    case "date":
      return DATE_OPERATORS;
    case "select":
      return SELECT_OPERATORS;
    case "multi_select":
      return MULTI_SELECT_OPERATORS;
    default:
      return TEXT_OPERATORS;
  }
}

export function operatorNeedsValue(operator: TagFilterOperator): boolean {
  return (
    operator !== "is_empty"
    && operator !== "is_not_empty"
    && operator !== "is_checked"
    && operator !== "is_unchecked"
  );
}

/** A rule counts once it can be evaluated: value-less operators always, others once a value is set. */
export function isCompleteFilterRule(rule: TagFilterRule): boolean {
  return !operatorNeedsValue(rule.operator) || (rule.value ?? "").trim() !== "";
}

function localDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Calendar day a date field falls on; created/updated timestamps use the viewer's local day. */
function filterDay(text: string, kind: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (kind === "system_date") return localDay(trimmed);
  return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : trimmed;
}

export const TAG_PROPERTY_KINDS: ReadonlyArray<{ kind: TagPropertyKind; label: string }> = [
  { kind: "text", label: "Text" },
  { kind: "number", label: "Number" },
  { kind: "select", label: "Select" },
  { kind: "multi_select", label: "Multi-select" },
  { kind: "date", label: "Date" },
  { kind: "checkbox", label: "Checkbox" },
  { kind: "url", label: "URL" },
  { kind: "phone", label: "Phone" },
  { kind: "email", label: "Email" },
  { kind: "relation", label: "Relation" },
  { kind: "rollup", label: "Rollup" },
  { kind: "formula", label: "Formula" },
];

export const TAG_OPTION_COLORS: ReadonlyArray<{ id: string; bg: string; text: string }> = [
  { id: "neutral", bg: "bg-tint", text: "text-ink" },
  { id: "blue", bg: "bg-accent/15", text: "text-accent" },
  { id: "green", bg: "bg-success/15", text: "text-success" },
  { id: "yellow", bg: "bg-warning/15", text: "text-warning" },
  { id: "red", bg: "bg-danger/15", text: "text-danger" },
];

export type TagCardRecord = {
  id: string;
  label: string;
  kind?: string;
  workspaceIds?: readonly string[];
  tags?: ReadonlyArray<{ id: string; name: string }>;
  createdAt: string;
  updatedAt: string;
};

export function formatPropertyDisplayValue(
  prop: Pick<TagProperty, "kind" | "options">,
  rawValue: unknown,
  cardTitleById?: ReadonlyMap<string, string>,
): string {
  if (rawValue === null || rawValue === undefined || rawValue === "") return "";
  switch (prop.kind) {
    case "checkbox":
      return rawValue === true ? "true" : rawValue === false ? "false" : "";
    case "select": {
      const id = String(rawValue);
      return prop.options.find((o) => o.id === id)?.label ?? id;
    }
    case "multi_select": {
      const ids = Array.isArray(rawValue) ? rawValue.map(String) : [];
      return ids
        .map((id) => prop.options.find((o) => o.id === id)?.label ?? id)
        .filter(Boolean)
        .join(", ");
    }
    case "relation": {
      const ids = Array.isArray(rawValue) ? rawValue.map(String) : [String(rawValue)];
      return ids
        .map((id) => cardTitleById?.get(id) ?? id)
        .filter(Boolean)
        .join(", ");
    }
    default:
      return String(rawValue);
  }
}

function resolveFieldRaw(
  card: TagCardRecord,
  field: string,
  valuesByPropId: ReadonlyMap<string, unknown>,
  propertiesById: ReadonlyMap<string, TagProperty>,
  cardTitleById?: ReadonlyMap<string, string>,
): { raw: unknown; text: string; kind: TagPropertyKind | "system_text" | "system_date" } {
  if (field === "title") {
    return { raw: card.label, text: card.label, kind: "system_text" };
  }
  if (field === "created_at") {
    return { raw: card.createdAt, text: card.createdAt, kind: "system_date" };
  }
  if (field === "updated_at") {
    return { raw: card.updatedAt, text: card.updatedAt, kind: "system_date" };
  }
  if (field === "kind") {
    const k = card.kind ?? "note";
    return { raw: k, text: k, kind: "select" };
  }
  if (field === "workspace_id") {
    const ids = [...(card.workspaceIds ?? [])];
    return { raw: ids, text: ids.join(", "), kind: "multi_select" };
  }
  if (field === "tag_id") {
    const ids = (card.tags ?? []).map((t) => t.id);
    const names = (card.tags ?? []).map((t) => t.name);
    return { raw: ids, text: names.join(", "), kind: "multi_select" };
  }
  const prop = propertiesById.get(field);
  const raw = valuesByPropId.get(field) ?? null;
  if (!prop) {
    return { raw, text: raw === null ? "" : String(raw), kind: "text" };
  }
  return {
    raw,
    text: formatPropertyDisplayValue(prop, raw, cardTitleById),
    kind: prop.kind,
  };
}

function evaluateRule(
  card: TagCardRecord,
  rule: TagFilterRule,
  valuesByPropId: ReadonlyMap<string, unknown>,
  propertiesById: ReadonlyMap<string, TagProperty>,
  cardTitleById?: ReadonlyMap<string, string>,
): boolean {
  const { raw, text, kind } = resolveFieldRaw(card, rule.field, valuesByPropId, propertiesById, cardTitleById);
  const needle = (rule.value ?? "").trim().toLowerCase();
  const hay = text.trim().toLowerCase();
  const isEmpty = raw === null || raw === undefined || hay === "" || (Array.isArray(raw) && raw.length === 0);

  if (kind === "system_date" || kind === "date") {
    const day = filterDay(text, kind);
    const want = (rule.value ?? "").trim().slice(0, 10);
    switch (rule.operator) {
      case "is":
        return day !== "" && day === want;
      case "is_not":
        return day !== want;
      case "gt":
        return day !== "" && day > want;
      case "lt":
        return day !== "" && day < want;
      default:
        break;
    }
  }
  if (kind === "multi_select" && (rule.operator === "is" || rule.operator === "is_not")) {
    const has = Array.isArray(raw) && raw.some((item) => String(item) === (rule.value ?? ""));
    return rule.operator === "is" ? has : !has;
  }

  switch (rule.operator) {
    case "is_empty":
      return isEmpty;
    case "is_not_empty":
      return !isEmpty;
    case "is_checked":
      return raw === true;
    case "is_unchecked":
      return raw !== true;
    case "contains":
      return hay.includes(needle);
    case "does_not_contain":
      return !hay.includes(needle);
    case "is":
      if (kind === "select") return String(raw ?? "") === (rule.value ?? "") || hay === needle;
      if (kind === "number") return Number(raw) === Number(rule.value);
      return hay === needle;
    case "is_not":
      if (kind === "select") return String(raw ?? "") !== (rule.value ?? "") && hay !== needle;
      if (kind === "number") return Number(raw) !== Number(rule.value);
      return hay !== needle;
    case "gt": {
      if (kind === "number") return Number(raw) > Number(rule.value);
      return text > (rule.value ?? "");
    }
    case "lt": {
      if (kind === "number") return Number(raw) < Number(rule.value);
      return text < (rule.value ?? "");
    }
    default:
      return true;
  }
}

export function evaluateTagFilter(
  card: TagCardRecord,
  valuesByPropId: ReadonlyMap<string, unknown>,
  propertiesById: ReadonlyMap<string, TagProperty>,
  filterGroup: TagFilterGroup | null | undefined,
  cardTitleById?: ReadonlyMap<string, string>,
): boolean {
  if (!filterGroup || !Array.isArray(filterGroup.rules) || filterGroup.rules.length === 0) {
    return true;
  }
  if (filterGroup.conjunction === "or") {
    return filterGroup.rules.some((rule) => evaluateRule(card, rule, valuesByPropId, propertiesById, cardTitleById));
  }
  return filterGroup.rules.every((rule) => evaluateRule(card, rule, valuesByPropId, propertiesById, cardTitleById));
}

export function sortTagCards<T extends TagCardRecord>(
  cards: readonly T[],
  valuesByCardId: ReadonlyMap<string, ReadonlyMap<string, unknown>>,
  propertiesById: ReadonlyMap<string, TagProperty>,
  sortRules: readonly TagSortRule[] | null | undefined,
  cardTitleById?: ReadonlyMap<string, string>,
): T[] {
  if (!sortRules || sortRules.length === 0) {
    return [...cards];
  }
  return [...cards].sort((a, b) => {
    const mapA = valuesByCardId.get(a.id) ?? new Map<string, unknown>();
    const mapB = valuesByCardId.get(b.id) ?? new Map<string, unknown>();
    for (const rule of sortRules) {
      const valA = resolveFieldRaw(a, rule.field, mapA, propertiesById, cardTitleById);
      const valB = resolveFieldRaw(b, rule.field, mapB, propertiesById, cardTitleById);
      let cmp = 0;
      if (valA.kind === "number") {
        const na = Number(valA.raw);
        const nb = Number(valB.raw);
        const validA = valA.raw !== null && valA.raw !== "" && Number.isFinite(na);
        const validB = valB.raw !== null && valB.raw !== "" && Number.isFinite(nb);
        if (!validA && !validB) cmp = 0;
        else if (!validA) cmp = 1;
        else if (!validB) cmp = -1;
        else cmp = na - nb;
      } else if (valA.kind === "checkbox") {
        cmp = Number(valA.raw === true) - Number(valB.raw === true);
      } else {
        cmp = valA.text.localeCompare(valB.text, undefined, { numeric: true, sensitivity: "base" });
      }
      if (cmp !== 0) {
        return rule.direction === "desc" ? -cmp : cmp;
      }
    }
    return 0;
  });
}

export function serializeTagTableTsv(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const cleanCell = (v: string) => v.replace(/[\t\r\n]+/g, " ");
  return [
    headers.map(cleanCell).join("\t"),
    ...rows.map((r) => r.map(cleanCell).join("\t")),
  ].join("\n");
}

export function serializeTagTableCsv(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  // A text cell that a spreadsheet would read as a formula is prefixed so it stays text; plain numbers are left alone.
  const neutralize = (v: string) => (/^[=+\-@\t\r]/.test(v) && !Number.isFinite(Number(v)) ? `'${v}` : v);
  const escapeCsv = (raw: string) => {
    const v = neutralize(raw);
    if (/[",\r\n]/.test(v)) {
      return `"${v.replace(/"/g, '""')}"`;
    }
    return v;
  };
  return `\uFEFF${[
    headers.map(escapeCsv).join(","),
    ...rows.map((r) => r.map(escapeCsv).join(",")),
  ].join("\r\n")}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Generates a standards-compliant Excel 2003 SpreadsheetML (.xls) XML workbook. */
export function serializeTagTableExcelXml(
  sheetName: string,
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const safeSheet = escapeXml(sheetName.replace(/[\\/*?:[\]]/g, " ").trim().slice(0, 31) || "TagDatabase");
  const renderRow = (cells: readonly string[]) =>
    `<Row>${cells.map((c) => `<Cell><Data ss:Type="String">${escapeXml(c)}</Data></Cell>`).join("")}</Row>`;

  return [
    `<?xml version="1.0"?>`,
    `<?mso-application progid="Excel.Sheet"?>`,
    `<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">`,
    `<Worksheet ss:Name="${safeSheet}">`,
    `<Table>`,
    renderRow(headers),
    ...rows.map(renderRow),
    `</Table>`,
    `</Worksheet>`,
    `</Workbook>`,
  ].join("");
}


// ---------------------------------------------------------------------------
// Tag hierarchy
// ---------------------------------------------------------------------------

export type TagTreeNode = {
  tag: Tag;
  depth: number;
  children: TagTreeNode[];
};

function compareTagsByName(a: Tag, b: Tag): number {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
}

function childrenIndex(tags: readonly Tag[]): Map<string, Tag[]> {
  const ids = new Set(tags.map((t) => t.id));
  const index = new Map<string, Tag[]>();
  for (const tag of tags) {
    const parentId = tag.parentId;
    if (!parentId || parentId === tag.id || !ids.has(parentId)) continue;
    const bucket = index.get(parentId);
    if (bucket) bucket.push(tag);
    else index.set(parentId, [tag]);
  }
  for (const bucket of index.values()) bucket.sort(compareTagsByName);
  return index;
}

/**
 * Builds a nested, name-sorted tag forest. Tags whose parent is missing (or that
 * sit in a corrupt parent cycle) are surfaced as roots so nothing disappears.
 */
export function buildTagTree(tags: readonly Tag[]): TagTreeNode[] {
  const index = childrenIndex(tags);
  const ids = new Set(tags.map((t) => t.id));
  const visited = new Set<string>();

  const build = (tag: Tag, depth: number): TagTreeNode => {
    visited.add(tag.id);
    const children: TagTreeNode[] = [];
    for (const child of index.get(tag.id) ?? []) {
      if (!visited.has(child.id)) children.push(build(child, depth + 1));
    }
    return { tag, depth, children };
  };

  const roots = tags
    .filter((t) => !t.parentId || t.parentId === t.id || !ids.has(t.parentId))
    .sort(compareTagsByName);
  const forest = roots.map((root) => build(root, 0));
  // Anything unreachable from a root belongs to a parent cycle: break it at the first tag.
  for (const tag of [...tags].sort(compareTagsByName)) {
    if (!visited.has(tag.id)) forest.push(build(tag, 0));
  }
  return forest;
}

/** Returns every descendant id of `rootId` (excluding the root). Cycle-safe. */
export function collectTagDescendantIds(tags: readonly Tag[], rootId: string): string[] {
  const index = childrenIndex(tags);
  const seen = new Set<string>([rootId]);
  const out: string[] = [];
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const child of index.get(current) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      out.push(child.id);
      queue.push(child.id);
    }
  }
  return out;
}

/** True when `tagId` may be re-parented under `candidateParentId` (null = top level). */
export function isValidTagParent(
  tags: readonly Tag[],
  tagId: string,
  candidateParentId: string | null | undefined,
): boolean {
  if (!candidateParentId) return true;
  if (candidateParentId === tagId) return false;
  if (!tags.some((t) => t.id === candidateParentId)) return false;
  return !collectTagDescendantIds(tags, tagId).includes(candidateParentId);
}

// ---------------------------------------------------------------------------
// Kanban grouping
// ---------------------------------------------------------------------------

export const KANBAN_NONE_COLUMN = "__none__";
export const KANBAN_CHECKED_COLUMN = "checked";
export const KANBAN_UNCHECKED_COLUMN = "unchecked";

export type KanbanGroupKind = "select" | "checkbox" | "multi_select";

export type KanbanColumn = {
  id: string;
  label: string;
  color: string;
  /** True when the column maps to a stored option (renamable, deletable). */
  isOption: boolean;
};

export function isKanbanGroupKind(kind: TagPropertyKind): kind is KanbanGroupKind {
  return kind === "select" || kind === "checkbox" || kind === "multi_select";
}

export function kanbanColumnsForProperty(
  prop: Pick<TagProperty, "kind" | "name" | "options">,
): KanbanColumn[] {
  if (prop.kind === "checkbox") {
    return [
      { id: KANBAN_UNCHECKED_COLUMN, label: "Unchecked", color: "neutral", isOption: false },
      { id: KANBAN_CHECKED_COLUMN, label: "Checked", color: "green", isOption: false },
    ];
  }
  return [
    { id: KANBAN_NONE_COLUMN, label: `No ${prop.name}`, color: "neutral", isOption: false },
    ...prop.options.map((o) => ({ id: o.id, label: o.label, color: o.color, isOption: true })),
  ];
}

function knownOptionIds(prop: Pick<TagProperty, "options">): Set<string> {
  return new Set(prop.options.map((o) => o.id));
}

function multiSelectIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** Columns a card appears in for a raw property value (multi-select: one per option). */
export function kanbanColumnIdsForValue(
  prop: Pick<TagProperty, "kind" | "options">,
  value: unknown,
): string[] {
  if (prop.kind === "checkbox") {
    return [value === true ? KANBAN_CHECKED_COLUMN : KANBAN_UNCHECKED_COLUMN];
  }
  const known = knownOptionIds(prop);
  if (prop.kind === "multi_select") {
    const ids = multiSelectIds(value).filter((id) => known.has(id));
    return ids.length > 0 ? Array.from(new Set(ids)) : [KANBAN_NONE_COLUMN];
  }
  return typeof value === "string" && known.has(value) ? [value] : [KANBAN_NONE_COLUMN];
}

/** Buckets cards by Kanban column id, preserving incoming card order within each bucket. */
export function groupCardsByKanbanColumn<T extends { id: string }>(
  cards: readonly T[],
  prop: Pick<TagProperty, "kind" | "name" | "options">,
  valuesByCardId: ReadonlyMap<string, ReadonlyMap<string, unknown>>,
  propertyId: string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const column of kanbanColumnsForProperty(prop)) groups.set(column.id, []);
  for (const card of cards) {
    const value = valuesByCardId.get(card.id)?.get(propertyId);
    for (const columnId of kanbanColumnIdsForValue(prop, value)) {
      groups.get(columnId)?.push(card);
    }
  }
  return groups;
}

/**
 * The value to persist after dragging a card from one column to another.
 * `select`/`checkbox` replace the value; `multi_select` swaps the source option for the target.
 */
export function kanbanValueAfterMove(
  prop: Pick<TagProperty, "kind" | "options">,
  currentValue: unknown,
  fromColumnId: string,
  toColumnId: string,
): unknown {
  if (prop.kind === "checkbox") return toColumnId === KANBAN_CHECKED_COLUMN;
  if (prop.kind === "multi_select") {
    const known = knownOptionIds(prop);
    const next = multiSelectIds(currentValue).filter((id) => id !== fromColumnId);
    if (toColumnId !== KANBAN_NONE_COLUMN && known.has(toColumnId) && !next.includes(toColumnId)) {
      next.push(toColumnId);
    }
    return next.length > 0 ? next : null;
  }
  return toColumnId === KANBAN_NONE_COLUMN ? null : toColumnId;
}

// ---------------------------------------------------------------------------
// Manual card order (persisted per Kanban group key)
// ---------------------------------------------------------------------------

/** Storage key for one Kanban column's manual order within a view's `cardOrder`. */
export function kanbanOrderGroupKey(propertyId: string, columnId: string): string {
  return `${propertyId}:${columnId}`;
}

/** Orders `cards` by `orderedIds`; cards missing from the order keep relative order at the end. */
export function applyCardOrderToGroup<T extends { id: string }>(
  cards: readonly T[],
  orderedIds: readonly string[] | null | undefined,
): T[] {
  if (!orderedIds || orderedIds.length === 0) return [...cards];
  const position = new Map<string, number>();
  orderedIds.forEach((id, idx) => {
    if (!position.has(id)) position.set(id, idx);
  });
  const ordered = cards.filter((c) => position.has(c.id)).sort((a, b) => position.get(a.id)! - position.get(b.id)!);
  const rest = cards.filter((c) => !position.has(c.id));
  return [...ordered, ...rest];
}

/** Returns a new `cardOrder` record with `groupKey` replaced by `orderedIds` (deduped). */
export function computeUpdatedCardOrder(
  currentOrder: Readonly<Record<string, readonly string[]>> | null | undefined,
  groupKey: string,
  orderedIds: readonly string[],
): Record<string, string[]> {
  const next: Record<string, string[]> = {};
  for (const [key, ids] of Object.entries(currentOrder ?? {})) next[key] = [...ids];
  next[groupKey] = Array.from(new Set(orderedIds));
  return next;
}

/** Places `cardId` before `beforeCardId` (or at the end) within `visibleIds`. */
export function moveCardInOrder(
  visibleIds: readonly string[],
  cardId: string,
  beforeCardId?: string | null,
): string[] {
  const without = visibleIds.filter((id) => id !== cardId);
  const idx = beforeCardId && beforeCardId !== cardId ? without.indexOf(beforeCardId) : -1;
  if (idx >= 0) without.splice(idx, 0, cardId);
  else without.push(cardId);
  return without;
}
