import {
  NOTE_HIGHLIGHT_TONES,
  normalizeNoteHexColor,
  type NoteHighlightTone,
  type NoteKind,
} from "../../../entities/note.ts";

export const NATIVE_MINDMAP_STORAGE_KEY = "notespaceMindmaps" as const;

export const MINDMAP_LAYOUT_DIRECTIONS = ["right", "left", "balanced", "down"] as const;
export type MindmapLayoutDirection = (typeof MINDMAP_LAYOUT_DIRECTIONS)[number];

export const MINDMAP_EDGE_STYLES = ["bezier", "elbow"] as const;
export type MindmapEdgeStyle = (typeof MINDMAP_EDGE_STYLES)[number];

export const MINDMAP_BRANCH_TONES = [
  "default",
  "blue",
  "green",
  "orange",
  "purple",
  "red",
  "pink",
  "yellow",
] as const;
export type MindmapBranchTone = (typeof MINDMAP_BRANCH_TONES)[number];

export type MindmapNodeSide = "left" | "right";

export type MindmapBranchPaletteEntry = {
  tone: MindmapBranchTone;
  label: string;
  stroke: string;
  fill: string;
  border: string;
};

export const MINDMAP_BRANCH_PALETTE: readonly MindmapBranchPaletteEntry[] = [
  { tone: "default", label: "Neutral", stroke: "#46495c", fill: "#f4f4f6", border: "#c8cbd4" },
  { tone: "blue", label: "Blue", stroke: "#2563eb", fill: "#eff6ff", border: "#93c5fd" },
  { tone: "green", label: "Green", stroke: "#2f855a", fill: "#ecfdf5", border: "#86efac" },
  { tone: "orange", label: "Orange", stroke: "#d97706", fill: "#fffbeb", border: "#fcd34d" },
  { tone: "purple", label: "Purple", stroke: "#7c3aed", fill: "#f5f3ff", border: "#c4b5fd" },
  { tone: "red", label: "Red", stroke: "#dc2626", fill: "#fef2f2", border: "#fca5a5" },
  { tone: "pink", label: "Pink", stroke: "#db2777", fill: "#fdf2f8", border: "#f9a8d4" },
  { tone: "yellow", label: "Yellow", stroke: "#ca8a04", fill: "#fefce8", border: "#fde047" },
] as const;

export const MINDMAP_BRANCH_COLOR_MAP: Record<MindmapBranchTone, MindmapBranchPaletteEntry> = {
  default: MINDMAP_BRANCH_PALETTE[0]!,
  blue: MINDMAP_BRANCH_PALETTE[1]!,
  green: MINDMAP_BRANCH_PALETTE[2]!,
  orange: MINDMAP_BRANCH_PALETTE[3]!,
  purple: MINDMAP_BRANCH_PALETTE[4]!,
  red: MINDMAP_BRANCH_PALETTE[5]!,
  pink: MINDMAP_BRANCH_PALETTE[6]!,
  yellow: MINDMAP_BRANCH_PALETTE[7]!,
};

export const MINDMAP_HIGHLIGHT_STRIPE_MAP: Record<
  NoteHighlightTone,
  { stripe: string; fill: string; border: string }
> = {
  yellow: { stripe: "#ca8a04", fill: "#fefce8", border: "#fde047" },
  red: { stripe: "#dc2626", fill: "#fef2f2", border: "#fca5a5" },
  orange: { stripe: "#d97706", fill: "#fffbeb", border: "#fcd34d" },
  green: { stripe: "#2f855a", fill: "#ecfdf5", border: "#86efac" },
  blue: { stripe: "#2563eb", fill: "#eff6ff", border: "#93c5fd" },
  purple: { stripe: "#7c3aed", fill: "#f5f3ff", border: "#c4b5fd" },
  pink: { stripe: "#db2777", fill: "#fdf2f8", border: "#f9a8d4" },
};

const LEGACY_HEX_TO_TONE: Readonly<Record<string, MindmapBranchTone>> = {
  "#1e1e1e": "default",
  "#868e96": "default",
  "#46495c": "default",
  "#1971c2": "blue",
  "#2563eb": "blue",
  "#2f9e44": "green",
  "#2f855a": "green",
  "#f08c00": "orange",
  "#d97706": "orange",
  "#7048e8": "purple",
  "#7c3aed": "purple",
  "#e03131": "red",
  "#dc2626": "red",
  "#db2777": "pink",
  "#f59f00": "yellow",
  "#ca8a04": "yellow",
};

