import { Node, mergeAttributes } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import {
  AlertTriangle,
  CalendarDays,
  ExternalLink,
  FileText,
  Hash,
  Map as MapIcon,
  Repeat2,
} from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  noteFirstLine,
  noteInlineText,
  notePlainText,
  type NoteBlockNode,
  type NoteDocument,
} from "../../../entities/note";
import {
  Button,
  FloatingRectPortal,
  cn,
  type FloatingAnchorRect,
} from "../../../shared/ui";
import {
  findBlockById,
  findBlockPreviewInDoc,
  noteDocBodyExcerpt,
} from "../model/doc/note-doc-helpers";
import { resolveUnresolvedReferenceKind } from "../model/doc/unresolved-reference";
import { useNoteSurfaceActions } from "../surfaces/note-surface-actions";
import { UnresolvedReferencePopover } from "../editor/UnresolvedReferencePopover";
import { useReferencedCanvasNote } from "../store/use-note-store";

export type NoteReferenceTargetType = "note" | "block" | "workspace" | "date";

export type NoteReferenceTarget = {
  targetType: NoteReferenceTargetType;
  targetId: string;
  targetBlockId?: string | null;
  date?: string | null;
  label?: string;
  timestamp?: string | null;
};

export type ReferenceNavigateHandler = (
  target: NoteReferenceTarget,
  modifiers: { altKey: boolean; metaKey: boolean; ctrlKey: boolean },
) => void;

export interface NoteReferenceNodeOptions {
  onNavigateReference?: ReferenceNavigateHandler;
}

export interface EmbedBlockNodeOptions {
  onNavigateReference?: ReferenceNavigateHandler;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    noteReference: {
      insertNoteReference: (target: NoteReferenceTarget) => ReturnType;
    };
    embedBlock: {
      insertEmbedBlock: (attrs: {
        targetType: "note" | "block";
        targetNoteId: string;
        targetBlockId?: string | null;
        label?: string;
      }) => ReturnType;
    };
  }
}

// ============================================================================
// Embed Cycle Context (prevents A -> A and A -> B -> A recursive embeds)
// ============================================================================

const EMPTY_ANCESTOR_SET: ReadonlySet<string> = new Set();

export const EmbedCycleContext = createContext<ReadonlySet<string>>(EMPTY_ANCESTOR_SET);

export function EmbedCycleProvider({
  noteId,
  children,
}: {
  noteId?: string | null;
  children: ReactNode;
}) {
  const parent = useContext(EmbedCycleContext);
  const next = useMemo(() => {
    if (!noteId) return parent;
    if (parent.has(noteId)) return parent;
    const set = new Set(parent);
    set.add(noteId);
    return set;
  }, [noteId, parent]);

  return (
    <EmbedCycleContext.Provider value={next}>
      {children}
    </EmbedCycleContext.Provider>
  );
}

export function useEmbedCycleAncestors(): ReadonlySet<string> {
  return useContext(EmbedCycleContext);
}

// ============================================================================
// NoteReferenceNode (Inline)
// ============================================================================

const HOVER_PREVIEW_DELAY_MS = 350;

function normalizeTargetType(raw: unknown): NoteReferenceTargetType {
  if (raw === "block" || raw === "workspace" || raw === "date") return raw;
  return "note";
}

