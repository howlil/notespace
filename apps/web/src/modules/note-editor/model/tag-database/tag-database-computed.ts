import type {
  RollupAggregation,
  TableSummaryMode,
  TagProperty,
  TagSystemColumnId,
  TagViewDisplayConfig,
} from "../../../../platform/api/tag-api.ts";
import { formatPropertyDisplayValue, type TagCardRecord } from "./tag-database.ts";

// ---------------------------------------------------------------------------
// View Display Config normalization
// ---------------------------------------------------------------------------

export const TAG_SYSTEM_COLUMNS: ReadonlyArray<{ id: TagSystemColumnId; label: string }> = [
  { id: "workspaces", label: "Whiteboards" },
  { id: "tags", label: "Tags" },
  { id: "created_at", label: "Created" },
  { id: "updated_at", label: "Last edited" },
];

export const TABLE_SUMMARY_MODES: ReadonlyArray<{ mode: TableSummaryMode; label: string; numericOnly?: boolean; checkboxOnly?: boolean }> = [
  { mode: "none", label: "None" },
  { mode: "count", label: "Count all" },
  { mode: "not_empty", label: "Count values" },
  { mode: "empty", label: "Count empty" },
  { mode: "sum", label: "Sum", numericOnly: true },
  { mode: "avg", label: "Average", numericOnly: true },
  { mode: "min", label: "Min", numericOnly: true },
  { mode: "max", label: "Max", numericOnly: true },
  { mode: "checked", label: "Checked", checkboxOnly: true },
  { mode: "percent_checked", label: "% Checked", checkboxOnly: true },
];

export const ROLLUP_AGGREGATIONS: ReadonlyArray<{ value: RollupAggregation; label: string }> = [
  { value: "count", label: "Count relations" },
  { value: "count_values", label: "Count non-empty" },
  { value: "show_original", label: "Show original" },
  { value: "sum", label: "Sum" },
  { value: "avg", label: "Average" },
  { value: "min", label: "Min" },
  { value: "max", label: "Max" },
  { value: "percent_checked", label: "% Checked" },
];

export function normalizeTagViewDisplayConfig(raw: TagViewDisplayConfig | null | undefined): Required<TagViewDisplayConfig> {
  const columnWidths: Record<string, number> = {};
  if (raw?.columnWidths && typeof raw.columnWidths === "object") {
    for (const [k, v] of Object.entries(raw.columnWidths)) {
      if (typeof v === "number" && Number.isFinite(v) && v >= 96 && v <= 640) {
        columnWidths[k] = Math.round(v);
      }
    }
  }
  const summaries: Record<string, TableSummaryMode> = {};
  if (raw?.summaries && typeof raw.summaries === "object") {
    for (const [k, v] of Object.entries(raw.summaries)) {
      if (typeof v === "string") summaries[k] = v;
    }
  }
  const validSys = new Set<TagSystemColumnId>(["workspaces", "tags", "created_at", "updated_at"]);
  const systemColumns = Array.isArray(raw?.systemColumns)
    ? raw.systemColumns.filter((id): id is TagSystemColumnId => validSys.has(id))
    : [];
  const visibleCardProperties = Array.isArray(raw?.visibleCardProperties)
    ? raw.visibleCardProperties.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];

  return {
    columnWidths,
    wrapCells: Boolean(raw?.wrapCells),
    stickyTitle: raw?.stickyTitle !== false,
    summaries,
    systemColumns,
    hideEmptyColumns: Boolean(raw?.hideEmptyColumns),
    visibleCardProperties,
  };
}

// ---------------------------------------------------------------------------
// Table Column Summary Aggregation
// ---------------------------------------------------------------------------

function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function isEmptyValue(raw: unknown): boolean {
  if (raw === null || raw === undefined || raw === "") return true;
  if (Array.isArray(raw)) return raw.length === 0;
  return false;
}

function formatCompactNumber(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(2)));
}

