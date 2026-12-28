import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadAIPrefs, saveAIPrefs } from "./ai-prefs.ts";

function installMemoryStorage(): { store: Map<string, string>; restore: () => void } {
  const store = new Map<string, string>();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const fakeStorage = {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: fakeStorage,
  });
  return {
    store,
    restore() {
      if (descriptor) {
        Object.defineProperty(globalThis, "localStorage", descriptor);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    },
  };
}

describe("ai-prefs", () => {
  it("returns empty defaults when storage is empty or malformed", () => {
    const mem = installMemoryStorage();
    try {
      assert.deepEqual(loadAIPrefs(), {
        modelsByProvider: {},
        effortsByProvider: {},
      });
      mem.store.set("notespace.ai.prefs.v1", "{bad-json");
      assert.deepEqual(loadAIPrefs(), {
        modelsByProvider: {},
        effortsByProvider: {},
      });
    } finally {
      mem.restore();
    }
  });

  it("round-trips provider, scope, learningMode, strictNotesOnly, model, and effort selections", () => {
    const mem = installMemoryStorage();
    try {
      saveAIPrefs({
        providerId: "codex",
        scopeMode: "whiteboard",
        learningMode: "mentor",
        strictNotesOnly: true,
        modelsByProvider: { codex: "gpt-5.4", claude: "claude-sonnet-4-5" },
        effortsByProvider: { codex: "high", claude: "max" },
      });
      assert.deepEqual(loadAIPrefs(), {
        providerId: "codex",
        scopeMode: "whiteboard",
        learningMode: "mentor",
        strictNotesOnly: true,
        modelsByProvider: { codex: "gpt-5.4", claude: "claude-sonnet-4-5" },
        effortsByProvider: { codex: "high", claude: "max" },
      });
    } finally {
      mem.restore();
    }
  });
});
