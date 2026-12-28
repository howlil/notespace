import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Image as ImageIcon,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type {
  AIDiagnosticsSnapshot,
  AIProviderRateLimit,
  AIProviderStatus,
  AIThinkingEffort,
  CLIProviderID,
} from "../../../platform/api/ai-api";
import {
  AnchoredPopover,
  Button,
  IconButton,
  cn,
} from "../../../shared/ui";

type Props = {
  providers: AIProviderStatus[];
  selectedProvider: CLIProviderID | "";
  activeProvider: AIProviderStatus | null;
  selectedModel: string;
  selectedEffort: AIThinkingEffort;
  rateLimits: AIProviderRateLimit[];
  diagnostics?: AIDiagnosticsSnapshot | null;
  refreshing: boolean;
  probingProviderId: CLIProviderID | null;
  disabled: boolean;
  onSelectProvider: (id: CLIProviderID) => void;
  onSelectModel: (model: string) => void;
  onSelectEffort: (effort: AIThinkingEffort) => void;
  onRefreshProviders: () => void;
  onRetryProbe: (id: CLIProviderID) => void;
  onOpenPopover?: () => void;
};

type ModelListEntry = {
  id: string;
  displayName: string;
  isDefault?: boolean;
  imageInput?: boolean;
  isCustomAction?: boolean;
};