export function computeColumnSummary(
  mode: TableSummaryMode | undefined,
  rawValues: readonly unknown[],
): string {
  if (!mode || mode === "none") return "";
  const total = rawValues.length;
  switch (mode) {
    case "count":
      return `Count ${total}`;
    case "empty": {
      const count = rawValues.filter(isEmptyValue).length;
      return `Empty ${count}`;
    }
    case "not_empty": {
      const count = rawValues.filter((v) => !isEmptyValue(v)).length;
      return `Filled ${count}`;
    }
    case "checked": {
      const count = rawValues.filter((v) => v === true).length;
      return `Checked ${count}`;
    }
    case "percent_checked": {
      if (total === 0) return "0%";
      const count = rawValues.filter((v) => v === true).length;
      return `${Math.round((count / total) * 100)}%`;
    }
    case "sum": {
      const nums = rawValues.map(toFiniteNumber).filter((n): n is number => n !== null);
      if (nums.length === 0) return "—";
      const sum = nums.reduce((acc, n) => acc + n, 0);
      return `Sum ${formatCompactNumber(sum)}`;
    }
    case "avg": {
      const nums = rawValues.map(toFiniteNumber).filter((n): n is number => n !== null);
      if (nums.length === 0) return "—";
      const avg = nums.reduce((acc, n) => acc + n, 0) / nums.length;
      return `Avg ${formatCompactNumber(avg)}`;
    }
    case "min": {
      const nums = rawValues.map(toFiniteNumber).filter((n): n is number => n !== null);
      if (nums.length === 0) return "—";
      return `Min ${formatCompactNumber(Math.min(...nums))}`;
    }
    case "max": {
      const nums = rawValues.map(toFiniteNumber).filter((n): n is number => n !== null);
      if (nums.length === 0) return "—";
      return `Max ${formatCompactNumber(Math.max(...nums))}`;
    }
    default:
      return "";
  }
}

// ---------------------------------------------------------------------------
// Rollup Evaluator
// ---------------------------------------------------------------------------

export function evaluateRollupValue(
  prop: Pick<TagProperty, "config">,
  cardValues: ReadonlyMap<string, unknown>,
  allValuesByCardId: ReadonlyMap<string, ReadonlyMap<string, unknown>>,
  propertiesById: ReadonlyMap<string, TagProperty>,
  cardTitleById?: ReadonlyMap<string, string>,
): unknown {
  const relationPropertyId = prop.config?.relationPropertyId?.trim() ?? "";
  if (!relationPropertyId) return null;
  const rawRel = cardValues.get(relationPropertyId);
  const relatedIds = Array.isArray(rawRel)
    ? rawRel.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];

  const agg: RollupAggregation = prop.config?.aggregation ?? "count";
  if (agg === "count") return relatedIds.length;
  if (relatedIds.length === 0) {
    return agg === "percent_checked" ? "0%" : agg === "count_values" ? 0 : null;
  }

  const targetPropId = prop.config?.targetPropertyId?.trim() || "title";
  const targetProp = targetPropId !== "title" ? propertiesById.get(targetPropId) : undefined;
  const targetValues = relatedIds.map((id) => {
    if (targetPropId === "title") return cardTitleById?.get(id) ?? id;
    return allValuesByCardId.get(id)?.get(targetPropId) ?? null;
  });

  switch (agg) {
    case "count_values":
      return targetValues.filter((v) => !isEmptyValue(v)).length;
    case "show_original": {
      const formatted = targetValues
        .map((v) => (targetProp ? formatPropertyDisplayValue(targetProp, v, cardTitleById) : String(v ?? "")))
        .filter((s) => s.length > 0);
      return formatted.join(", ");
    }
    case "percent_checked": {
      const checked = targetValues.filter((v) => v === true).length;
      return `${Math.round((checked / targetValues.length) * 100)}%`;
    }
    case "sum": {
      const nums = targetValues.map(toFiniteNumber).filter((n): n is number => n !== null);
      return nums.length === 0 ? null : Number(nums.reduce((a, b) => a + b, 0).toFixed(4));
    }
    case "avg": {
      const nums = targetValues.map(toFiniteNumber).filter((n): n is number => n !== null);
      return nums.length === 0 ? null : Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2));
    }
    case "min": {
      const nums = targetValues.map(toFiniteNumber).filter((n): n is number => n !== null);
      return nums.length === 0 ? null : Math.min(...nums);
    }
    case "max": {
      const nums = targetValues.map(toFiniteNumber).filter((n): n is number => n !== null);
      return nums.length === 0 ? null : Math.max(...nums);
    }
    default:
      return relatedIds.length;
  }
}

