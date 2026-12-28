import { useEffect, useMemo, useRef, useState } from "react";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import {
  ArrowUpRight,
  Code2,
  CornerUpRight,
  FileText,
  Folder,
  GitBranch,
  Hash,
  Shapes,
  Type,
} from "lucide-react";
import {
  noteFirstLine,
  noteInlineText,
  notePlainText,
  readCanvasNoteReference,
  type NoteBlockNode,
} from "../../../entities/note";
import { readCanvasWorkspaceShortcut } from "../../../entities/workspace-shortcut";
import type { Tag } from "../../../platform/api/tag-api";
import {
  ensureNoteDocument,
  useCanvasNoteSnapshot,
  useSharedNoteStore,
  type CanvasNoteStore,
} from "../../note-editor";
import type { NativeMindmap } from "../../mindmap";
import { Dialog, DialogContent, DialogHeader, SearchInput, cn } from "../../../shared/ui";
import { effectiveCanvasCodeLanguage, readCanvasCodeBlock } from "../objects/code-block/model/canvas-code-block";
import { readConnectionLabel } from "../objects/connection/model/connection-model";
import { diagramNodeFrameElementId, type StructuredDiagram } from "../objects/diagram/model/diagram";
import { isFrameElement } from "../objects/frame/canvas-frame-style";
import { useCanvasNoteTags } from "../objects/note-card/use-canvas-note-tags";

export type CanvasSearchHit = {
  key: string;
  element?: OrderedExcalidrawElement;
  mindmapId?: string;
  mindmapNodeId?: string;
  kind: "section" | "card" | "block" | "mindmap" | "shortcut" | "code" | "connection" | "diagram" | "tag" | "text";
  title: string;
  subtitle?: string;
  searchText?: string;
  noteId?: string;
  blockId?: string;
};

type SearchableBlockEntry = {
  blockId: string;
  title: string;
  searchText?: string;
  contextLabel?: string;
};

function collectSearchableBlocks(
  blocks: readonly NoteBlockNode[],
  out: SearchableBlockEntry[],
  options: { inCollapsedToggle?: boolean; inTable?: boolean } = {},
): void {
  for (const block of blocks) {
    const blockId = block.attrs.blockId;
    const contextPrefix = options.inCollapsedToggle
      ? "Collapsed toggle"
      : options.inTable
        ? "Table"
        : undefined;

    switch (block.type) {
      case "paragraph":
      case "heading": {
        const text = noteInlineText(block.content).replace(/\s+/g, " ").trim();
        if (text) {
          out.push({
            blockId,
            title: text,
            ...(contextPrefix ? { contextLabel: contextPrefix } : {}),
          });
        }
        break;
      }
      case "codeBlock": {
        const code = (block.content ?? []).map((n) => n.text).join("");
        const firstLine = code.split(/\r?\n/).find((line) => line.trim())?.trim() ?? "";
        if (firstLine) {
          out.push({
            blockId,
            title: firstLine,
            searchText: code,
            contextLabel: options.inCollapsedToggle ? "Collapsed code" : "Code",
          });
        }
        break;
      }
      case "mathBlock": {
        const latex = block.attrs.latex.replace(/\s+/g, " ").trim();
        if (latex) {
          out.push({
            blockId,
            title: latex,
            contextLabel: options.inCollapsedToggle ? "Collapsed math" : "Math",
          });
        }
        break;
      }
      case "mermaidBlock": {
        const source = block.attrs.source;
        const firstLine = source.split(/\r?\n/).find((line) => line.trim())?.trim() ?? "";
        if (firstLine) {
          out.push({
            blockId,
            title: firstLine,
            searchText: source,
            contextLabel: options.inCollapsedToggle ? "Collapsed mermaid" : "Mermaid",
          });
        }
        break;
      }
      case "toggle": {
        const [summary, body] = block.content;
        const summaryText = noteInlineText(summary?.content).replace(/\s+/g, " ").trim();
        if (summaryText) {
          out.push({
            blockId,
            title: summaryText,
            contextLabel: block.attrs.open ? "Toggle" : "Collapsed toggle",
          });
        }
        if (body?.content.length) {
          collectSearchableBlocks(body.content, out, {
            ...options,
            inCollapsedToggle: options.inCollapsedToggle || !block.attrs.open,
          });
        }
        break;
      }
      case "bulletList":
      case "orderedList":
      case "taskList":
      case "listItem":
      case "taskItem":
      case "blockquote":
        collectSearchableBlocks(block.content, out, options);
        break;
      case "table": {
        for (const row of block.content) {
          for (const cell of row.content) {
            collectSearchableBlocks(cell.content, out, { ...options, inTable: true });
          }
        }
        break;
      }
      case "imageBlock": {
        const caption = [block.attrs.caption, block.attrs.alt].filter(Boolean).join(" ").trim();
        if (caption) {
          out.push({
            blockId,
            title: caption,
            contextLabel: contextPrefix ?? "Image",
          });
        }
        break;
      }
      case "mediaBlock": {
        const label = block.attrs.title?.trim();
        if (label) {
          out.push({
            blockId,
            title: label,
            contextLabel: contextPrefix ?? "Media",
          });
        }
        break;
      }
      case "bookmarkBlock": {
        const label = block.attrs.title?.trim() || block.attrs.url?.trim() || "";
        const extra = [block.attrs.title, block.attrs.description, block.attrs.url].filter(Boolean).join(" ");
        if (label) {
          out.push({
            blockId,
            title: label,
            searchText: extra !== label ? extra : undefined,
            contextLabel: contextPrefix ?? "Bookmark",
          });
        }
        break;
      }
      case "embedBlock": {
        const label = block.attrs.label?.trim();
        if (label) {
          out.push({
            blockId,
            title: label,
            contextLabel: contextPrefix ?? "Embed",
          });
        }
        break;
      }
      case "horizontalRule":
        break;
    }
  }
}