function NoteReferenceNodeView({
  node,
  editor,
  getPos,
  extension,
  selected,
  updateAttributes,
}: NodeViewProps) {
  const targetType = normalizeTargetType(node.attrs.targetType);
  const targetId = typeof node.attrs.targetId === "string" ? node.attrs.targetId : "";
  const targetBlockId = typeof node.attrs.targetBlockId === "string" && node.attrs.targetBlockId
    ? node.attrs.targetBlockId
    : null;
  const date = typeof node.attrs.date === "string" && node.attrs.date ? node.attrs.date : null;
  const fallbackLabel = typeof node.attrs.label === "string" ? node.attrs.label : "";
  const timestamp = typeof node.attrs.timestamp === "string" && node.attrs.timestamp
    ? node.attrs.timestamp
    : null;

  const isCalendarDateId = /^\d{4}-\d{2}-\d{2}$/.test(targetId);
  const shouldLookupNote = targetType === "note"
    || targetType === "block"
    || (targetType === "date" && Boolean(targetId) && !isCalendarDateId);
  const entry = useReferencedCanvasNote(shouldLookupNote ? targetId : "");
  const surfaceActions = useNoteSurfaceActions();

  const [hoverRect, setHoverRect] = useState<FloatingAnchorRect | null>(null);
  const [recoveryAnchor, setRecoveryAnchor] = useState<FloatingAnchorRect | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
    }
  }, []);

  const resolution = useMemo(() => {
    if (!shouldLookupNote) {
      return {
        state: "ready" as const,
        title: fallbackLabel || date || targetId || "Reference",
        preview: targetType === "workspace" ? "Workspace map" : date ? `Journal · ${date}` : "",
        missingBlock: false,
      };
    }

    if (!targetId) {
      return {
        state: "unresolved" as const,
        title: fallbackLabel || "Unresolved reference",
        preview: "Reference target is empty.",
        missingBlock: false,
      };
    }

    if (entry.status === "loading") {
      return {
        state: "loading" as const,
        title: fallbackLabel || "Loading…",
        preview: "Loading reference…",
        missingBlock: false,
      };
    }

    if (entry.status === "trashed") {
      return {
        state: "unresolved" as const,
        title: fallbackLabel || noteFirstLine(entry.note.document) || "Trashed card",
        preview: "Target note is in Trash.",
        missingBlock: false,
      };
    }

    if (entry.status === "missing" || entry.status === "failed") {
      return {
        state: "unresolved" as const,
        title: fallbackLabel || "Unresolved reference",
        preview: entry.status === "failed" ? entry.message : "Target note no longer exists.",
        missingBlock: false,
      };
    }

    const doc = entry.note.document;
    const liveNoteTitle = noteFirstLine(doc) || fallbackLabel || "Untitled";

    if (targetType === "block") {
      const blockMatch = targetBlockId ? findBlockById(doc, targetBlockId) : null;
      if (!blockMatch) {
        return {
          state: "unresolved" as const,
          title: fallbackLabel || liveNoteTitle,
          preview: "Referenced block was deleted or moved.",
          missingBlock: true,
        };
      }
      const blockExcerpt = findBlockPreviewInDoc(doc, targetBlockId!, 140) || liveNoteTitle;
      return {
        state: "ready" as const,
        title: fallbackLabel || blockExcerpt,
        preview: blockExcerpt,
        missingBlock: false,
      };
    }

    return {
      state: "ready" as const,
      title: targetType === "date" ? (date || liveNoteTitle) : liveNoteTitle,
      preview: noteDocBodyExcerpt(doc, 160) || "No additional content",
      missingBlock: false,
    };
  }, [date, entry, fallbackLabel, shouldLookupNote, targetBlockId, targetId, targetType]);

  const isUnresolved = resolution.state === "unresolved";
  const unresolvedKind = useMemo(
    () => (
      isUnresolved
        ? resolveUnresolvedReferenceKind({
            entryStatus: entry.status,
            targetNoteId: targetId,
            missingBlock: resolution.missingBlock,
          })
        : null
    ),
    [entry.status, isUnresolved, resolution.missingBlock, targetId],
  );

  useEffect(() => {
    if (!isUnresolved && recoveryAnchor) {
      setRecoveryAnchor(null);
    }
  }, [isUnresolved, recoveryAnchor]);

  const handleMouseEnter = () => {
    if (recoveryAnchor) return;
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      const rect = pillRef.current?.getBoundingClientRect();
      if (rect) {
        setHoverRect({ top: rect.top, left: rect.left, bottom: rect.bottom });
      }
    }, HOVER_PREVIEW_DELAY_MS);
  };

  const handleMouseLeave = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverRect(null);
  };

  const openNoteById = (noteIdToOpen: string) => {
    const options = extension.options as NoteReferenceNodeOptions | undefined;
    if (options?.onNavigateReference) {
      options.onNavigateReference(
        { targetType: "note", targetId: noteIdToOpen },
        { altKey: false, metaKey: false, ctrlKey: false },
      );
      return;
    }
    surfaceActions.openInSideCards?.(noteIdToOpen);
  };

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setHoverRect(null);

    if (isUnresolved) {
      const rect = pillRef.current?.getBoundingClientRect();
      if (rect) {
        setRecoveryAnchor({ top: rect.top, left: rect.left, bottom: rect.bottom });
      }
      return;
    }

    const target: NoteReferenceTarget = {
      targetType,
      targetId,
      targetBlockId,
      date,
      label: resolution.title,
      timestamp,
    };

    const options = extension.options as NoteReferenceNodeOptions | undefined;
    if (options?.onNavigateReference) {
      options.onNavigateReference(target, {
        altKey: event.altKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
      });
      return;
    }

    if ((event.ctrlKey || event.metaKey) && !event.altKey && targetId && targetType !== "workspace") {
      if (surfaceActions.onOpenNoteInBackgroundTab) {
        surfaceActions.onOpenNoteInBackgroundTab(targetId);
        return;
      }
    }

    if (event.altKey && targetId && surfaceActions.openInSideCards && targetType !== "workspace") {
      surfaceActions.openInSideCards(targetId, {
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
      });
    }
  };

  const handleAuxClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (event.button !== 1 || isUnresolved || targetType === "workspace" || !targetId) return;
    if (!surfaceActions.onOpenNoteInBackgroundTab) return;
    event.preventDefault();
    event.stopPropagation();
    setHoverRect(null);
    surfaceActions.onOpenNoteInBackgroundTab(targetId);
  };

  const canMutateEditor = Boolean(editor?.isEditable);

  const handleRelink = canMutateEditor
    ? ({ targetNoteId: nextId, label: nextLabel }: { targetNoteId: string; label: string }) => {
        updateAttributes({
          targetType: "note",
          targetId: nextId,
          targetBlockId: null,
          label: nextLabel,
        });
      }
    : undefined;

  const handleConvertToPlainText = canMutateEditor
    ? (plainText: string) => {
        const pos = typeof getPos === "function" ? getPos() : null;
        if (typeof pos !== "number") return;
        editor
          .chain()
          .focus()
          .insertContentAt({ from: pos, to: pos + node.nodeSize }, plainText)
          .run();
      }
    : undefined;

  const Icon = isUnresolved
    ? AlertTriangle
    : targetType === "date"
      ? CalendarDays
      : targetType === "block"
        ? Hash
        : targetType === "workspace"
          ? MapIcon
          : FileText;

  return (
    <NodeViewWrapper as="span" className="inline-block align-baseline">
      <button
        ref={pillRef}
        type="button"
        contentEditable={false}
        data-note-reference=""
        data-target-type={targetType}
        data-target-id={targetId}
        data-reference-state={resolution.state}
        title={isUnresolved ? `Unresolved reference — click to recover (${resolution.preview})` : resolution.title}
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onClick={handleClick}
        onAuxClick={handleAuxClick}
        className={cn(
          "inline-flex max-w-[260px] cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 align-baseline text-xs font-medium transition-colors",
          isUnresolved
            ? "border border-danger/35 bg-danger/10 text-danger line-through decoration-danger/60 hover:bg-danger/15"
            : targetType === "workspace"
              ? "border border-line bg-canvas text-ink hover:bg-tint"
              : "bg-tint/80 text-accent hover:bg-tint",
          selected && !isUnresolved && "bg-tint",
        )}
      >
        <Icon className="size-3 shrink-0" aria-hidden="true" />
        <span className="truncate">
          {isUnresolved ? `Unresolved: ${resolution.title}` : resolution.title}
        </span>
      </button>

      {hoverRect && !recoveryAnchor && (
        <FloatingRectPortal
          rect={hoverRect}
          width={276}
          height={120}
          placement="below"
          gap={6}
          role="tooltip"
          ariaLabel={resolution.title}
          className="pointer-events-none p-2.5"
        >
          <div className="space-y-1">
            <div className={cn("truncate text-sm font-semibold", isUnresolved ? "text-danger" : "text-ink")}>
              {isUnresolved ? "Unresolved reference" : resolution.title}
            </div>
            <p className="m-0 line-clamp-3 text-xs leading-snug text-muted">
              {resolution.preview}
            </p>
            {isUnresolved ? (
              <div className="pt-0.5 text-2xs text-muted/80">
                Click to restore, relink, or convert to text
              </div>
            ) : targetType !== "workspace" ? (
              <div className="pt-0.5 text-2xs text-muted/80">
                Click to open · Alt+Click for Side Cards
              </div>
            ) : null}
          </div>
        </FloatingRectPortal>
      )}

      {recoveryAnchor && unresolvedKind && (
        <UnresolvedReferencePopover
          anchor={recoveryAnchor}
          kind={unresolvedKind}
          targetNoteId={targetId}
          label={fallbackLabel || resolution.title}
          onClose={() => setRecoveryAnchor(null)}
          onRelink={handleRelink}
          onConvertToPlainText={handleConvertToPlainText}
          onOpenCard={openNoteById}
        />
      )}
    </NodeViewWrapper>
  );
}

