import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from "react";
import {
  ChevronDown,
  ImagePlus,
  Play,
  Plus,
  Quote,
  Send,
  Square,
  X,
} from "lucide-react";
import type {
  AIAttachmentInput,
  AILearningMode,
} from "../../../platform/api/ai-api";
import {
  AnchoredPopover,
  Button,
  CardEntityIcon,
  IconButton,
  WorkspaceEntityIcon,
  cn,
} from "../../../shared/ui";
import {
  estimateBase64Bytes,
  MAX_AI_ATTACHMENT_BYTES,
  MAX_AI_ATTACHMENTS,
  validateRasterImageFile,
} from "../model/ai-attachments";
import type { AIContextChip } from "../model/ai-context";
import {
  AI_LEARNING_MODES,
  getLearningModeOption,
  matchingSlashLearningModes,
} from "../model/ai-learning-modes";
import { AIContextPickerPopover } from "./AIContextPickerPopover";

export type StagedAIAttachment = AIAttachmentInput & {
  id: string;
  previewUrl: string;
};

type Props = {
  draft: string;
  learningMode: AILearningMode;
  strictNotesOnly: boolean;
  includeLibraryWhenEmpty: boolean;
  lockedContext?: boolean;
  contextChips: readonly AIContextChip[];
  running: boolean;
  queuedFollowup: string | null;
  canContinueStopped: boolean;
  supportsImages: boolean;
  attachments: StagedAIAttachment[];
  onDraftChange: (value: string) => void;
  onLearningModeChange: (mode: AILearningMode) => void;
  onStrictNotesOnlyChange: (strict: boolean) => void;
  onToggleLibraryFallback: () => void;
  onRemoveContextChip: (chip: AIContextChip) => void;
  onToggleCardContext: (card: { id: string; title: string }) => void;
  onSelectWhiteboardContext: (board: { id: string; title: string }) => void;
  onAddAttachment: (attachment: StagedAIAttachment) => void;
  onRemoveAttachment: (id: string) => void;
  onAttachmentError: (message: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  onClearQueued: () => void;
  onContinueStopped: () => void;
};

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("Failed to read image file."));
    reader.readAsDataURL(file);
  });
}

async function convertFileToPNGAttachment(file: File): Promise<StagedAIAttachment> {
  const dataUrl = await readFileAsDataUrl(file);
  let pngDataUrl = dataUrl;
  if (file.type.toLowerCase() !== "image/png") {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image."));
      el.src = dataUrl;
    });
    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable.");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    pngDataUrl = canvas.toDataURL("image/png");
  }
  const prefix = "data:image/png;base64,";
  if (!pngDataUrl.startsWith(prefix)) {
    throw new Error("Could not encode attachment as PNG.");
  }
  const dataBase64 = pngDataUrl.slice(prefix.length);
  if (estimateBase64Bytes(dataBase64) > MAX_AI_ATTACHMENT_BYTES) {
    throw new Error("Encoded PNG exceeds 2 MiB limit. Crop or resize the image first.");
  }
  return {
    id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    label: file.name || "pasted-image.png",
    mimeType: "image/png",
    dataBase64,
    previewUrl: pngDataUrl,
  };
}