// ---------------------------------------------------------------------------
// Safe Recursive-Descent Formula Evaluator (zero eval / zero new Function)
// ---------------------------------------------------------------------------

type Token =
  | { type: "number"; value: number }
  | { type: "string"; value: string }
  | { type: "ident"; value: string }
  | { type: "op"; value: string }
  | { type: "paren"; value: "(" | ")" }
  | { type: "comma"; value: "," };

function tokenizeFormula(src: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ type: "paren", value: ch });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma", value: "," });
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let str = "";
      i += 1;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === "\\" && i + 1 < src.length) {
          i += 1;
        }
        str += src[i]!;
        i += 1;
      }
      if (i >= src.length) return null;
      i += 1;
      tokens.push({ type: "string", value: str });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && i + 1 < src.length && /[0-9]/.test(src[i + 1]!))) {
      let end = i;
      let seenDot = false;
      while (end < src.length && (/[0-9]/.test(src[end]!) || (!seenDot && src[end] === "."))) {
        if (src[end] === ".") seenDot = true;
        end += 1;
      }
      const num = Number(src.slice(i, end));
      if (!Number.isFinite(num)) return null;
      tokens.push({ type: "number", value: num });
      i = end;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === "==" || two === "!=" || two === ">=" || two === "<=" || two === "&&" || two === "||") {
      tokens.push({ type: "op", value: two });
      i += 2;
      continue;
    }
    if ("+-*/%><!".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let end = i;
      while (end < src.length && /[A-Za-z0-9_]/.test(src[end]!)) end += 1;
      tokens.push({ type: "ident", value: src.slice(i, end) });
      i = end;
      continue;
    }
    return null;
  }
  return tokens;
}

export type FormulaContext = {
  card: TagCardRecord;
  properties: readonly TagProperty[];
  resolvePropValue: (prop: TagProperty) => unknown;
  cardTitleById?: ReadonlyMap<string, string>;
};