export const NoteReferenceNode = Node.create<NoteReferenceNodeOptions>({
  name: "noteReference",

  group: "inline",

  inline: true,

  atom: true,

  addOptions() {
    return {
      onNavigateReference: undefined,
    };
  },

  addAttributes() {
    return {
      targetType: {
        default: "note" satisfies NoteReferenceTargetType,
        parseHTML: (element) => normalizeTargetType(element.getAttribute("data-target-type")),
        renderHTML: (attributes) => ({ "data-target-type": normalizeTargetType(attributes.targetType) }),
      },
      targetId: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-target-id") ?? "",
        renderHTML: (attributes) => ({ "data-target-id": String(attributes.targetId ?? "") }),
      },
      targetBlockId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-target-block-id") || null,
        renderHTML: (attributes) => (attributes.targetBlockId ? { "data-target-block-id": String(attributes.targetBlockId) } : {}),
      },
      date: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-date") || null,
        renderHTML: (attributes) => (attributes.date ? { "data-date": String(attributes.date) } : {}),
      },
      label: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-label") ?? element.textContent ?? "",
        renderHTML: (attributes) => (attributes.label ? { "data-label": String(attributes.label) } : {}),
      },
      timestamp: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-timestamp") || null,
        renderHTML: (attributes) => (attributes.timestamp ? { "data-timestamp": String(attributes.timestamp) } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-note-reference]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-note-reference": "" })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(NoteReferenceNodeView);
  },

  addCommands() {
    return {
      insertNoteReference:
        (target) =>
        ({ commands }) => {
          return commands.insertContent({
            type: this.name,
            attrs: {
              targetType: normalizeTargetType(target.targetType),
              targetId: target.targetId,
              targetBlockId: target.targetBlockId ?? null,
              date: target.date ?? null,
              label: target.label ?? "",
              timestamp: target.timestamp ?? null,
            },
          });
        },
    };
  },
});

