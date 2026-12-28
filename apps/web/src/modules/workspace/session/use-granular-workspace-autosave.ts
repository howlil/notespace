import { useCallback, useEffect, useState } from "react";
import { Autosave } from "../model/autosave";
import type { SaveStatus } from "../model/autosave";
import type { GranularConflictDraft } from "../model/conflict";
import { saveWorkspaceCanvas } from "./granular-save";
import type { CanvasState } from "../../../platform/api/workspace-api";
import type { Snapshot } from "../../../entities/workspace";

const savedStatus: SaveStatus = { state: "saved" };

function resolveCanvasAutosaveTiming(canvas: Snapshot): { delay: number; maxWait: number } {
  const elements = Array.isArray(canvas.data.elements) ? canvas.data.elements : [];
  if (elements.length >= 1500) return { delay: 1_100, maxWait: 3_500 };
  if (elements.length >= 500) return { delay: 700, maxWait: 2_500 };
  return { delay: 300, maxWait: 1_000 };
}

export function useGranularWorkspaceAutosave({
  workspaceId,
  canvasVersion,
  onCanvasSaved,
  beforePersist,
  onConflict,
}: {
  workspaceId: string;
  canvasVersion: number;
  onCanvasSaved: (state: CanvasState & { reconciled?: boolean }, sentCanvas?: Snapshot) => Snapshot;
  beforePersist?: () => Promise<void>;
  onConflict?: (draft: GranularConflictDraft) => void;
}) {
  const [canvasStatus, setCanvasStatus] = useState<SaveStatus>(savedStatus);

  const [canvasSaver] = useState(() => new Autosave<Snapshot>(
    Math.max(1, canvasVersion),
    async (canvas, version) => {
      await beforePersist?.();
      const saved = await saveWorkspaceCanvas(workspaceId, canvas, version, onConflict);
      canvasSaver.replacePending(onCanvasSaved(saved, canvas));
      return saved;
    },
    300,
    1_000,
    resolveCanvasAutosaveTiming,
  ));

  useEffect(() => canvasSaver.subscribe(setCanvasStatus), [canvasSaver]);

  const scheduleCanvas = useCallback((canvas: Snapshot) => {
    canvasSaver.schedule(canvas);
  }, [canvasSaver]);

  const flushAll = useCallback(async () => {
    await canvasSaver.flush();
  }, [canvasSaver]);

  const rebaseVersion = useCallback((version: number) => canvasSaver.rebase(version), [canvasSaver]);

  const acknowledgeExternalVersion = useCallback((version: number, canvas?: Snapshot) => {
    canvasSaver.acknowledgeExternalVersion(version, canvas);
  }, [canvasSaver]);

  const recoverCanvas = useCallback(async (version: number, canvas?: Snapshot) => {
    if (!canvasSaver.recover(version, canvas)) throw new Error("Wait for the current save to finish, then try again.");
    if (canvas) await canvasSaver.flush();
  }, [canvasSaver]);

  const dirty = canvasSaver.dirty;

  useEffect(() => () => {
    void canvasSaver.flush().catch(() => {});
  }, [canvasSaver]);

  return {
    status: canvasStatus,
    dirty,
    scheduleCanvas,
    flushAll,
    rebaseVersion,
    acknowledgeExternalVersion,
    recoverCanvas,
  };
}
