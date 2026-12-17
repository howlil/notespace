import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { AlertTriangle, Info, Lightbulb, ShieldAlert, StickyNote } from "lucide-react";
import type { NoteCalloutTone } from "../../../entities/note";
import { cn } from "../../../shared/ui";

export const CALLOUT_TONE_ORDER: readonly NoteCalloutTone[] = [
  "note",
  "info",
  "tip",
  "warning",
  "danger",
];

const CALLOUT_TONE_META: Readonly<Record<NoteCalloutTone, { label: string; colorClass: string }>> = {
  note: { label: "Note", colorClass: "text-muted" },
  info: { label: "Info", colorClass: "text-accent" },
  tip: { label: "Tip", colorClass: "text-success" },
  warning: { label: "Warning", colorClass: "text-warning" },
  danger: { label: "Danger", colorClass: "text-danger" },
};

function nextCalloutTone(current: NoteCalloutTone): NoteCalloutTone {
  const idx = CALLOUT_TONE_ORDER.indexOf(current);
  return CALLOUT_TONE_ORDER[(idx + 1) % CALLOUT_TONE_ORDER.length];
}

export function CalloutToneIcon({
  tone,
  size = 15,
  className,
}: {
  tone: NoteCalloutTone;
  size?: number;
  className?: string;
}) {
  const colorClass = CALLOUT_TONE_META[tone]?.colorClass ?? "text-muted";
  const shared = cn("shrink-0", colorClass, className);
  switch (tone) {
    case "info":
      return <Info size={size} strokeWidth={1.8} className={shared} aria-hidden="true" />;
    case "tip":
      return <Lightbulb size={size} strokeWidth={1.8} className={shared} aria-hidden="true" />;
    case "warning":
      return <AlertTriangle size={size} strokeWidth={1.8} className={shared} aria-hidden="true" />;
    case "danger":
      return <ShieldAlert size={size} strokeWidth={1.8} className={shared} aria-hidden="true" />;
    default:
      return <StickyNote size={size} strokeWidth={1.8} className={shared} aria-hidden="true" />;
  }
}

export function CalloutBlockquoteNodeView({ node, updateAttributes, editor }: NodeViewProps) {
  const rawTone = typeof node.attrs.calloutTone === "string" ? node.attrs.calloutTone : null;
  const calloutTone = rawTone && rawTone in CALLOUT_TONE_META ? (rawTone as NoteCalloutTone) : null;
  const blockId = typeof node.attrs.blockId === "string" ? node.attrs.blockId : undefined;
  const bgColor = typeof node.attrs.bgColor === "string" ? node.attrs.bgColor : undefined;
  const textColor = typeof node.attrs.textColor === "string" ? node.attrs.textColor : undefined;

  if (!calloutTone) {
    return (
      <NodeViewWrapper
        as="blockquote"
        data-block-id={blockId}
        data-bg-color={bgColor}
        data-text-color={textColor}
      >
        <NodeViewContent />
      </NodeViewWrapper>
    );
  }

  const meta = CALLOUT_TONE_META[calloutTone];
  const editable = editor.isEditable;

  return (
    <NodeViewWrapper
      as="blockquote"
      data-callout-tone={calloutTone}
      data-block-id={blockId}
      data-bg-color={bgColor}
      data-text-color={textColor}
      className="notespace-callout flex items-start gap-2.5"
    >
      {editable ? (
        <button
          type="button"
          contentEditable={false}
          aria-label={`Callout tone: ${meta.label}. Click to cycle tone`}
          title={`${meta.label} callout — click to switch tone`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            updateAttributes({ calloutTone: nextCalloutTone(calloutTone) });
          }}
          className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-tint/80"
        >
          <CalloutToneIcon tone={calloutTone} size={15} />
        </button>
      ) : (
        <span
          contentEditable={false}
          className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center"
          aria-hidden="true"
        >
          <CalloutToneIcon tone={calloutTone} size={15} />
        </span>
      )}
      <NodeViewContent className="min-w-0 flex-1" />
    </NodeViewWrapper>
  );
}
