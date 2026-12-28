import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookmarkCheck, BookmarkPlus, Download, FileText, Pencil, Search, Sparkles, Trash2, Upload, X } from "lucide-react";
import {
  generateNoteTranscript,
  getNoteTranscript,
  saveNoteTranscript,
  type NoteTranscript,
} from "../../../platform/api/note-transcript-api";
import { AnchoredPopover, Button, ConfirmDialog, IconButton, Input, MenuItem, cn } from "../../../shared/ui";
import {
  exportTranscript,
  formatTranscriptClock,
  formatTranscriptEditLines,
  parseTranscriptInput,
  type TranscriptExportFormat,
} from "../model/pdf/note-transcript";

export type NoteTranscriptPanelProps = {
  sourceNoteId: string;
  sourceTitle: string;
  compact?: boolean;
  currentTimeSeconds?: number;
  existingHighlightTimestamps?: readonly number[];
  onSeek: (seconds: number) => void;
  onCreateTimestampHighlight: (seconds: number, quote: string) => Promise<void>;
};

function timestampKey(seconds: number): number {
  return Math.round((Number.isFinite(seconds) && seconds >= 0 ? seconds : 0) * 1000);
}

export function NoteTranscriptPanel({
  sourceNoteId,
  sourceTitle,
  compact = false,
  currentTimeSeconds,
  existingHighlightTimestamps,
  onSeek,
  onCreateTimestampHighlight,
}: NoteTranscriptPanelProps) {
  const [transcript, setTranscript] = useState<NoteTranscript | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [creatingSegmentId, setCreatingSegmentId] = useState<string | null>(null);
  const [createdTimestampKeys, setCreatedTimestampKeys] = useState<Set<number>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const exportAnchorRef = useRef<HTMLButtonElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setEditing(false);
    setSearchQuery("");
    setCreatedTimestampKeys(new Set());
    void getNoteTranscript(sourceNoteId)
      .then((tr) => {
        if (!cancelled) setTranscript(tr);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load transcript.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceNoteId]);

  const handleGenerate = useCallback(async () => {
    if (generating) return;
    setGenerating(true);
    setError(null);
    try {
      const generated = await generateNoteTranscript(sourceNoteId);
      setTranscript(generated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate transcript.");
    } finally {
      setGenerating(false);
    }
  }, [generating, sourceNoteId]);

  const handleSaveEdit = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const segments = parseTranscriptInput(editDraft);
      const saved = await saveNoteTranscript(sourceNoteId, {
        source: transcript?.source ?? "manual",
        language: transcript?.language ?? "",
        segments,
      });
      setTranscript(saved);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save transcript.");
    } finally {
      setSaving(false);
    }
  }, [editDraft, saving, sourceNoteId, transcript?.language, transcript?.source]);

  const handleConfirmClear = useCallback(async () => {
    if (clearing) return;
    setClearing(true);
    setError(null);
    try {
      const saved = await saveNoteTranscript(sourceNoteId, {
        source: transcript?.source ?? "manual",
        language: transcript?.language ?? "",
        segments: [],
      });
      setTranscript(saved);
      setSearchQuery("");
      setEditing(false);
      setClearConfirmOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear transcript.");
      setClearConfirmOpen(false);
    } finally {
      setClearing(false);
    }
  }, [clearing, sourceNoteId, transcript?.language, transcript?.source]);

  const handleImportFile = useCallback(async (file: File) => {
    setError(null);
    try {
      const text = await file.text();
      const segments = parseTranscriptInput(text);
      if (segments.length === 0) {
        setError("No transcript lines found in file.");
        return;
      }
      const saved = await saveNoteTranscript(sourceNoteId, {
        source: "manual",
        segments,
      });
      setTranscript(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import transcript.");
    }
  }, [sourceNoteId]);

  const handleExport = (format: TranscriptExportFormat) => {
    setExportOpen(false);
    const segments = transcript?.segments ?? [];
    const content = exportTranscript(segments, format, sourceTitle);
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const baseName = (sourceTitle || "transcript").replace(/[^a-zA-Z0-9._-]+/g, "_");
    a.download = `${baseName}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const segments = useMemo(() => transcript?.segments ?? [], [transcript]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredSegments = useMemo(() => {
    if (!normalizedQuery) return segments;
    return segments.filter((seg) => seg.text.toLowerCase().includes(normalizedQuery));
  }, [normalizedQuery, segments]);

  const highlightedKeys = useMemo(() => {
    const keys = new Set<number>(createdTimestampKeys);
    for (const ts of existingHighlightTimestamps ?? []) {
      if (typeof ts === "number" && Number.isFinite(ts) && ts >= 0) {
        keys.add(timestampKey(ts));
      }
    }
    return keys;
  }, [createdTimestampKeys, existingHighlightTimestamps]);

  const activeSegmentId = useMemo(() => {
    if (currentTimeSeconds === undefined || !Number.isFinite(currentTimeSeconds) || segments.length === 0) {
      return null;
    }
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      const nextStart = segments[i + 1]?.startSeconds;
      const effectiveEnd = seg.endSeconds > seg.startSeconds
        ? seg.endSeconds
        : (nextStart !== undefined && nextStart > seg.startSeconds ? nextStart : Number.POSITIVE_INFINITY);
      if (currentTimeSeconds >= seg.startSeconds && currentTimeSeconds < effectiveEnd) {
        return seg.id;
      }
    }
    return null;
  }, [currentTimeSeconds, segments]);

  const handleCreateHighlight = useCallback(async (segId: string, startSeconds: number, text: string) => {
    const key = timestampKey(startSeconds);
    if (creatingSegmentId !== null || highlightedKeys.has(key)) return;
    setCreatingSegmentId(segId);
    setError(null);
    try {
      await onCreateTimestampHighlight(startSeconds, text);
      setCreatedTimestampKeys((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create highlight from segment.");
    } finally {
      setCreatingSegmentId(null);
    }
  }, [creatingSegmentId, highlightedKeys, onCreateTimestampHighlight]);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={generating}
            onClick={() => void handleGenerate()}
          >
            <Sparkles className="size-3" aria-hidden="true" />
            <span>{generating ? "Generating…" : "Generate"}</span>
          </Button>
          <input
            ref={importInputRef}
            type="file"
            accept=".srt,.vtt,.txt"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void handleImportFile(f);
            }}
          />
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => importInputRef.current?.click()}
          >
            <Upload className="size-3" aria-hidden="true" />
            <span>Import</span>
          </Button>
          {segments.length > 0 && !editing && (
            <>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  setEditDraft(formatTranscriptEditLines(segments));
                  setEditing(true);
                }}
              >
                <Pencil className="size-3" aria-hidden="true" />
                <span>Edit</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="text-muted hover:text-danger"
                onClick={() => setClearConfirmOpen(true)}
              >
                <Trash2 className="size-3" aria-hidden="true" />
                <span>Clear</span>
              </Button>
            </>
          )}
        </div>

        {segments.length > 0 && (
          <div className="relative">
            <Button
              ref={exportAnchorRef}
              type="button"
              size="xs"
              variant="ghost"
              aria-haspopup="menu"
              aria-expanded={exportOpen}
              onClick={() => setExportOpen((v) => !v)}
            >
              <Download className="size-3" aria-hidden="true" />
              <span>Export</span>
            </Button>
            <AnchoredPopover
              open={exportOpen}
              anchorRef={exportAnchorRef}
              onClose={() => setExportOpen(false)}
              width={132}
              height={132}
              horizontalAlignment="end"
              role="menu"
              aria-label="Export transcript"
              className="p-1"
            >
              <div className="grid gap-0.5 text-xs">
                {(["srt", "txt", "vtt", "ass"] as const).map((fmt) => (
                  <MenuItem
                    key={fmt}
                    label={`.${fmt.toUpperCase()}`}
                    onClick={() => handleExport(fmt)}
                  />
                ))}
              </div>
            </AnchoredPopover>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-danger/30 bg-canvas px-2.5 py-1.5 text-xs text-danger">
          {error}
        </div>
      )}

      {!loading && !editing && segments.length > 0 && (
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2 size-3.5 text-muted" aria-hidden="true" />
          <Input
            inputSize="sm"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search transcript…"
            aria-label="Search transcript"
            className="pl-7 pr-7 text-xs"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="Clear transcript search"
              onClick={() => setSearchQuery("")}
              className="absolute right-1.5 rounded p-0.5 text-muted hover:bg-tint hover:text-ink"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {loading ? (
        <p className="m-0 py-4 text-center text-xs text-muted">Loading transcript…</p>
      ) : editing ? (
        <div className="space-y-2">
          <textarea
            rows={compact ? 8 : 12}
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setEditing(false);
              }
            }}
            placeholder="[00:00.000 --> 00:05.000] Paste or edit transcript lines..."
            className="w-full resize-y rounded-md border border-line bg-canvas p-2.5 font-mono text-xs text-ink outline-none focus:border-accent"
          />
          <div className="flex items-center justify-end gap-1.5">
            <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="button" size="xs" variant="primary" disabled={saving} onClick={() => void handleSaveEdit()}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        </div>
      ) : segments.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line px-3 py-5 text-center text-xs text-muted">
          <FileText className="mx-auto mb-1.5 size-5 opacity-50" aria-hidden="true" />
          <p className="m-0">No transcript yet. Generate from YouTube/Whisper or import an .srt/.vtt/.txt file.</p>
        </div>
      ) : filteredSegments.length === 0 ? (
        <p className="m-0 py-4 text-center text-xs text-muted">No matching transcript lines.</p>
      ) : (
        <div className={cn("space-y-1.5", compact && "max-h-[320px] overflow-y-auto no-scrollbar")}>
          {filteredSegments.map((seg) => {
            const isActive = seg.id === activeSegmentId;
            const key = timestampKey(seg.startSeconds);
            const isHighlighted = highlightedKeys.has(key);
            const isCreating = creatingSegmentId === seg.id;
            return (
              <div
                key={seg.id}
                data-active-segment={isActive ? "true" : undefined}
                className={cn(
                  "group flex items-start gap-2 rounded-md border px-2 py-1.5 transition-colors",
                  isActive
                    ? "border-accent/50 bg-tint/60"
                    : "border-transparent hover:border-line hover:bg-surface",
                )}
              >
                <button
                  type="button"
                  onClick={() => onSeek(seg.startSeconds)}
                  className="mt-0.5 shrink-0 rounded bg-tint px-1.5 py-0.5 font-mono text-2xs font-medium tabular-nums text-accent hover:underline"
                  title="Jump to timestamp"
                >
                  {formatTranscriptClock(seg.startSeconds)}
                </button>
                <p className="m-0 min-w-0 flex-1 text-xs leading-relaxed text-ink">
                  {seg.text}
                </p>
                <IconButton
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={isHighlighted || creatingSegmentId !== null}
                  aria-label={isHighlighted ? "Highlight already created" : "Create highlight from segment"}
                  title={isHighlighted ? "Highlight already created at this timestamp" : "Create Highlight Card"}
                  className={cn(
                    "shrink-0 transition-opacity",
                    isHighlighted || isCreating
                      ? "opacity-100"
                      : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                  )}
                  onClick={() => void handleCreateHighlight(seg.id, seg.startSeconds, seg.text)}
                >
                  {isHighlighted ? (
                    <BookmarkCheck className="size-3.5 text-success" aria-hidden="true" />
                  ) : (
                    <BookmarkPlus className="size-3.5 text-accent" aria-hidden="true" />
                  )}
                </IconButton>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={clearConfirmOpen}
        onOpenChange={setClearConfirmOpen}
        title="Clear transcript?"
        description="This removes all transcript segments from this source card."
        confirmLabel={clearing ? "Clearing…" : "Clear transcript"}
        onConfirm={() => void handleConfirmClear()}
      />
    </div>
  );
}
