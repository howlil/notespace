import type {
  TagFilterGroup,
  TagFilterRule,
  TagProperty,
  TagPropertyKind,
  TagSortRule,
} from "../../../platform/api/tag-api.ts";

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
  const escapeCsv = (v: string) => {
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