export function evaluateFormulaValue(expression: string | undefined, ctx: FormulaContext): unknown {
  const src = (expression ?? "").trim();
  if (!src) return null;
  const tokens = tokenizeFormula(src);
  if (!tokens || tokens.length === 0) return "#ERR";

  let pos = 0;
  let steps = 0;
  const MAX_STEPS = 256;
  const guard = () => {
    steps += 1;
    if (steps > MAX_STEPS) throw new Error("Formula too complex");
  };
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const lookupProp = (name: string): unknown => {
    const key = name.trim().toLowerCase();
    if (key === "title") return ctx.card.label;
    if (key === "created" || key === "created_at") return ctx.card.createdAt;
    if (key === "updated" || key === "updated_at") return ctx.card.updatedAt;
    const match = ctx.properties.find((p) => p.name.trim().toLowerCase() === key || p.id === name);
    if (!match) return null;
    const raw = ctx.resolvePropValue(match);
    if (raw === "#CYCLE") throw new Error("#CYCLE");
    if (raw === "#ERR") throw new Error("#ERR");
    if (match.kind === "select" || match.kind === "multi_select" || match.kind === "relation") {
      return formatPropertyDisplayValue(match, raw, ctx.cardTitleById);
    }
    return raw ?? null;
  };

  const toNum = (v: unknown): number => {
    if (typeof v === "number") return Number.isFinite(v) ? v : 0;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v === "string") {
      const n = Number(v.trim());
      return Number.isFinite(n) ? n : 0;
    }
    return 0;
  };

  const isTruthy = (v: unknown): boolean => {
    if (typeof v === "boolean") return v;
    if (typeof v === "number") return v !== 0 && !Number.isNaN(v);
    if (typeof v === "string") return v.length > 0;
    return v !== null && v !== undefined;
  };

  const parseOr = (): unknown => {
    guard();
    let left = parseAnd();
    while (peek()?.type === "op" && peek()?.value === "||") {
      consume();
      const right = parseAnd();
      left = isTruthy(left) ? left : right;
    }
    return left;
  };

  const parseAnd = (): unknown => {
    guard();
    let left = parseEquality();
    while (peek()?.type === "op" && peek()?.value === "&&") {
      consume();
      const right = parseEquality();
      left = isTruthy(left) ? right : left;
    }
    return left;
  };

  const parseEquality = (): unknown => {
    guard();
    let left = parseCompare();
    while (peek()?.type === "op" && (peek()?.value === "==" || peek()?.value === "!=")) {
      const op = consume()!.value;
      const right = parseCompare();
      left = op === "==" ? left === right : left !== right;
    }
    return left;
  };

  const parseCompare = (): unknown => {
    guard();
    let left = parseAdd();
    while (peek()?.type === "op" && (peek()?.value === ">" || peek()?.value === "<" || peek()?.value === ">=" || peek()?.value === "<=")) {
      const op = consume()!.value;
      const right = parseAdd();
      const a = toNum(left);
      const b = toNum(right);
      if (op === ">") left = a > b;
      else if (op === "<") left = a < b;
      else if (op === ">=") left = a >= b;
      else left = a <= b;
    }
    return left;
  };

  const parseAdd = (): unknown => {
    guard();
    let left = parseMul();
    while (peek()?.type === "op" && (peek()?.value === "+" || peek()?.value === "-")) {
      const op = consume()!.value;
      const right = parseMul();
      if (op === "+") {
        if (typeof left === "string" || typeof right === "string") {
          left = `${left ?? ""}${right ?? ""}`;
        } else {
          left = toNum(left) + toNum(right);
        }
      } else {
        left = toNum(left) - toNum(right);
      }
    }
    return left;
  };

  const parseMul = (): unknown => {
    guard();
    let left = parseUnary();
    while (peek()?.type === "op" && (peek()?.value === "*" || peek()?.value === "/" || peek()?.value === "%")) {
      const op = consume()!.value;
      const right = parseUnary();
      const a = toNum(left);
      const b = toNum(right);
      if (op === "*") left = a * b;
      else if (op === "/") left = b === 0 ? null : Number((a / b).toFixed(4));
      else left = b === 0 ? null : a % b;
    }
    return left;
  };

  const parseUnary = (): unknown => {
    guard();
    const tok = peek();
    if (tok?.type === "op" && tok.value === "-") {
      consume();
      return -toNum(parseUnary());
    }
    if (tok?.type === "op" && tok.value === "!") {
      consume();
      return !isTruthy(parseUnary());
    }
    return parsePrimary();
  };

  const callFunction = (name: string, args: unknown[]): unknown => {
    switch (name.toLowerCase()) {
      case "prop":
        return lookupProp(String(args[0] ?? ""));
      case "if":
        return isTruthy(args[0]) ? (args[1] ?? null) : (args[2] ?? null);
      case "round": {
        const val = toNum(args[0]);
        const places = args.length > 1 ? Math.max(0, Math.min(6, Math.trunc(toNum(args[1])))) : 0;
        const factor = 10 ** places;
        return Math.round(val * factor) / factor;
      }
      case "abs":
        return Math.abs(toNum(args[0]));
      case "min":
        return args.length === 0 ? null : Math.min(...args.map(toNum));
      case "max":
        return args.length === 0 ? null : Math.max(...args.map(toNum));
      case "concat":
        return args.map((a) => (a === null || a === undefined ? "" : String(a))).join("");
      case "len":
      case "length":
        return args[0] === null || args[0] === undefined ? 0 : String(args[0]).length;
      case "empty":
        return isEmptyValue(args[0]);
      case "lower":
        return String(args[0] ?? "").toLowerCase();
      case "upper":
        return String(args[0] ?? "").toUpperCase();
      default:
        throw new Error(`Unknown function ${name}`);
    }
  };

  const parsePrimary = (): unknown => {
    guard();
    const tok = peek();
    if (!tok) throw new Error("Unexpected end");
    if (tok.type === "number" || tok.type === "string") {
      consume();
      return tok.value;
    }
    if (tok.type === "paren" && tok.value === "(") {
      consume();
      const val = parseOr();
      const close = consume();
      if (close?.type !== "paren" || close.value !== ")") throw new Error("Missing )");
      return val;
    }
    if (tok.type === "ident") {
      consume();
      const lower = tok.value.toLowerCase();
      if (peek()?.type === "paren" && peek()?.value === "(") {
        consume();
        const args: unknown[] = [];
        if (!(peek()?.type === "paren" && peek()?.value === ")")) {
          args.push(parseOr());
          while (peek()?.type === "comma") {
            consume();
            args.push(parseOr());
          }
        }
        const close = consume();
        if (close?.type !== "paren" || close.value !== ")") throw new Error("Missing )");
        return callFunction(tok.value, args);
      }
      if (lower === "true") return true;
      if (lower === "false") return false;
      if (lower === "null") return null;
      if (lower === "title") return ctx.card.label;
      return lookupProp(tok.value);
    }
    throw new Error("Unexpected token");
  };

  try {
    const value = parseOr();
    if (pos !== tokens.length) return "#ERR";
    if (typeof value === "number" && !Number.isFinite(value)) return null;
    return value;
  } catch (err) {
    if (err instanceof Error && err.message === "#CYCLE") return "#CYCLE";
    return "#ERR";
  }
}

