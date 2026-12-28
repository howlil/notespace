import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getAIDiagnostics,
  getAIProviderLimits,
  listAIProviders,
  probeAIProvider,
  warmAIProvider,
  type AIDiagnosticsSnapshot,
  type AIProviderRateLimit,
  type AIProviderStatus,
  type AIThinkingEffort,
  type CLIProviderID,
} from "../../../platform/api/ai-api";
import type { AIPrefs } from "../ai-prefs";
import { providerSupportsImages } from "../model/ai-attachments";

type Options = {
  prefs: AIPrefs;
  updatePrefs: (updater: (prev: AIPrefs) => AIPrefs) => void;
  onProviderChanged?: () => void;
  onError?: (msg: string | null) => void;
};

export function useAIProviders({
  prefs,
  updatePrefs,
  onProviderChanged,
  onError,
}: Options) {
  const [providers, setProviders] = useState<AIProviderStatus[]>([]);
  const [refreshingProviders, setRefreshingProviders] = useState(false);
  const [probingProviderId, setProbingProviderId] = useState<CLIProviderID | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<CLIProviderID | "">(
    () => prefs.providerId ?? "",
  );
  const [rateLimitsByProvider, setRateLimitsByProvider] = useState<
    Partial<Record<CLIProviderID, AIProviderRateLimit[]>>
  >({});
  const [diagnostics, setDiagnostics] = useState<AIDiagnosticsSnapshot | null>(null);

  const autoProbedRef = useRef<Set<string>>(new Set());
  const autoWarmedRef = useRef<Set<string>>(new Set());

  const availableProviders = useMemo(
    () => providers.filter((p) => p.available),
    [providers],
  );
  const activeProviderStatus = useMemo(
    () => providers.find((p) => p.id === selectedProvider) ?? null,
    [providers, selectedProvider],
  );

  const selectedModel = selectedProvider ? (prefs.modelsByProvider[selectedProvider] ?? "") : "";
  const selectedEffort: AIThinkingEffort = selectedProvider
    ? (prefs.effortsByProvider[selectedProvider] ?? "")
    : "";

  const supportsImages = useMemo(
    () => providerSupportsImages(activeProviderStatus, selectedModel),
    [activeProviderStatus, selectedModel],
  );

  const activeRateLimits = useMemo(() => {
    if (!selectedProvider) return [];
    return rateLimitsByProvider[selectedProvider] ?? activeProviderStatus?.rateLimits ?? [];
  }, [activeProviderStatus, rateLimitsByProvider, selectedProvider]);

  const mergeProviderStatus = useCallback((updated: AIProviderStatus) => {
    setProviders((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  }, []);

  const runProbeForProvider = useCallback(
    async (id: CLIProviderID, force = false) => {
      setProbingProviderId(id);
      try {
        const probed = await probeAIProvider(id, { force });
        mergeProviderStatus(probed);
      } catch {
        // Keep existing catalog entry if probe fails transiently.
      } finally {
        setProbingProviderId((cur) => (cur === id ? null : cur));
      }
    },
    [mergeProviderStatus],
  );

  const syncProviderSelection = useCallback((detected: AIProviderStatus[]): CLIProviderID | "" => {
    setProviders(detected);
    let nextSelected: CLIProviderID | "" = "";
    setSelectedProvider((prev) => {
      if (prev && detected.some((p) => p.id === prev && p.available)) {
        nextSelected = prev;
        return prev;
      }
      const firstAvail = detected.find((p) => p.available)?.id ?? "";
      nextSelected = firstAvail;
      return firstAvail;
    });
    return nextSelected;
  }, []);

  const refreshDiagnostics = useCallback(() => {
    void getAIDiagnostics()
      .then((snap) => setDiagnostics(snap))
      .catch(() => {
        // Non-blocking diagnostics refresh.
      });
  }, []);

  // Auto-probe stale/unknown active provider and warm ACP / Codex RPC
  useEffect(() => {
    if (!activeProviderStatus || !activeProviderStatus.available) return;
    if (probingProviderId === activeProviderStatus.id) return;
    const needsAutoProbe =
      activeProviderStatus.readinessState === "unknown" || activeProviderStatus.stale;
    if (needsAutoProbe && !autoProbedRef.current.has(activeProviderStatus.id)) {
      autoProbedRef.current.add(activeProviderStatus.id);
      void runProbeForProvider(activeProviderStatus.id, false);
      return;
    }
    if (
      activeProviderStatus.readinessState === "ready"
      && !autoWarmedRef.current.has(activeProviderStatus.id)
    ) {
      const id = activeProviderStatus.id;
      autoWarmedRef.current.add(id);
      void warmAIProvider(id)
        .then(() => listAIProviders())
        .then((refreshed) => setProviders(refreshed))
        .catch(() => {});
      if (id === "agy" || id === "codex") {
        void getAIProviderLimits(id)
          .then((limits) => {
            if (limits.length > 0) {
              setRateLimitsByProvider((prev) => ({ ...prev, [id]: limits }));
            }
          })
          .catch(() => {});
      }
    }
  }, [activeProviderStatus, probingProviderId, runProbeForProvider]);

  const handleSelectProvider = useCallback(
    (id: CLIProviderID) => {
      setSelectedProvider(id);
      onProviderChanged?.();
      updatePrefs((prev) => ({ ...prev, providerId: id }));
    },
    [onProviderChanged, updatePrefs],
  );

  const handleModelChange = useCallback(
    (value: string) => {
      if (!selectedProvider) return;
      updatePrefs((prev) => ({
        ...prev,
        modelsByProvider: {
          ...prev.modelsByProvider,
          [selectedProvider]: value,
        },
      }));
    },
    [selectedProvider, updatePrefs],
  );

  const handleEffortChange = useCallback(
    (value: AIThinkingEffort) => {
      if (!selectedProvider) return;
      updatePrefs((prev) => ({
        ...prev,
        effortsByProvider: {
          ...prev.effortsByProvider,
          [selectedProvider]: value,
        },
      }));
    },
    [selectedProvider, updatePrefs],
  );

  const handleRefreshProviders = useCallback(async () => {
    if (refreshingProviders) return;
    setRefreshingProviders(true);
    onError?.(null);
    autoProbedRef.current.clear();
    autoWarmedRef.current.clear();
    try {
      const detected = await listAIProviders({ refresh: true });
      const activeId = syncProviderSelection(detected)
        || (selectedProvider && detected.some((p) => p.id === selectedProvider && p.available)
          ? selectedProvider
          : detected.find((p) => p.available)?.id ?? "");
      if (activeId) {
        await runProbeForProvider(activeId, true);
      }
      refreshDiagnostics();
    } catch (err) {
      onError?.(err instanceof Error ? err.message : "Failed to detect local CLI providers.");
    } finally {
      setRefreshingProviders(false);
    }
  }, [
    onError,
    refreshDiagnostics,
    refreshingProviders,
    runProbeForProvider,
    selectedProvider,
    syncProviderSelection,
  ]);

  return {
    providers,
    availableProviders,
    activeProviderStatus,
    selectedProvider,
    selectedModel,
    selectedEffort,
    supportsImages,
    activeRateLimits,
    refreshingProviders,
    probingProviderId,
    diagnostics,
    syncProviderSelection,
    runProbeForProvider,
    refreshDiagnostics,
    handleSelectProvider,
    handleModelChange,
    handleEffortChange,
    handleRefreshProviders,
  };
}