export function AIComposer({
  draft,
  learningMode,
  strictNotesOnly,
  includeLibraryWhenEmpty,
  lockedContext = false,
  contextChips,
  running,
  queuedFollowup,
  canContinueStopped,
  supportsImages,
  attachments,
  onDraftChange,
  onLearningModeChange,
  onStrictNotesOnlyChange,
  onToggleLibraryFallback,
  onRemoveContextChip,
  onToggleCardContext,
  onSelectWhiteboardContext,
  onAddAttachment,
  onRemoveAttachment,
  onAttachmentError,
  onSubmit,
  onStop,
  onClearQueued,
  onContinueStopped,
}: Props) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const addContextBtnRef = useRef<HTMLButtonElement | null>(null);
  const modeBtnRef = useRef<HTMLButtonElement | null>(null);

  const [contextPickerOpen, setContextPickerOpen] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);

  const slashOptions = useMemo(() => matchingSlashLearningModes(draft), [draft]);
  const slashOpen = slashOptions.length > 0 && !running;
  const activeModeOption = getLearningModeOption(learningMode);

  // Auto-grow textarea cleanly from 1 line up to 140px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(140, Math.max(24, el.scrollHeight))}px`;
  }, [draft]);

  const handleFiles = async (files: FileList | File[]) => {
    let count = attachments.length;
    for (const file of Array.from(files)) {
      const err = validateRasterImageFile(file.type, file.size, count);
      if (err) {
        onAttachmentError(err);
        break;
      }
      try {
        const staged = await convertFileToPNGAttachment(file);
        onAddAttachment(staged);
        count += 1;
      } catch (convErr) {
        onAttachmentError(convErr instanceof Error ? convErr.message : "Failed to attach image.");
        break;
      }
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!supportsImages || running) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    const images: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) images.push(f);
      }
    }
    if (images.length > 0) {
      e.preventDefault();
      void handleFiles(images);
    }
  };

  const handlePickSlashMode = (mode: AILearningMode) => {
    onLearningModeChange(mode);
    onDraftChange("");
    setSlashIndex(0);
    textareaRef.current?.focus();
  };

  const hasScopedChips = contextChips.some((c) => c.kind === "card" || c.kind === "whiteboard");

  return (
    <form
      className="relative flex shrink-0 flex-col gap-2 border-t border-line bg-surface px-3 pb-3 pt-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {/* Queued follow-up indicator */}
      {queuedFollowup && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-accent/40 bg-tint px-2.5 py-1 text-xs">
          <span className="truncate text-ink">
            <span className="font-medium text-accent">Queued:</span> {queuedFollowup}
          </span>
          <IconButton
            type="button"
            size="xs"
            aria-label="Cancel queued follow-up"
            onClick={onClearQueued}
          >
            <X size={12} />
          </IconButton>
        </div>
      )}

      {/* Continue stopped answer */}
      {!running && canContinueStopped && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-line bg-tint px-2.5 py-1 text-xs text-muted">
          <span>Previous answer stopped early.</span>
          <Button type="button" size="xs" variant="ghost" onClick={onContinueStopped}>
            <Play size={11} />
            <span>Continue</span>
          </Button>
        </div>
      )}

      {/* Heptabase-style Visible Context Chips + single Notes-Only toggle */}
      <div className="flex flex-wrap items-center gap-1">
        {contextChips.map((chip) => {
          const chipKey = chip.kind === "quote" ? `q:${chip.id}` : `${chip.kind}:${chip.id}`;
          const isLocked = chip.kind !== "quote" && Boolean(chip.locked);
          return (
            <span
              key={chipKey}
              className={cn(
                "inline-flex h-6 max-w-[180px] items-center gap-1 rounded-md border border-line bg-tint/70 pl-1.5 text-xs text-ink",
                isLocked ? "pr-2" : "pr-1",
              )}
              title={chip.kind === "quote" ? chip.text : chip.title}
            >
              {chip.kind === "whiteboard" ? (
                <WorkspaceEntityIcon size={12} className="shrink-0 text-accent" />
              ) : chip.kind === "card" ? (
                <CardEntityIcon size={12} className="shrink-0 text-accent" />
              ) : (
                <Quote size={11} className="shrink-0 text-accent" />
              )}
              <span className="truncate">
                {chip.kind === "quote" ? `"${chip.text.slice(0, 24)}…"` : chip.title}
              </span>
              {!isLocked && (
                <button
                  type="button"
                  aria-label="Remove context"
                  onClick={() => onRemoveContextChip(chip)}
                  className="grid size-4 shrink-0 place-items-center rounded text-muted hover:bg-surface hover:text-ink"
                >
                  <X size={10} />
                </button>
              )}
            </span>
          );
        })}

        {!lockedContext && !hasScopedChips && (
          <button
            type="button"
            onClick={onToggleLibraryFallback}
            title="Click to toggle between searching all notes vs pure general AI"
            className="inline-flex h-6 items-center rounded-md border border-line bg-surface px-2 text-xs text-muted transition-colors hover:bg-tint hover:text-ink"
          >
            {includeLibraryWhenEmpty ? "All notes" : "No notes"}
          </button>
        )}

        {!lockedContext && (
          <button
            ref={addContextBtnRef}
            type="button"
            onClick={() => setContextPickerOpen((v) => !v)}
            title="Add cards or whiteboards to context (@)"
            className="inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-line bg-surface px-1.5 text-xs text-muted transition-colors hover:border-accent/50 hover:bg-tint hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Plus size={11} />
            <span>Context</span>
          </button>
        )}

        {(hasScopedChips || includeLibraryWhenEmpty) && (
          <button
            type="button"
            role="switch"
            aria-checked={strictNotesOnly}
            onClick={() => onStrictNotesOnlyChange(!strictNotesOnly)}
            title={
              strictNotesOnly
                ? "Notes only (strict): abstains if evidence is missing"
                : "Smart Hybrid: cites your notes + explains concepts when needed"
            }
            className={cn(
              "ml-auto inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-accent",
              strictNotesOnly
                ? "border-accent/50 bg-tint text-accent"
                : "border-line bg-surface text-muted hover:bg-tint hover:text-ink",
            )}
          >
            <span>Notes only</span>
          </button>
        )}
      </div>

      {/* Staged image previews */}
      {attachments.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {attachments.map((att) => (
            <div
              key={att.id}
              className="flex items-center gap-1.5 rounded-md border border-line bg-tint p-1 pr-1.5 text-xs text-ink"
            >
              <img
                src={att.previewUrl}
                alt={att.label || "Attached image"}
                className="h-7 w-7 rounded object-cover"
              />
              <span className="max-w-[120px] truncate">{att.label || "image.png"}</span>
              <IconButton
                type="button"
                size="xs"
                aria-label="Remove attachment"
                onClick={() => onRemoveAttachment(att.id)}
              >
                <X size={11} />
              </IconButton>
            </div>
          ))}
        </div>
      )}

      {/* / Slash Learning Mode popup */}
      {slashOpen && (
        <div
          role="listbox"
          aria-label="Learning mode slash commands"
          className="absolute inset-x-3 bottom-full z-[var(--z-popover)] mb-1 flex flex-col gap-0.5 rounded-lg border border-line bg-surface p-1.5"
        >
          {slashOptions.map((opt, idx) => (
            <button
              key={opt.id}
              type="button"
              role="option"
              aria-selected={idx === slashIndex}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handlePickSlashMode(opt.id)}
              className={cn(
                "flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                idx === slashIndex ? "bg-tint text-accent" : "text-ink hover:bg-tint",
              )}
            >
              <span className="min-w-0 truncate">
                <span className="font-medium">{opt.label}</span>
                <span className="ml-2 text-muted">{opt.description}</span>
              </span>
              <span className="shrink-0 font-mono text-muted">{opt.slash}</span>
            </button>
          ))}
        </div>
      )}

      {!lockedContext && (
        <AIContextPickerPopover
          open={contextPickerOpen}
          anchorRef={addContextBtnRef}
          selectedChips={contextChips}
          onToggleCard={onToggleCardContext}
          onSelectWhiteboard={onSelectWhiteboardContext}
          onClose={() => setContextPickerOpen(false)}
        />
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleFiles(e.target.files);
          }
          e.target.value = "";
        }}
      />

      {/* Main Composer Card (auto-grow textarea + clean bottom action row) */}
      <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-2 focus-within:border-accent/60">
        <textarea
          ref={textareaRef}
          rows={1}
          value={draft}
          onChange={(e) => {
            const val = e.target.value;
            if (!lockedContext && val.endsWith("@") && (val.length === 1 || /\s@$/.test(val))) {
              onDraftChange(val.slice(0, -1));
              setContextPickerOpen(true);
              return;
            }
            onDraftChange(val);
            setSlashIndex(0);
          }}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            if (slashOpen) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSlashIndex((i) => (i + 1) % slashOptions.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setSlashIndex((i) => (i - 1 + slashOptions.length) % slashOptions.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                const picked = slashOptions[slashIndex] ?? slashOptions[0];
                if (picked) handlePickSlashMode(picked.id);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                onDraftChange("");
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSubmit();
            }
          }}
          placeholder={
            running
              ? "Queue a follow-up question…"
              : lockedContext
                ? "Ask about this document… / for modes"
                : "Ask anything… / for modes, @ for notes"
          }
          className="max-h-[140px] min-h-[24px] w-full resize-none bg-transparent text-nav leading-[1.5] text-ink placeholder:text-muted focus:outline-none no-scrollbar"
        />

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <IconButton
              type="button"
              size="xs"
              disabled={!supportsImages || running || attachments.length >= MAX_AI_ATTACHMENTS}
              aria-label="Attach image"
              title={
                supportsImages
                  ? `Attach image or paste screenshot (max ${MAX_AI_ATTACHMENTS})`
                  : "Selected engine/model does not report image input support"
              }
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus size={14} />
            </IconButton>

            {/* Learning Mode Pill Picker */}
            <button
              ref={modeBtnRef}
              type="button"
              disabled={running}
              aria-expanded={modeMenuOpen}
              aria-haspopup="menu"
              title={`Learning mode: ${activeModeOption.label} (${activeModeOption.slash})`}
              onClick={() => setModeMenuOpen((v) => !v)}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50",
                learningMode === "direct"
                  ? "border-transparent bg-tint/60 text-muted hover:bg-tint hover:text-ink"
                  : "border-accent/40 bg-tint text-accent",
              )}
            >
              <span>{activeModeOption.shortLabel}</span>
              <ChevronDown size={11} />
            </button>

            <AnchoredPopover
              open={modeMenuOpen}
              anchorRef={modeBtnRef}
              onClose={() => setModeMenuOpen(false)}
              width={248}
              height={240}
              preferredAxis="vertical"
              horizontalAlignment="start"
              role="menu"
              aria-label="Choose learning mode"
              className="p-1.5"
            >
              <div className="flex flex-col gap-0.5">
                {AI_LEARNING_MODES.map((opt) => {
                  const active = opt.id === learningMode;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => {
                        onLearningModeChange(opt.id);
                        setModeMenuOpen(false);
                      }}
                      className={cn(
                        "flex items-start justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                        active ? "bg-tint text-accent" : "text-ink hover:bg-tint",
                      )}
                    >
                      <span className="min-w-0">
                        <span className="block font-medium">{opt.label}</span>
                        <span className="block text-muted">{opt.description}</span>
                      </span>
                      <span className="shrink-0 font-mono text-muted">{opt.slash}</span>
                    </button>
                  );
                })}
              </div>
            </AnchoredPopover>
          </div>

          {running && !draft.trim() ? (
            <IconButton
              type="button"
              size="xs"
              aria-label="Stop generation"
              title="Stop generation"
              onClick={onStop}
              className="bg-tint text-ink"
            >
              <Square size={12} />
            </IconButton>
          ) : (
            <IconButton
              type="submit"
              size="xs"
              disabled={!draft.trim()}
              aria-label={running ? "Queue follow-up" : "Send question"}
              title={running ? "Queue follow-up (Enter)" : "Send (Enter)"}
              className="bg-button text-button-text disabled:opacity-40"
            >
              <Send size={13} />
            </IconButton>
          )}
        </div>
      </div>
    </form>
  );
}
