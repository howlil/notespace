import type {
  AILearningMode,
  AIThinkingEffort,
  CLIProviderID,
  RetrievalScopeMode,
} from "../../platform/api/ai-api";

const STORAGE_KEY = "notespace.ai.prefs.v1";

export type AIPrefs = {
  providerId?: CLIProviderID;
  scopeMode?: RetrievalScopeMode;
  learningMode?: AILearningMode;
  strictNotesOnly?: boolean;
  memoryPaused?: boolean;
  modelsByProvider: Partial<Record<CLIProviderID, string>>;
  effortsByProvider: Partial<Record<CLIProviderID, AIThinkingEffort>>;
};

function getStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadAIPrefs(): AIPrefs {
  try {
    const raw = getStorage()?.getItem(STORAGE_KEY);
    if (!raw) return { modelsByProvider: {}, effortsByProvider: {} };
    const parsed = JSON.parse(raw) as Partial<AIPrefs> | null;
    if (!parsed || typeof parsed !== "object") {
      return { modelsByProvider: {}, effortsByProvider: {} };
    }
    const next: AIPrefs = {
      modelsByProvider:
        parsed.modelsByProvider && typeof parsed.modelsByProvider === "object"
          ? { ...parsed.modelsByProvider }
          : {},
      effortsByProvider:
        parsed.effortsByProvider && typeof parsed.effortsByProvider === "object"
          ? { ...parsed.effortsByProvider }
          : {},
    };
    if (typeof parsed.providerId === "string") {
      next.providerId = parsed.providerId as CLIProviderID;
    }
    if (typeof parsed.scopeMode === "string") {
      next.scopeMode = parsed.scopeMode as RetrievalScopeMode;
    }
    if (typeof parsed.learningMode === "string") {
      next.learningMode = parsed.learningMode as AILearningMode;
    }
    if (typeof parsed.strictNotesOnly === "boolean") {
      next.strictNotesOnly = parsed.strictNotesOnly;
    }
    if (typeof parsed.memoryPaused === "boolean") {
      next.memoryPaused = parsed.memoryPaused;
    }
    return next;
  } catch {
    return { modelsByProvider: {}, effortsByProvider: {} };
  }
}

export function saveAIPrefs(prefs: AIPrefs): void {
  try {
    getStorage()?.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}
