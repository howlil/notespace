import { cn } from "../class-names";

export type SaveBadgeState = "saved" | "pending" | "saving" | "error" | "conflict";

const STATE_CONFIG: Record<
  SaveBadgeState,
  { dotClass: string; textClass: string; label: string; urgent?: boolean }
> = {
  saved: { dotClass: "bg-success", textClass: "text-muted", label: "Saved" },
  pending: { dotClass: "bg-muted", textClass: "text-muted", label: "Unsaved changes" },
  saving: { dotClass: "bg-accent", textClass: "text-muted", label: "Saving…" },
  error: { dotClass: "bg-danger", textClass: "text-danger", label: "Save failed", urgent: true },
  conflict: { dotClass: "bg-danger", textClass: "text-danger", label: "Save conflict", urgent: true },
};

export function SaveStatusBadge({
  state,
  message,
  hideWhenSaved = false,
  onRecover,
  recoverLabel = "Recover",
  dataAttrName,
  className,
}: {
  state: SaveBadgeState;
  message?: string;
  hideWhenSaved?: boolean;
  onRecover?: () => void;
  recoverLabel?: string;
  dataAttrName?: "data-note-focus-save";
  className?: string;
}) {
  if (hideWhenSaved && state === "saved") return null;

  const config = STATE_CONFIG[state];
  const label = message ?? config.label;
  const urgent = Boolean(config.urgent);
  const dataAttr = dataAttrName === "data-note-focus-save" ? { "data-note-focus-save": state } : {};

  return (
    <span
      role={urgent ? "alert" : "status"}
      aria-live="polite"
      className={cn("inline-flex items-center gap-1.5 text-xs", config.textClass, className)}
      {...dataAttr}
    >
      <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", config.dotClass)} aria-hidden="true" />
      <span>{label}</span>
      {onRecover && (state === "conflict" || state === "error") && (
        <button
          type="button"
          onClick={onRecover}
          className="ml-1 rounded px-1.5 py-0.5 text-2xs font-medium text-ink underline underline-offset-2 hover:bg-tint"
        >
          {recoverLabel}
        </button>
      )}
    </span>
  );
}