// ============================================================================
// EmbedBlockNode (Live Read-Only Block/Note Embed with Cycle Guard)
// ============================================================================

function renderReadOnlyBlockPreview(block: NoteBlockNode, index: number): ReactNode {
  const key = block.attrs?.blockId || `blk_${index}`;
  switch (block.type) {
    case "paragraph": {
      const text = noteInlineText(block.content);
      return <p key={key} className="my-1 text-xs leading-relaxed text-ink">{text || "\u00a0"}</p>;
    }
    case "heading": {
      const text = noteInlineText(block.content);
      const level = block.attrs.level;
      return (
        <div
          key={key}
          className={cn(
            "my-1 font-semibold text-ink",
            level === 1 ? "text-base" : level === 2 ? "text-sm" : "text-xs",
          )}
        >
          {text}
        </div>
      );
    }
    case "bulletList":
      return (
        <ul key={key} className="my-1 list-disc space-y-0.5 pl-4 text-xs text-ink">
          {block.content.map((item, idx) => (
            <li key={item.attrs.blockId || idx}>
              {item.content.map((child, cIdx) => renderReadOnlyBlockPreview(child, cIdx))}
            </li>
          ))}
        </ul>
      );
    case "orderedList":
      return (
        <ol key={key} className="my-1 list-decimal space-y-0.5 pl-4 text-xs text-ink">
          {block.content.map((item, idx) => (
            <li key={item.attrs.blockId || idx}>
              {item.content.map((child, cIdx) => renderReadOnlyBlockPreview(child, cIdx))}
            </li>
          ))}
        </ol>
      );
    case "taskList":
      return (
        <ul key={key} className="my-1 space-y-0.5 pl-1 text-xs text-ink">
          {block.content.map((item, idx) => (
            <li key={item.attrs.blockId || idx} className="flex items-start gap-1.5">
              <span className="mt-0.5 font-mono text-2xs text-muted">
                {item.attrs.checked ? "[x]" : "[ ]"}
              </span>
              <div className="min-w-0 flex-1">
                {item.content.map((child, cIdx) => renderReadOnlyBlockPreview(child, cIdx))}
              </div>
            </li>
          ))}
        </ul>
      );
    case "blockquote":
      return (
        <blockquote key={key} className="my-1 border-l-2 border-accent/50 pl-2.5 text-xs text-muted">
          {block.content.map((child, cIdx) => renderReadOnlyBlockPreview(child, cIdx))}
        </blockquote>
      );
    case "toggle": {
      const [summary, body] = block.content;
      return (
        <div key={key} className="my-1">
          <div className="text-xs font-medium text-ink">
            ▸ {noteInlineText(summary?.content)}
          </div>
          {block.attrs.open && body?.content.length ? (
            <div className="mt-0.5 border-l border-line pl-2.5">
              {body.content.map((child, cIdx) => renderReadOnlyBlockPreview(child, cIdx))}
            </div>
          ) : null}
        </div>
      );
    }
    case "codeBlock":
      return (
        <pre key={key} className="my-1 overflow-x-auto rounded-md border border-line bg-canvas p-2 font-mono text-2xs text-ink">
          <code>{(block.content ?? []).map((t) => t.text).join("")}</code>
        </pre>
      );
    case "mathBlock":
      return (
        <div key={key} className="my-1 rounded-md border border-line bg-canvas px-2 py-1 font-mono text-2xs text-ink">
          {block.attrs.latex}
        </div>
      );
    case "mermaidBlock":
      return (
        <div key={key} className="my-1 rounded-md border border-line bg-canvas px-2 py-1 text-2xs text-muted">
          Mermaid diagram
        </div>
      );
    case "horizontalRule":
      return <hr key={key} className="my-2 border-line" />;
    case "embedBlock":
      return (
        <NestedEmbedPreview
          key={key}
          targetNoteId={block.attrs.targetNoteId}
          targetBlockId={block.attrs.targetBlockId ?? null}
          label={block.attrs.label}
        />
      );
    default: {
      const plain = notePlainText({ type: "doc", version: 2, content: [block] });
      return plain ? <p key={key} className="my-1 text-xs text-muted">{plain}</p> : null;
    }
  }
}