/** Resolves any property value on a card (stored, rollup, or formula) with cycle protection. */
export function resolveCardPropertyValue(
  card: TagCardRecord,
  prop: TagProperty,
  allProperties: readonly TagProperty[],
  allValuesByCardId: ReadonlyMap<string, ReadonlyMap<string, unknown>>,
  cardTitleById?: ReadonlyMap<string, string>,
  visiting: Set<string> = new Set(),
): unknown {
  if (prop.kind !== "rollup" && prop.kind !== "formula") {
    return allValuesByCardId.get(card.id)?.get(prop.id) ?? null;
  }
  if (visiting.has(prop.id)) return "#CYCLE";
  visiting.add(prop.id);
  try {
    if (prop.kind === "rollup") {
      const propertiesById = new Map(allProperties.map((p) => [p.id, p]));
      const cardValues = allValuesByCardId.get(card.id) ?? new Map<string, unknown>();
      return evaluateRollupValue(prop, cardValues, allValuesByCardId, propertiesById, cardTitleById);
    }
    return evaluateFormulaValue(prop.config?.expression, {
      card,
      properties: allProperties,
      cardTitleById,
      resolvePropValue: (dep) =>
        resolveCardPropertyValue(card, dep, allProperties, allValuesByCardId, cardTitleById, visiting),
    });
  } finally {
    visiting.delete(prop.id);
  }
}

// ---------------------------------------------------------------------------
// Multi-row Clipboard Paste Parser (TSV / Newline)
// ---------------------------------------------------------------------------

/** Parses pasted spreadsheet/TSV or newline-delimited text into a 2D grid of cell strings. */
export function parseClipboardGrid(rawText: string): string[][] {
  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines.map((line) => line.split("\t").map((cell) => cell.trim()));
}

/** Coerces a pasted text string into a valid value for a TagProperty kind, or returns undefined if incompatible. */
export function coercePastedPropertyValue(prop: TagProperty, rawText: string): unknown {
  const text = rawText.trim();
  if (!text) return null;
  switch (prop.kind) {
    case "number": {
      const n = Number(text.replace(/,/g, ""));
      return Number.isFinite(n) ? n : undefined;
    }
    case "checkbox": {
      const lower = text.toLowerCase();
      if (lower === "true" || lower === "yes" || lower === "1" || lower === "x" || lower === "checked") return true;
      if (lower === "false" || lower === "no" || lower === "0" || lower === "unchecked") return false;
      return undefined;
    }
    case "select": {
      const match = prop.options.find(
        (o) => o.id === text || o.label.trim().toLowerCase() === text.toLowerCase(),
      );
      return match ? match.id : undefined;
    }
    case "multi_select": {
      const parts = text.split(",").map((s) => s.trim()).filter(Boolean);
      const ids: string[] = [];
      for (const part of parts) {
        const match = prop.options.find(
          (o) => o.id === part || o.label.trim().toLowerCase() === part.toLowerCase(),
        );
        if (match && !ids.includes(match.id)) ids.push(match.id);
      }
      return ids.length > 0 ? ids : undefined;
    }
    case "date":
      return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : undefined;
    case "rollup":
    case "formula":
    case "relation":
      return undefined;
    default:
      return text;
  }
}
