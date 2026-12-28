import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { noteFirstLine } from "../../../entities/note";
import type { Note } from "../../../platform/api/note-api";
import { Button, cn } from "../../../shared/ui";

export type NoteConflictBannerProps = {
  variant?: "full" | "compact";
  serverNote?: Note | null;
  busy?: boolean;
  onKeepServer: () => void | Promise<void>;
  onKeepLocal: () => void | Promise<void>;
  className?: string;
};

/**
 * Reusable flat-elevation 409 / cross-tab conflict banner exposing explicit
 * "Reload server version" vs "Keep my edits" resolution across all Card surfaces.
 */
export function NoteConflictBanner({
  variant = "full",
  serverNote = null,
  busy = false,
  onKeepServer,
  onKeepLocal,
  className,
}: NoteConflictBannerProps) {
  const [resolving, setResolving] = useState<"server" | "local" | null>(null);
  const disabled = busy || resolving !== null;

  const handleKeepServer = () => {
    if (disabled) return;
    setResolving("server");
    void Promise.resolve(onKeepServer()).finally(() => setResolving(null));
  };

  const handleKeepLocal = () => {
    if (disabled) return;
    setResolving("local");
    void Promise.resolve(onKeepLocal()).finally(() => setResolving(null));
  };

  const serverSummary = serverNote
    ? `Server rev ${serverNote.revision}: ${noteFirstLine(serverNote.document).trim() || "(empty)"}`
    : null;

  if (variant === "compact") {
    return (
      <div
        role="alert"
        data-note-conflict-banner="compact"
        className={cn(
          "space-y-1.5 rounded-md border border-danger/35 bg-danger/5 px-2.5 py-2 text-xs text-ink",
          className,
        )}
      >
        <div className="flex items-start gap-1.5">
          <AlertTriangle size={13} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="font-semibold text-danger">
              Edited elsewhere — server version is newer
            </div>
            {serverSummary && (
              <div className="truncate text-2xs text-muted">{serverSummary}</div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={disabled}
            onClick={handleKeepServer}
          >
            {resolving === "server" ? "Reloading…" : "Reload server version"}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="primary"
            disabled={disabled}
            onClick={handleKeepLocal}
          >
            {resolving === "local" ? "Saving…" : "Keep my edits"}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      role="alert"
      data-note-conflict-banner="full"
      className={cn(
        "border-b border-danger/35 bg-danger/5 px-4 py-2.5 text-xs text-ink",
        className,
      )}
    >
      <div className="mx-auto flex max-w-[740px] flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="font-semibold text-danger">
              Edited elsewhere — server version is newer
            </div>
            {serverSummary && (
              <div className="truncate text-muted">{serverSummary}</div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={disabled}
            onClick={handleKeepServer}
          >
            {resolving === "server" ? "Reloading…" : "Reload server version"}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="primary"
            disabled={disabled}
            onClick={handleKeepLocal}
          >
            {resolving === "local" ? "Saving…" : "Keep my edits"}
          </Button>
        </div>
      </div>
    </div>
  );
}