export function CanvasSearchDialog({
  open,
  elements,
  noteStore,
  workspaceId = "",
  workspaceTitles,
  diagrams = [],
  mindmaps = [],
  tagsByNoteId,
  onOpenChange,
  onSelectHit,
}: {
  open: boolean;
  elements: readonly OrderedExcalidrawElement[];
  noteStore?: CanvasNoteStore;
  workspaceId?: string;
  workspaceTitles?: ReadonlyMap<string, string>;
  diagrams?: readonly StructuredDiagram[];
  mindmaps?: readonly NativeMindmap[];
  tagsByNoteId?: ReadonlyMap<string, readonly Tag[]>;
  onOpenChange: (open: boolean) => void;
  onSelectHit: (hit: CanvasSearchHit) => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());

  const fallbackStore = useSharedNoteStore();
  const activeStore = noteStore ?? fallbackStore;
  const noteSnapshot = useCanvasNoteSnapshot(activeStore);
  const loadedTagsByNoteId = useCanvasNoteTags(tagsByNoteId ? "" : workspaceId);
  const effectiveTagsByNoteId = tagsByNoteId ?? loadedTagsByNoteId;

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
    }
  }, [open]);

  const allHits = useMemo<CanvasSearchHit[]>(() => {
    const hits: CanvasSearchHit[] = [];
    const elById = new Map<string, OrderedExcalidrawElement>();
    const diagramElementIds = new Set<string>();

    for (const el of elements) {
      if (!el.isDeleted) elById.set(el.id, el);
    }

    for (const diagram of diagrams) {
      for (const group of diagram.groups) {
        const el = elById.get(group.elementId);
        if (!el) continue;
        diagramElementIds.add(el.id);
        hits.push({
          key: `diag-grp-${diagram.id}-${group.id}`,
          element: el,
          kind: "diagram",
          title: group.label,
          subtitle: "Diagram group",
        });
      }
      for (const node of diagram.nodes) {
        const el = elById.get(node.elementId) ?? elById.get(diagramNodeFrameElementId(node.elementId));
        if (!el) continue;
        diagramElementIds.add(node.elementId);
        diagramElementIds.add(el.id);
        hits.push({
          key: `diag-node-${diagram.id}-${node.id}`,
          element: el,
          kind: "diagram",
          title: node.label,
          subtitle: "Diagram node",
        });
      }
      for (const edge of diagram.edges) {
        if (!edge.label?.trim()) continue;
        const el = elById.get(edge.elementId);
        if (!el) continue;
        diagramElementIds.add(el.id);
        hits.push({
          key: `diag-edge-${diagram.id}-${edge.id}`,
          element: el,
          kind: "diagram",
          title: edge.label.trim(),
          subtitle: "Diagram connection",
        });
      }
    }

    for (const el of elements) {
      if (el.isDeleted) continue;

      if (isFrameElement(el)) {
        const name = "name" in el && typeof el.name === "string" && el.name.trim() ? el.name.trim() : "Section";
        hits.push({ key: `sec-${el.id}`, element: el, kind: "section", title: name, subtitle: "Section" });
        continue;
      }

      const shortcut = readCanvasWorkspaceShortcut(el);
      if (shortcut) {
        const title = workspaceTitles?.get(shortcut.targetWorkspaceId)?.trim() || "Workspace";
        hits.push({
          key: `sc-${el.id}`,
          element: el,
          kind: "shortcut",
          title,
          subtitle: "Workspace shortcut",
        });
        continue;
      }

      const codeBlock = readCanvasCodeBlock(el);
      if (codeBlock) {
        const lang = effectiveCanvasCodeLanguage(codeBlock);
        const firstLine = codeBlock.code.split("\n").find((line) => line.trim())?.trim() ?? "";
        hits.push({
          key: `code-${el.id}`,
          element: el,
          kind: "code",
          title: firstLine || `${lang} code block`,
          subtitle: `${lang} code`,
          searchText: codeBlock.code,
        });
        continue;
      }

      const noteRef = readCanvasNoteReference(el);
      if (noteRef) {
        const entry = noteSnapshot.entries[noteRef.noteId];
        const doc = entry?.status === "ready" ? entry.note.document : activeStore.readDocument(noteRef.noteId);
        const title = (doc ? noteFirstLine(doc) : "") || "Untitled Card";
        const tags = effectiveTagsByNoteId.get(noteRef.noteId) ?? [];
        const tagSearch = tags.map((tag) => `#${tag.name}`).join(" ");
        hits.push({
          key: `card-${el.id}`,
          element: el,
          kind: "card",
          title,
          subtitle: "Card",
          searchText: tagSearch ? `${title} ${tagSearch}` : undefined,
          noteId: noteRef.noteId,
        });
        for (const tag of tags) {
          hits.push({
            key: `tag-${el.id}-${tag.id}`,
            element: el,
            kind: "tag",
            title: `#${tag.name}`,
            subtitle: `Tag on ${title}`,
            noteId: noteRef.noteId,
          });
        }
        if (doc) {
          const normalizedDoc = ensureNoteDocument(doc);
          const searchableBlocks: SearchableBlockEntry[] = [];
          collectSearchableBlocks(normalizedDoc.content, searchableBlocks);
          for (let i = 0; i < searchableBlocks.length; i += 1) {
            const item = searchableBlocks[i]!;
            if (i === 0 && item.title === title) continue;
            hits.push({
              key: `blk-${el.id}-${item.blockId}-${i}`,
              element: el,
              kind: "block",
              title: item.title,
              subtitle: item.contextLabel ? `${item.contextLabel} in ${title}` : `Block in ${title}`,
              ...(item.searchText ? { searchText: item.searchText } : {}),
              noteId: noteRef.noteId,
              blockId: item.blockId,
            });
          }
        }
        continue;
      }

      if (el.type === "arrow") {
        const label = readConnectionLabel(el);
        if (label) {
          hits.push({
            key: `conn-${el.id}`,
            element: el,
            kind: "connection",
            title: label,
            subtitle: "Connection",
          });
        }
        continue;
      }

      if (el.type === "text" && "text" in el && typeof el.text === "string" && el.text.trim()) {
        const containerId = "containerId" in el && typeof el.containerId === "string" ? el.containerId : null;
        if (containerId && diagramElementIds.has(containerId)) continue;
        hits.push({
          key: `txt-${el.id}`,
          element: el,
          kind: "text",
          title: el.text.trim().split("\n")[0] ?? "Text",
          subtitle: "Text",
        });
      }
    }

    for (const mm of mindmaps) {
      const rootNode = mm.nodes.find((node) => node.id === mm.rootId);
      const readLinkedDoc = (noteId: string) => {
        const entry = noteSnapshot.entries[noteId];
        return entry?.status === "ready" ? entry.note.document : activeStore.readDocument(noteId);
      };
      const rootDoc = rootNode?.noteId ? readLinkedDoc(rootNode.noteId) : undefined;
      const rootTitle = (rootDoc ? noteFirstLine(rootDoc) : "") || rootNode?.text.trim() || "Mindmap";

      for (const node of mm.nodes) {
        const isRoot = node.id === mm.rootId;
        const linkedDoc = node.noteId ? readLinkedDoc(node.noteId) : undefined;
        const nodeTitle =
          (linkedDoc ? noteFirstLine(linkedDoc) : "")
          || node.text.trim()
          || (isRoot ? "Mindmap root" : "Mindmap node");
        const hiddenNote = !node.noteId && node.note?.trim() ? node.note.trim() : undefined;
        const extraSearch = [linkedDoc ? notePlainText(linkedDoc) : undefined, hiddenNote]
          .filter(Boolean)
          .join("\n") || undefined;
        const baseSubtitle = isRoot ? "Mindmap root" : `Mindmap · ${rootTitle}`;
        hits.push({
          key: `mm-${mm.id}-${node.id}`,
          mindmapId: mm.id,
          mindmapNodeId: node.id,
          kind: "mindmap",
          title: nodeTitle,
          subtitle: hiddenNote ? `${baseSubtitle} · Note` : baseSubtitle,
          ...(extraSearch ? { searchText: extraSearch } : {}),
          ...(node.noteId ? { noteId: node.noteId } : {}),
        });
      }
    }
    return hits;
  }, [activeStore, diagrams, effectiveTagsByNoteId, elements, mindmaps, noteSnapshot.entries, workspaceTitles]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allHits.slice(0, 40);
    return allHits
      .filter(
        (h) =>
          h.title.toLowerCase().includes(q) ||
          (h.subtitle && h.subtitle.toLowerCase().includes(q)) ||
          (h.searchText && h.searchText.toLowerCase().includes(q)),
      )
      .slice(0, 40);
  }, [allHits, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const activeHit = filtered[activeIndex];
    if (activeHit) {
      itemRefs.current.get(activeHit.key)?.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, filtered, open]);

  const commitSelection = (hit: CanvasSearchHit | undefined) => {
    if (!hit) return;
    onSelectHit(hit);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg p-3">
        <DialogHeader title="Search this whiteboard" />
        <div
          className="mt-2 space-y-2"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIndex((i) => Math.min(i + 1, Math.max(0, filtered.length - 1)));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIndex((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              commitSelection(filtered[activeIndex]);
            }
          }}
        >
          <SearchInput
            autoFocus
            value={query}
            onChange={(value) => setQuery(value)}
            placeholder="Search cards, tags, code, connections, diagrams..."
            aria-label="Search this whiteboard"
          />

          <div className="max-h-72 overflow-y-auto rounded-md border border-line bg-canvas p-1 no-scrollbar">
            {filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted">
                No matching items on this whiteboard.
              </p>
            ) : (
              <ul className="space-y-0.5">
                {filtered.map((hit, idx) => {
                  const active = idx === activeIndex;
                  const Icon =
                    hit.kind === "section"
                      ? Folder
                      : hit.kind === "mindmap"
                        ? GitBranch
                        : hit.kind === "shortcut"
                          ? CornerUpRight
                          : hit.kind === "code"
                            ? Code2
                            : hit.kind === "connection"
                              ? ArrowUpRight
                              : hit.kind === "diagram"
                                ? Shapes
                                : hit.kind === "tag"
                                  ? Hash
                                  : hit.kind === "text"
                                    ? Type
                                    : FileText;
                  return (
                    <li key={hit.key}>
                      <button
                        ref={(node) => {
                          if (node) itemRefs.current.set(hit.key, node);
                          else itemRefs.current.delete(hit.key);
                        }}
                        type="button"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => commitSelection(hit)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
                          active ? "bg-tint text-accent" : "text-ink hover:bg-tint",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Icon className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                          <span className="truncate font-medium">{hit.title}</span>
                          {hit.subtitle ? (
                            <span className="truncate text-2xs text-muted">{hit.subtitle}</span>
                          ) : null}
                        </span>
                        {active ? (
                          <span className="shrink-0 rounded-sm border border-accent/30 bg-surface px-1.5 py-0.5 text-2xs font-medium text-accent">
                            Show ⏎
                          </span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