function NestedEmbedPreview({
  targetNoteId,
  targetBlockId,
  label,
}: {
  targetNoteId: string;
  targetBlockId: string | null;
  label?: string;
}) {
  const ancestors = useEmbedCycleAncestors();
  if (ancestors.has(targetNoteId)) {
    return (
      <div
        data-embed-state="cycle"
        className="my-1 flex items-center gap-1.5 rounded-md border border-line bg-canvas px-2 py-1.5 text-2xs text-muted"
      >
        <Repeat2 className="size-3 shrink-0 text-accent" aria-hidden="true" />
        <span>Recursive embed prevented</span>
      </div>
    );
  }
  return (
    <div className="my-1 rounded-md border border-line bg-canvas px-2 py-1 text-2xs text-muted">
      Embedded note: {label || targetNoteId}{targetBlockId ? `#${targetBlockId}` : ""}
    </div>
  );
}

function EmbedDocumentPreview({
  doc,
  targetType,
  targetBlockId,
}: {
  doc: NoteDocument;
  targetType: "note" | "block";
  targetBlockId: string | null;
}) {
  if (targetType === "block" && targetBlockId) {
    const match = findBlockById(doc, targetBlockId);
    if (!match) return null;
    return <div>{renderReadOnlyBlockPreview(match.node, 0)}</div>;
  }

  const previewBlocks = doc.content.slice(0, 12);
  if (previewBlocks.length === 0) {
    return <p className="m-0 text-xs text-muted">Empty note</p>;
  }
  return (
    <div>
      {previewBlocks.map((block, idx) => renderReadOnlyBlockPreview(block, idx))}
      {doc.content.length > previewBlocks.length && (
        <p className="mt-1 mb-0 text-2xs text-muted">
          +{doc.content.length - previewBlocks.length} more blocks…
        </p>
      )}
    </div>
  );
}