function formatEffortLabel(effort: string): string {
  if (!effort) return "Auto";
  if (effort === "medium") return "Med";
  if (effort === "xhigh") return "XHigh";
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

function shortEngineName(displayName: string): string {
  return displayName
    .replace(/\s+CLI$/i, "")
    .replace(/^GitHub\s+/i, "")
    .replace(/\s+Coding\s+Agent$/i, "")
    .replace(/\s+Code$/i, "")
    .replace(/\s+Agent$/i, "")
    .trim();
}

function formatCompactQuotaLabel(rl: AIProviderRateLimit): { group: string; window: string } {
  const cleanGroup = (rl.group ?? "")
    .replace(/\s+models?$/i, "")
    .replace(/\s+and\s+/i, " / ")
    .trim();
  const raw = (rl.label || rl.window || "").trim();
  const lower = raw.toLowerCase();
  let windowLabel = raw
    .replace(/\s*limit\s*remaining$/i, "")
    .replace(/\s*remaining$/i, "")
    .replace(/\s*limit$/i, "")
    .trim();
  if (lower.includes("five hour") || lower.includes("5 hour") || lower === "5h") {
    windowLabel = "5h";
  } else if (lower.includes("weekly") || lower.includes("7 day") || lower.includes("7d")) {
    windowLabel = "Weekly";
  } else if (lower.includes("daily") || lower.includes("24 hour") || lower.includes("24h")) {
    windowLabel = "Daily";
  }
  return { group: cleanGroup, window: windowLabel || "Quota" };
}

function quotaMatchesModel(rl: AIProviderRateLimit, modelName: string): boolean {
  const group = (rl.group ?? "").toLowerCase();
  const model = modelName.toLowerCase();
  if (!group || !model) return false;
  if (model.includes("gemini") && group.includes("gemini")) return true;
  if ((model.includes("claude") || model.includes("sonnet") || model.includes("opus")) && group.includes("claude")) {
    return true;
  }
  if ((model.includes("gpt") || model.includes("codex") || model.includes("o3") || model.includes("o4")) && group.includes("gpt")) {
    return true;
  }
  return false;
}

export function AIEnginePopover({
  providers,
  selectedProvider,
  activeProvider,
  selectedModel,
  selectedEffort,
  rateLimits,
  diagnostics,
  refreshing,
  probingProviderId,
  disabled,
  onSelectProvider,
  onSelectModel,
  onSelectEffort,
  onRefreshProviders,
  onRetryProbe,
  onOpenPopover,
}: Props) {
  const [open, setOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [showAllQuotas, setShowAllQuotas] = useState(false);
  const [showMissing, setShowMissing] = useState(false);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      onOpenPopover?.();
    }
  }, [onOpenPopover, open]);

  const installed = useMemo(() => providers.filter((p) => p.available), [providers]);
  const missing = useMemo(() => providers.filter((p) => !p.available), [providers]);
  const models = useMemo(() => activeProvider?.models ?? [], [activeProvider]);

  const defaultModelId = activeProvider?.defaultModel?.trim() ?? "";

  const visibleEntries = useMemo<ModelListEntry[]>(() => {
    const q = modelQuery.trim();
    const qLower = q.toLowerCase();

    const base: ModelListEntry[] = [];
    const defaultListed = Boolean(
      defaultModelId && models.some((m) => m.id === defaultModelId),
    );
    if (!defaultListed && !q) {
      base.push({
        id: "",
        displayName: defaultModelId || "CLI default",
        isDefault: true,
        imageInput: activeProvider?.imageInput,
      });
    }

    for (const m of models) {
      if (
        qLower
        && !m.displayName.toLowerCase().includes(qLower)
        && !m.id.toLowerCase().includes(qLower)
      ) {
        continue;
      }
      base.push({
        id: m.id,
        displayName: m.displayName,
        isDefault: Boolean(defaultModelId && m.id === defaultModelId),
        imageInput: m.imageInput,
      });
    }

    // Unified custom model ID action when user types an unlisted ID
    if (
      q
      && !models.some((m) => m.id.toLowerCase() === qLower)
    ) {
      base.push({
        id: q,
        displayName: q,
        isCustomAction: true,
      });
    }

    return base;
  }, [activeProvider?.imageInput, defaultModelId, modelQuery, models]);

  const effortOptions = useMemo(() => {
    const effectiveId = selectedModel || defaultModelId;
    const matched = models.find((m) => m.id === effectiveId);
    const list = matched?.thinkingEfforts?.length
      ? matched.thinkingEfforts
      : (activeProvider?.thinkingEfforts ?? []);
    if (list.length === 0) return [];
    return [
      { value: "" as AIThinkingEffort, label: "Auto" },
      ...list.map((eff) => ({
        value: eff as AIThinkingEffort,
        label: formatEffortLabel(eff),
      })),
    ];
  }, [activeProvider, defaultModelId, models, selectedModel]);

  const orderedRateLimits = useMemo(() => {
    if (rateLimits.length <= 1) return rateLimits;
    const activeLabel = selectedModel || defaultModelId;
    return [...rateLimits].sort((a, b) => {
      const aMatch = quotaMatchesModel(a, activeLabel) ? 0 : 1;
      const bMatch = quotaMatchesModel(b, activeLabel) ? 0 : 1;
      return aMatch - bMatch;
    });
  }, [defaultModelId, rateLimits, selectedModel]);

  const shownRateLimits = showAllQuotas ? orderedRateLimits : orderedRateLimits.slice(0, 2);
  const hiddenQuotaCount = Math.max(0, orderedRateLimits.length - shownRateLimits.length);

  // Auto-focus search input and reset transient filter on open
  useEffect(() => {
    if (!open) {
      setModelQuery("");
      setHighlightedIdx(0);
      setShowAllQuotas(false);
      setShowMissing(false);
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  // Clamp highlight index when list shrinks
  useEffect(() => {
    setHighlightedIdx((prev) => {
      if (visibleEntries.length === 0) return 0;
      return Math.min(prev, visibleEntries.length - 1);
    });
  }, [visibleEntries.length]);

  // Ctrl/Cmd+M quick engine switcher shortcut
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey)
        && !event.altKey
        && !event.shiftKey
        && event.key.toLowerCase() === "m"
      ) {
        const panel = triggerRef.current?.closest("[data-notespace-right-drawer='ai']");
        if (!panel) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen((prev) => !prev);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const handleSelectModelEntry = (entry: ModelListEntry, keepOpen = false) => {
    const nextValue = entry.isDefault && entry.id === defaultModelId ? "" : entry.id;
    onSelectModel(nextValue);
    if (!keepOpen) {
      setOpen(false);
    }
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlightedIdx((prev) => (prev + 1) % Math.max(1, visibleEntries.length));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlightedIdx((prev) =>
        (prev - 1 + Math.max(1, visibleEntries.length)) % Math.max(1, visibleEntries.length),
      );
    } else if (event.key === "Enter" && visibleEntries.length > 0) {
      event.preventDefault();
      const target = visibleEntries[Math.min(highlightedIdx, visibleEntries.length - 1)];
      if (target) handleSelectModelEntry(target);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    }
  };

  const activeModelDisplay = useMemo(() => {
    const targetId = selectedModel || defaultModelId;
    const found = models.find((m) => m.id === targetId);
    if (found) return found.displayName;
    return targetId || (activeProvider ? "Default" : "No CLI");
  }, [activeProvider, defaultModelId, models, selectedModel]);

  const triggerSubtitle = [
    activeProvider ? shortEngineName(activeProvider.displayName) : "",
    selectedEffort ? formatEffortLabel(selectedEffort) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const needsAuth =
    activeProvider?.readinessState === "auth_required"
    || activeProvider?.readinessState === "unsupported";

  const isModelRowSelected = (entry: ModelListEntry): boolean => {
    if (entry.isCustomAction) return false;
    if (!selectedModel) {
      return Boolean(entry.isDefault || entry.id === "");
    }
    return selectedModel === entry.id;
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Switch AI engine, model & effort (Ctrl+M)"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "group flex min-w-0 max-w-[228px] items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-accent",
          open ? "bg-tint text-ink" : "hover:bg-tint",
        )}
      >
        <div className="flex min-w-0 flex-col">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium text-ink">
              {activeModelDisplay}
            </span>
            {needsAuth && (
              <span
                className="size-1.5 shrink-0 rounded-full bg-danger"
                title="Action required"
              />
            )}
          </span>
          {triggerSubtitle && (
            <span className="truncate text-xs text-muted">{triggerSubtitle}</span>
          )}
        </div>
        <ChevronDown
          size={13}
          className={cn(
            "shrink-0 text-muted transition-transform duration-150 group-hover:text-ink",
            open && "rotate-180",
          )}
        />
      </button>

      <AnchoredPopover
        open={open}
        anchorRef={triggerRef}
        onClose={() => setOpen(false)}
        width={320}
        height={380}
        preferredAxis="vertical"
        horizontalAlignment="start"
        aria-label="AI engine and model settings"
        className="w-[320px] max-w-[calc(100vw-24px)] max-h-[min(440px,calc(100vh-110px))] p-0"
      >
        <div className="flex flex-col">
          {/* 1. Compact single-row scrollable Engine tab strip + refresh */}
          <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
            {installed.length === 0 ? (
              <span className="flex-1 px-1 text-xs font-medium text-muted">
                No local CLI detected
              </span>
            ) : (
              <div
                role="tablist"
                aria-label="AI Engine"
                className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto no-scrollbar"
              >
                {installed.map((p) => {
                  const active = p.id === selectedProvider;
                  const pNeedsAuth =
                    p.readinessState === "auth_required"
                    || p.readinessState === "unsupported";
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      title={p.displayName}
                      onClick={() => {
                        onSelectProvider(p.id);
                        setModelQuery("");
                        setHighlightedIdx(0);
                      }}
                      className={cn(
                        "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-accent",
                        active
                          ? "bg-tint text-accent"
                          : "text-muted hover:bg-tint/60 hover:text-ink",
                      )}
                    >
                      <span>{shortEngineName(p.displayName)}</span>
                      {pNeedsAuth && (
                        <span
                          className="size-1.5 rounded-full bg-danger"
                          aria-label="Sign-in required"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            <IconButton
              type="button"
              size="xs"
              disabled={refreshing}
              aria-label="Refresh detected CLIs"
              title="Re-scan installed local CLIs"
              onClick={onRefreshProviders}
              className="shrink-0"
            >
              <RefreshCw size={12} className={cn(refreshing && "animate-spin")} />
            </IconButton>
          </div>

          {/* Non-blocking notice while an answer is streaming */}
          {disabled && (
            <div className="border-b border-line bg-tint/60 px-3 py-1 text-2xs text-muted">
              Changes apply to your next message
            </div>
          )}

          {/* Empty CLI install state */}
          {installed.length === 0 && (
            <p className="p-3 text-xs text-muted">
              Install a supported local CLI (Codex, Claude, Agy, Gemini, Copilot, Pi, Qoder, OpenCode, or Cursor) on PATH, then click refresh.
            </p>
          )}

          {/* Auth / readiness warning */}
          {activeProvider && needsAuth && (
            <div className="flex items-start justify-between gap-2 border-b border-line bg-tint/60 px-3 py-2 text-xs">
              <div className="flex items-start gap-1.5 text-muted">
                <AlertCircle size={13} className="mt-0.5 shrink-0 text-danger" />
                <div className="flex flex-col gap-0.5">
                  <span className="font-medium text-ink">
                    {activeProvider.reason || "Sign-in required"}
                  </span>
                  {activeProvider.recovery && <span>{activeProvider.recovery}</span>}
                </div>
              </div>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={probingProviderId === activeProvider.id}
                onClick={() => onRetryProbe(activeProvider.id)}
              >
                {probingProviderId === activeProvider.id ? "Checking…" : "Retry"}
              </Button>
            </div>
          )}

          {/* 2. Borderless auto-focus search + unified custom model ID */}
          {activeProvider?.available && (
            <>
              <div className="flex items-center gap-1.5 border-b border-line px-3 py-1.5">
                <Search size={12} className="shrink-0 text-muted" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={modelQuery}
                  onChange={(e) => {
                    setModelQuery(e.target.value);
                    setHighlightedIdx(0);
                  }}
                  onKeyDown={handleSearchKeyDown}
                  placeholder="Search models or type custom ID…"
                  aria-label="Search models or enter custom model ID"
                  className="min-w-0 flex-1 bg-transparent text-xs text-ink outline-none placeholder:text-muted"
                />
                {modelQuery && (
                  <button
                    type="button"
                    aria-label="Clear filter"
                    onClick={() => {
                      setModelQuery("");
                      searchInputRef.current?.focus();
                    }}
                    className="grid size-4 shrink-0 place-items-center rounded text-muted hover:bg-tint hover:text-ink"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>

              {/* 3. Borderless model rows (no box-inside-box) */}
              <div
                role="listbox"
                aria-label="Models"
                className="flex max-h-44 flex-col gap-0.5 overflow-y-auto p-1.5 no-scrollbar"
              >
                {visibleEntries.length === 0 ? (
                  <span className="px-2 py-2 text-xs text-muted">No matching models</span>
                ) : (
                  visibleEntries.map((entry, idx) => {
                    const selected = isModelRowSelected(entry);
                    const highlighted = idx === highlightedIdx;
                    return (
                      <button
                        key={entry.isCustomAction ? `custom:${entry.id}` : `model:${entry.id}`}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onMouseEnter={() => setHighlightedIdx(idx)}
                        onClick={(e) => handleSelectModelEntry(entry, e.shiftKey)}
                        className={cn(
                          "flex h-7 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-xs transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-accent",
                          selected
                            ? "bg-tint font-medium text-accent"
                            : highlighted
                              ? "bg-tint/60 text-ink"
                              : "text-ink hover:bg-tint/60",
                        )}
                      >
                        <span className="min-w-0 truncate">
                          {entry.isCustomAction ? (
                            <span>
                              Use custom ID:{" "}
                              <span className="font-mono font-medium text-accent">
                                {entry.displayName}
                              </span>
                            </span>
                          ) : (
                            entry.displayName
                          )}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5 text-muted">
                          {entry.isDefault && (
                            <span className="rounded bg-sidebar px-1 py-0.5 text-2xs font-medium text-muted">
                              Default
                            </span>
                          )}
                          {entry.imageInput && (
                            <ImageIcon
                              size={11}
                              className="text-muted"
                              aria-label="Supports image input"
                            />
                          )}
                          {selected && <Check size={12} className="text-accent" />}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </>
          )}

          {/* 4. Equal-width inline Effort bar */}
          {effortOptions.length > 0 && (
            <div className="flex flex-col gap-1.5 border-t border-line px-3 py-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted">Thinking effort</span>
              </div>
              <div
                role="group"
                aria-label="Thinking effort"
                className="grid w-full auto-cols-fr grid-flow-col gap-0.5 rounded-md border border-line bg-sidebar/70 p-0.5"
              >
                {effortOptions.map((opt) => {
                  const active = opt.value === selectedEffort;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onSelectEffort(opt.value)}
                      className={cn(
                        "inline-flex h-6 items-center justify-center rounded px-1.5 text-xs font-medium transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-accent",
                        active
                          ? "bg-surface text-ink ring-1 ring-inset ring-line/80"
                          : "text-muted hover:text-ink",
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 5. Glanceable Quota telemetry, RAG index status & collapsible unavailable CLIs */}
          {(orderedRateLimits.length > 0 || missing.length > 0 || Boolean(diagnostics)) && (
            <div className="flex flex-col gap-1.5 border-t border-line px-3 py-2">
              {diagnostics && (
                <div className="flex items-center justify-between gap-2 text-2xs text-muted">
                  <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        diagnostics.embeddedChunks > 0 ? "bg-success" : "bg-accent",
                      )}
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      {diagnostics.embeddedChunks > 0
                        ? `Hybrid Semantic (${Math.round(diagnostics.embeddedPercent)}%)`
                        : "Fast BM25 + CRAG"}
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {diagnostics.totalChunks} chunks · {diagnostics.syncedNotes} notes
                  </span>
                </div>
              )}
              {orderedRateLimits.length > 0 && (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted">Quota</span>
                    {orderedRateLimits.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setShowAllQuotas((v) => !v)}
                        className="text-2xs text-muted transition-colors hover:text-ink"
                      >
                        {showAllQuotas ? "Show less" : `+${hiddenQuotaCount} more`}
                      </button>
                    )}
                  </div>
                  {shownRateLimits.map((rl) => {
                    const { group, window: winLabel } = formatCompactQuotaLabel(rl);
                    const pct = Math.max(0, Math.min(100, rl.remainingPercent));
                    const barColor =
                      pct <= 10
                        ? "bg-danger"
                        : pct <= 25
                          ? "bg-warning"
                          : "bg-accent";
                    return (
                      <div
                        key={rl.id}
                        title={rl.resetsAt ? `${group ? `${group} · ` : ""}${rl.label} — Resets ${rl.resetsAt}` : rl.label}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="min-w-0 truncate text-muted">
                          {group ? `${group} · ${winLabel}` : winLabel}
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          <span className="h-1 w-12 overflow-hidden rounded-full bg-tint">
                            <span
                              className={cn("block h-full rounded-full", barColor)}
                              style={{ width: `${pct}%` }}
                            />
                          </span>
                          <span className="w-8 text-right font-medium tabular-nums text-ink">
                            {pct}%
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {missing.length > 0 && (
                <div className="flex flex-col gap-0.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => setShowMissing((v) => !v)}
                    className="inline-flex items-center gap-1 self-start text-2xs text-muted transition-colors hover:text-ink"
                  >
                    <ChevronRight
                      size={11}
                      className={cn("transition-transform duration-100", showMissing && "rotate-90")}
                    />
                    <span>{missing.length} CLI{missing.length === 1 ? "" : "s"} not installed</span>
                  </button>
                  {showMissing && (
                    <span className="pl-3.5 text-2xs text-muted">
                      {missing.map((p) => p.id).join(", ")}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </AnchoredPopover>
    </>
  );
}
