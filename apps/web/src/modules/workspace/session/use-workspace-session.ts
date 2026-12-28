import { useCallback, useRef, useState } from "react";
import type { WorkspaceContent, Snapshot } from "../../../entities/workspace";
import type { GranularConflictDraft } from "../model/conflict";
import {
  acknowledgeCanvasSnapshot,
  advanceCanvasVersion,
  applyCanvasSnapshot,
  hasUnpersistedCanvasEdits,
  isStaleWorkspaceCanvasVersion,
  sameCanvasSnapshot,
} from "../model/workspace-session-state";
import { useGranularWorkspaceAutosave } from "./use-granular-workspace-autosave";
import { getWorkspaceCanvas, type CanvasState } from "../../../platform/api/workspace-api";

export function useWorkspaceSession({
  workspaceId,
  canvasVersion,
  initial,
  onConflict,
}: {
  workspaceId: string;
  canvasVersion: number;
  initial: WorkspaceContent;
  onConflict?: (draft: GranularConflictDraft) => void;
}) {
  const current = useRef<WorkspaceContent>(initial);
  const [, setRevision] = useState(0);
  const identity = useRef({ workspaceId, canvasVersion });
  const authoringFlushers = useRef(new Map<string, () => Promise<void>>());
  const canvasExport = useRef<(() => string) | null>(null);

  const touch = useCallback(() => setRevision((value) => value + 1), []);
  const getCanvasVersion = useCallback(() => identity.current.canvasVersion, []);

  const registerCanvasExport = useCallback((read: () => string) => {
    canvasExport.current = read;
    return () => { if (canvasExport.current === read) canvasExport.current = null; };
  }, []);
  const readCanvasExport = useCallback(() => {
    if (!canvasExport.current) throw new Error("The Canvas is still opening. Try again shortly.");
    return canvasExport.current();
  }, []);

  const registerAuthoringFlush = useCallback((key: string, flush: (() => Promise<void>) | null) => {
    if (flush) authoringFlushers.current.set(key, flush);
    else authoringFlushers.current.delete(key);
    return () => {
      if (flush && authoringFlushers.current.get(key) === flush) authoringFlushers.current.delete(key);
    };
  }, []);

  const flushRegisteredAuthoring = useCallback(async () => {
    for (const flush of authoringFlushers.current.values()) await flush();
  }, []);

  const onCanvasSaved = useCallback((saved: CanvasState & { reconciled?: boolean }, sentCanvas?: Snapshot) => {
    identity.current.canvasVersion = advanceCanvasVersion(identity.current.canvasVersion, saved.version);
    // Clean round-trip with no concurrent local edits: avoid O(N log N) merge, deep JSON diff, and React re-render.
    if (!saved.reconciled && sentCanvas && sentCanvas === current.current.canvas) {
      return current.current.canvas;
    }
    const next = acknowledgeCanvasSnapshot(current.current, saved.canvas);
    if (!sameCanvasSnapshot(next.canvas, current.current.canvas)) {
      current.current = next;
    }
    touch();
    return current.current.canvas;
  }, [touch]);

  // External note/instance endpoints advance the canvas version alongside their own write.

  const {
    status,
    dirty: granularDirty,
    scheduleCanvas,
    flushAll: flushGranular,
    rebaseVersion,
    acknowledgeExternalVersion,
    recoverCanvas,
  } = useGranularWorkspaceAutosave({
    workspaceId,
    canvasVersion,
    onCanvasSaved,
    beforePersist: flushRegisteredAuthoring,
    onConflict,
  });

  const acknowledgeCanvas = useCallback((saved: CanvasState, sentCanvas?: Snapshot) => {
    const nextVersion = advanceCanvasVersion(identity.current.canvasVersion, saved.version);
    identity.current.canvasVersion = nextVersion;
    // Fast path: minimalAck round-trip with no concurrent pending canvas edits skips O(N log N) merge & deep diff.
    if (sentCanvas && saved.canvas === sentCanvas && rebaseVersion(nextVersion)) {
      current.current = applyCanvasSnapshot(current.current, sentCanvas);
      return current.current.canvas;
    }
    const next = acknowledgeCanvasSnapshot(current.current, saved.canvas);
    current.current = next;
    if (!rebaseVersion(nextVersion)) {
      const hasUnpersistedLocalEdits = hasUnpersistedCanvasEdits(next.canvas, saved.canvas);
      // Always rebase any queued pending snapshot and advance the autosave version
      // first so an in-flight save cannot regress the version or resurrect removed items.
      acknowledgeExternalVersion(nextVersion, next.canvas);
      if (!hasUnpersistedLocalEdits) {
        void recoverCanvas(nextVersion).catch(() => {});
      }
    }
    touch();
    return current.current.canvas;
  }, [acknowledgeExternalVersion, rebaseVersion, recoverCanvas, touch]);

  const flushCanvas = useCallback(async (): Promise<boolean> => {
    try {
      await flushGranular();
      return true;
    } catch {
      return false;
    }
  }, [flushGranular]);

  const flushAll = useCallback(async () => {
    await flushRegisteredAuthoring();
    await flushGranular();
  }, [flushGranular, flushRegisteredAuthoring]);

  const updateCanvas = useCallback((canvas: Snapshot) => {
    current.current = applyCanvasSnapshot(current.current, canvas);
    scheduleCanvas(canvas);
  }, [scheduleCanvas]);

  const retryConflict = useCallback(async () => {
    const latest = await getWorkspaceCanvas(workspaceId);
    identity.current.canvasVersion = advanceCanvasVersion(identity.current.canvasVersion, latest.version);
    current.current = acknowledgeCanvasSnapshot(current.current, latest.canvas);
    touch();
    await recoverCanvas(identity.current.canvasVersion, current.current.canvas);
  }, [recoverCanvas, touch, workspaceId]);

  const useSavedCanvas = useCallback(async () => {
    const latest = await getWorkspaceCanvas(workspaceId);
    const nextVersion = advanceCanvasVersion(identity.current.canvasVersion, latest.version);
    await recoverCanvas(nextVersion);
    identity.current.canvasVersion = nextVersion;
    current.current = applyCanvasSnapshot(current.current, latest.canvas);
    touch();
  }, [recoverCanvas, touch, workspaceId]);

  const reconcileWorkspace = useCallback((next: {
    workspaceId: string;
    canvasVersion: number;
    content: WorkspaceContent;
  }) => {
    if (next.workspaceId !== identity.current.workspaceId) {
      if (!rebaseVersion(next.canvasVersion)) return "remote-conflict" as const;
      current.current = next.content;
      identity.current = { workspaceId: next.workspaceId, canvasVersion: next.canvasVersion };
      touch();
      return "rehydrated" as const;
    }

    // Router invalidation can deliver a Workspace payload that was fetched
    // before the latest granular Canvas acknowledgement. Never rebase a newer
    // in-memory/durable Canvas back to that stale payload.
    if (isStaleWorkspaceCanvasVersion(identity.current.canvasVersion, next.canvasVersion)) {
      if (current.current.title !== next.content.title) {
        current.current = { ...current.current, title: next.content.title };
        touch();
      }
      return "metadata-updated" as const;
    }

    if (next.canvasVersion === identity.current.canvasVersion) {
      if (current.current.title !== next.content.title) {
        current.current = { ...current.current, title: next.content.title };
        touch();
      }
      return "metadata-updated" as const;
    }

    if (granularDirty || !rebaseVersion(next.canvasVersion)) return "remote-conflict" as const;
    current.current = next.content;
    identity.current = { workspaceId: next.workspaceId, canvasVersion: next.canvasVersion };
    touch();
    return "rehydrated" as const;
  }, [granularDirty, rebaseVersion, touch]);

  return {
    current,
    canvasVersion: identity.current.canvasVersion,
    getCanvasVersion,
    status,
    dirty: granularDirty,
    flushCanvas,
    flushAll,
    registerAuthoringFlush,
    reconcileWorkspace,
    updateCanvas,
    acknowledgeCanvas,
    retryConflict,
    useSavedCanvas,
    registerCanvasExport,
    readCanvasExport,
  };
}