function EmbedBlockNodeView({
  node,
  editor,
  getPos,
  extension,
  selected,
  updateAttributes,
}: NodeViewProps) {
  const blockId = typeof node.attrs.blockId === "string" ? node.attrs.blockId : undefined;
  const targetType: "note" | "block" = node.attrs.targetType === "block" ? "block" : "note";
  const targetNoteId = typeof node.attrs.targetNoteId === "string" ? node.attrs.targetNoteId : "";
  const targetBlockId = typeof node.attrs.targetBlockId === "string" && node.attrs.targetBlockId
    ? node.attrs.targetBlockId
    : null;
  const fallbackLabel = typeof node.attrs.label === "string" ? node.attrs.label : "";

  const ancestors = useEmbedCycleAncestors();
  const isCycle = Boolean(targetNoteId && ancestors.has(targetNoteId));
  const entry = useReferencedCanvasNote(!isCycle && targetNoteId ? targetNoteId : "");
  const surfaceActions = useNoteSurfaceActions();
  const [recoveryAnchor, setRecoveryAnchor] = useState<FloatingAnchorRect | null>(null);
  const unresolvedCardRef = useRef<HTMLDivElement | null>(null);

  const missingBlock = entry.status === "ready"
    && targetType === "block"
    && (!targetBlockId || !findBlockById(entry.note.document, targetBlockId));

  const isUnresolved = !isCycle && (
    !targetNoteId
    || entry.status === "missing"
    || entry.status === "trashed"
    || entry.status === "failed"
    || missingBlock
  );

  const unresolvedKind = useMemo(
    () => (
      isUnresolved
        ? resolveUnresolvedReferenceKind({
            entryStatus: entry.status,
            targetNoteId,
            missingBlock,
          })
        : null
    ),
    [entry.status, isUnresolved, missingBlock, targetNoteId],
  );

  useEffect(() => {
    if (!isUnresolved && recoveryAnchor) {
      setRecoveryAnchor(null);
    }
  }, [isUnresolved, recoveryAnchor]);

  if (isCycle) {
    return (
      <NodeViewWrapper
        as="div"
        data-type="embedBlock"
        data-block-id={blockId}
        data-embed-state="cycle"
        contentEditable={false}
        className={cn(
          "my-2 flex items-center gap-2 rounded-lg border bg-canvas px-3 py-2.5 text-xs text-muted",
          selected ? "border-accent" : "border-line",
        )}
      >
        <Repeat2 className="size-4 shrink-0 text-accent" aria-hidden="true" />
        <span className="font-medium text-ink">Recursive embed prevented</span>
        <span className="truncate text-muted">({fallbackLabel || targetNoteId})</span>
      </NodeViewWrapper>
    );
  }

  if (entry.status === "loading" && targetNoteId) {
    return (
      <NodeViewWrapper
        as="div"
        data-type="embedBlock"
        data-block-id={blockId}
        data-embed-state="loading"
        contentEditable={false}
        className={cn(
          "my-2 rounded-lg border bg-surface px-3 py-3 text-xs text-muted",
          selected ? "border-accent" : "border-line",
        )}
      >
        Loading embedded note…
      </NodeViewWrapper>
    );
  }

  if (isUnresolved || entry.status !== "ready") {
    const reason = !targetNoteId
      ? "No embedded note target specified."
      : entry.status === "trashed"
        ? "Embedded note is in Trash."
        : missingBlock
          ? "Embedded block no longer exists in target note."
          : entry.status === "failed"
            ? entry.message
            : "Embedded note was deleted or is unavailable.";

    const canMutateEditor = Boolean(editor?.isEditable);

    const openRecovery = (event: MouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      const rect = (event.currentTarget ?? unresolvedCardRef.current)?.getBoundingClientRect();
      if (rect) {
        setRecoveryAnchor({ top: rect.top, left: rect.left, bottom: rect.bottom });
      }
    };

    const handleRelink = canMutateEditor
      ? ({ targetNoteId: nextId, label: nextLabel }: { targetNoteId: string; label: string }) => {
          updateAttributes({
            targetType: "note",
            targetNoteId: nextId,
            targetBlockId: null,
            label: nextLabel,
          });
        }
      : undefined;

    const handleConvertToPlainText = canMutateEditor
      ? (plainText: string) => {
          const pos = typeof getPos === "function" ? getPos() : null;
          if (typeof pos !== "number") return;
          editor
            .chain()
            .focus()
            .insertContentAt(
              { from: pos, to: pos + node.nodeSize },
              {
                type: "paragraph",
                content: plainText ? [{ type: "text", text: plainText }] : [],
              },
            )
            .run();
        }
      : undefined;

    const openNoteById = (noteIdToOpen: string) => {
      const options = extension.options as EmbedBlockNodeOptions | undefined;
      if (options?.onNavigateReference) {
        options.onNavigateReference(
          { targetType: "note", targetId: noteIdToOpen },
          { altKey: false, metaKey: false, ctrlKey: false },
        );
        return;
      }
      surfaceActions.openInSideCards?.(noteIdToOpen);
    };

    return (
      <NodeViewWrapper
        as="div"
        data-type="embedBlock"
        data-block-id={blockId}
        data-embed-state="unresolved"
        contentEditable={false}
        className={cn(
          "my-2 rounded-lg border border-danger/35 bg-danger/10 text-xs text-danger",
          selected && "ring-1 ring-accent",
        )}
      >
        <div
          ref={unresolvedCardRef}
          role="button"
          tabIndex={0}
          onMouseDown={(event) => event.preventDefault()}
          onClick={openRecovery}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              const rect = unresolvedCardRef.current?.getBoundingClientRect();
              if (rect) {
                setRecoveryAnchor({ top: rect.top, left: rect.left, bottom: rect.bottom });
              }
            }
          }}
          className="flex cursor-pointer items-start justify-between gap-2 rounded-lg px-3 py-2.5 transition-colors hover:bg-danger/15"
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                {fallbackLabel ? `Unresolved embed: ${fallbackLabel}` : "Unresolved embed"}
              </div>
              <div className="text-2xs text-danger/90">{reason}</div>
            </div>
          </div>
          <span className="shrink-0 rounded border border-danger/35 bg-surface px-1.5 py-0.5 text-2xs font-medium text-danger">
            Recover
          </span>
        </div>

        {recoveryAnchor && unresolvedKind && (
          <UnresolvedReferencePopover
            anchor={recoveryAnchor}
            kind={unresolvedKind}
            targetNoteId={targetNoteId}
            label={fallbackLabel}
            onClose={() => setRecoveryAnchor(null)}
            onRelink={handleRelink}
            onConvertToPlainText={handleConvertToPlainText}
            onOpenCard={openNoteById}
          />
        )}
      </NodeViewWrapper>
    );
  }

  const title = noteFirstLine(entry.note.document) || fallbackLabel || "Untitled note";

  const handleOpenOriginal = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const target: NoteReferenceTarget = {
      targetType,
      targetId: targetNoteId,
      targetBlockId,
      label: title,
    };
    const options = extension.options as EmbedBlockNodeOptions | undefined;
    if (options?.onNavigateReference) {
      options.onNavigateReference(target, {
        altKey: event.altKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
      });
      return;
    }
    if (event.altKey && surfaceActions.openInSideCards) {
      surfaceActions.openInSideCards(targetNoteId, {
        ...(targetBlockId ? { blockId: targetBlockId } : {}),
      });
    }
  };

  return (
    <NodeViewWrapper
      as="div"
      data-type="embedBlock"
      data-block-id={blockId}
      data-embed-state="ready"
      data-target-note-id={targetNoteId}
      contentEditable={false}
      className={cn(
        "notespace-embed-block my-2 overflow-hidden rounded-lg border bg-surface transition-colors",
        selected ? "border-accent" : "border-line",
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-line/70 bg-canvas px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {targetType === "block" ? (
            <Hash className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
          ) : (
            <FileText className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
          )}
          <span className="truncate text-xs font-semibold text-ink">{title}</span>
          {targetType === "block" && (
            <span className="shrink-0 rounded-sm bg-tint px-1.5 py-0.5 text-2xs text-muted">
              Block
            </span>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onMouseDown={(event) => event.preventDefault()}
          onClick={handleOpenOriginal}
        >
          <span>Open original</span>
          <ExternalLink className="size-3" aria-hidden="true" />
        </Button>
      </div>

      <div className="max-h-[320px] overflow-y-auto px-3 py-2">
        <EmbedCycleProvider noteId={targetNoteId}>
          <EmbedDocumentPreview
            doc={entry.note.document}
            targetType={targetType}
            targetBlockId={targetBlockId}
          />
        </EmbedCycleProvider>
      </div>
    </NodeViewWrapper>
  );
}

export const EmbedBlockNode = Node.create<EmbedBlockNodeOptions>({
  name: "embedBlock",

  group: "block",

  atom: true,

  addOptions() {
    return {
      onNavigateReference: undefined,
    };
  },

  addAttributes() {
    return {
      targetType: {
        default: "note" as "note" | "block",
        parseHTML: (element) => (element.getAttribute("data-target-type") === "block" ? "block" : "note"),
        renderHTML: (attributes) => ({
          "data-target-type": attributes.targetType === "block" ? "block" : "note",
        }),
      },
      targetNoteId: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-target-note-id") ?? "",
        renderHTML: (attributes) => ({ "data-target-note-id": String(attributes.targetNoteId ?? "") }),
      },
      targetBlockId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-target-block-id") || null,
        renderHTML: (attributes) => (attributes.targetBlockId ? { "data-target-block-id": String(attributes.targetBlockId) } : {}),
      },
      label: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-label") ?? "",
        renderHTML: (attributes) => (attributes.label ? { "data-label": String(attributes.label) } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="embedBlock"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": "embedBlock" })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(EmbedBlockNodeView);
  },

  addCommands() {
    return {
      insertEmbedBlock:
        (attrs) =>
        ({ commands }) => {
          return commands.insertContent({
            type: this.name,
            attrs: {
              targetType: attrs.targetType === "block" ? "block" : "note",
              targetNoteId: attrs.targetNoteId,
              targetBlockId: attrs.targetBlockId ?? null,
              label: attrs.label ?? "",
            },
          });
        },
    };
  },
});