const LAYOUT_SET: ReadonlySet<string> = new Set(MINDMAP_LAYOUT_DIRECTIONS);
const EDGE_STYLE_SET: ReadonlySet<string> = new Set(MINDMAP_EDGE_STYLES);
const BRANCH_TONE_SET: ReadonlySet<string> = new Set(MINDMAP_BRANCH_TONES);
const HIGHLIGHT_TONE_SET: ReadonlySet<string> = new Set(NOTE_HIGHLIGHT_TONES);

export type NativeMindmapNode = {
  id: string;
  parentId: string | null;
  text: string;
  order: number;
  side?: MindmapNodeSide;
  collapsed?: boolean;
  branchColor?: string;
  note?: string;
  noteId?: string;
  highlightColor?: NoteHighlightTone;
};

export type NativeMindmap = {
  id: string;
  version: 1;
  rootId: string;
  x: number;
  y: number;
  layout: MindmapLayoutDirection;
  edgeStyle: MindmapEdgeStyle;
  nodes: NativeMindmapNode[];
  updatedAt?: number;
};

export type MindmapCardPreview = {
  noteId: string;
  title: string;
  excerpt?: string;
  kind?: NoteKind;
  highlightColor?: NoteHighlightTone;
  sourceTitle?: string;
  sourceLocationLabel?: string;
  tags?: readonly string[];
};

export type MindmapCardRenderOptions = {
  editing: boolean;
  activationPoint?: { clientX: number; clientY: number } | null;
  onEscapeEdit: () => void;
};

export type MindmapViewport = {
  scrollX: number;
  scrollY: number;
  zoom: number;
};

export type MindmapNodeSize = {
  width: number;
  height: number;
};

export function isMindmapLayoutDirection(value: unknown): value is MindmapLayoutDirection {
  return typeof value === "string" && LAYOUT_SET.has(value);
}

export function isMindmapEdgeStyle(value: unknown): value is MindmapEdgeStyle {
  return typeof value === "string" && EDGE_STYLE_SET.has(value);
}

export function isMindmapBranchTone(value: unknown): value is MindmapBranchTone {
  return typeof value === "string" && BRANCH_TONE_SET.has(value);
}

export function isNoteHighlightTone(value: unknown): value is NoteHighlightTone {
  return typeof value === "string" && HIGHLIGHT_TONE_SET.has(value);
}

function blendHexWithWhite(hex: string, whiteRatio: number): string {
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  const mix = (channel: number) =>
    Math.round(channel + (255 - channel) * whiteRatio)
      .toString(16)
      .padStart(2, "0");
  return `#${mix(r)}${mix(g)}${mix(b)}`;
}

export function normalizeBranchColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (isMindmapBranchTone(trimmed)) return trimmed;
  const hex = normalizeNoteHexColor(trimmed);
  if (!hex) return undefined;
  return LEGACY_HEX_TO_TONE[hex] ?? hex;
}

export function resolveBranchPalette(branchColor?: string): MindmapBranchPaletteEntry {
  if (!branchColor) return MINDMAP_BRANCH_COLOR_MAP.default;
  const trimmed = branchColor.trim();
  if (isMindmapBranchTone(trimmed)) {
    return MINDMAP_BRANCH_COLOR_MAP[trimmed];
  }
  const hex = normalizeNoteHexColor(trimmed);
  if (hex) {
    const mappedTone = LEGACY_HEX_TO_TONE[hex];
    if (mappedTone) return MINDMAP_BRANCH_COLOR_MAP[mappedTone];
    return {
      tone: "default",
      label: hex,
      stroke: hex,
      fill: blendHexWithWhite(hex, 0.9),
      border: blendHexWithWhite(hex, 0.55),
    };
  }
  return MINDMAP_BRANCH_COLOR_MAP.default;
}

function normalizeNode(raw: unknown, fallbackOrder: number): NativeMindmapNode | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id) return null;

  const parentId =
    typeof record.parentId === "string" && record.parentId.trim().length > 0
      ? record.parentId.trim()
      : null;
  const text = typeof record.text === "string" ? record.text : "";
  const order =
    typeof record.order === "number" && Number.isFinite(record.order) ? record.order : fallbackOrder;
  const side =
    record.side === "left" || record.side === "right" ? (record.side as MindmapNodeSide) : undefined;
  const collapsed = record.collapsed === true ? true : undefined;
  const branchColor = normalizeBranchColor(record.branchColor);
  const rawNote = typeof record.note === "string" ? record.note : undefined;
  const note = rawNote && rawNote.trim().length > 0 ? rawNote : undefined;
  const noteId =
    typeof record.noteId === "string" && record.noteId.trim().length > 0
      ? record.noteId.trim()
      : undefined;
  const highlightColor = isNoteHighlightTone(record.highlightColor)
    ? record.highlightColor
    : undefined;

  return {
    id,
    parentId,
    text,
    order,
    ...(side ? { side } : {}),
    ...(collapsed ? { collapsed } : {}),
    ...(branchColor ? { branchColor } : {}),
    ...(note ? { note } : {}),
    ...(noteId ? { noteId } : {}),
    ...(highlightColor ? { highlightColor } : {}),
  };
}

function sanitizeMindmapTree(
  rawNodes: readonly NativeMindmapNode[],
  requestedRootId: string,
): { rootId: string; nodes: NativeMindmapNode[] } | null {
  if (rawNodes.length === 0) return null;

  // Deduplicate by node id, keeping first occurrence.
  const byId = new Map<string, NativeMindmapNode>();
  for (const node of rawNodes) {
    if (!byId.has(node.id)) {
      byId.set(node.id, { ...node });
    }
  }
  const nodes = Array.from(byId.values());
  if (nodes.length === 0) return null;

  let root =
    byId.get(requestedRootId) ??
    nodes.find((n) => n.parentId === null) ??
    nodes[0]!;
  const rootId = root.id;
  root = { ...root, parentId: null };
  byId.set(rootId, root);

  // Repair dangling parents, secondary roots, and self-references.
  for (const [id, node] of byId.entries()) {
    if (id === rootId) continue;
    if (!node.parentId || node.parentId === id || !byId.has(node.parentId)) {
      byId.set(id, { ...node, parentId: rootId });
    }
  }

  // Break any remaining cycles by attaching the cycle entry node to root.
  for (const id of byId.keys()) {
    if (id === rootId) continue;
    const seen = new Set<string>([id]);
    let cursor = byId.get(id)?.parentId ?? null;
    while (cursor && cursor !== rootId) {
      if (seen.has(cursor)) {
        const node = byId.get(id)!;
        byId.set(id, { ...node, parentId: rootId });
        break;
      }
      seen.add(cursor);
      cursor = byId.get(cursor)?.parentId ?? null;
    }
  }

  return { rootId, nodes: Array.from(byId.values()) };
}

export function parseNativeMindmap(raw: unknown): NativeMindmap | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id) return null;
  if (record.version !== 1) return null;
  if (!Array.isArray(record.nodes)) return null;

  const normalizedNodes: NativeMindmapNode[] = [];
  for (let i = 0; i < record.nodes.length; i += 1) {
    const node = normalizeNode(record.nodes[i], i);
    if (node) normalizedNodes.push(node);
  }

  const requestedRootId = typeof record.rootId === "string" ? record.rootId.trim() : "";
  const sanitized = sanitizeMindmapTree(normalizedNodes, requestedRootId);
  if (!sanitized) return null;

  const x = typeof record.x === "number" && Number.isFinite(record.x) ? record.x : 0;
  const y = typeof record.y === "number" && Number.isFinite(record.y) ? record.y : 0;
  const layout = isMindmapLayoutDirection(record.layout) ? record.layout : "right";
  const edgeStyle = isMindmapEdgeStyle(record.edgeStyle) ? record.edgeStyle : "bezier";
  const updatedAt =
    typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : undefined;

  return {
    id,
    version: 1,
    rootId: sanitized.rootId,
    x,
    y,
    layout,
    edgeStyle,
    nodes: sanitized.nodes,
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}

export function parseNativeMindmaps(raw: unknown): NativeMindmap[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const result: NativeMindmap[] = [];
  for (const entry of raw) {
    const parsed = parseNativeMindmap(entry);
    if (!parsed || seenIds.has(parsed.id)) continue;
    seenIds.add(parsed.id);
    result.push(parsed);
  }
  return result;
}
