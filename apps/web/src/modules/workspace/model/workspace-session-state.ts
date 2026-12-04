import type { WorkspaceContent, Snapshot } from "../../../entities/workspace";
import { mergeCanvasSnapshots } from "./canvas-merge.ts";

export function applyCanvasSnapshot(content: WorkspaceContent, canvas: Snapshot): WorkspaceContent {
  return { ...content, canvas };
}

export function isStaleWorkspaceCanvasVersion(currentVersion: number, incomingVersion: number) {
  return incomingVersion < currentVersion;
}

export function advanceCanvasVersion(currentVersion: number, incomingVersion: number) {
  return Math.max(currentVersion, incomingVersion);
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || left === null || right === null) return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameJsonValue(left[index], right[index])) return false;
    }
    return true;
  }
  if (Array.isArray(right) || typeof left !== "object") return false;

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined);
  const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(rightRecord, key)) return false;
    if (!sameJsonValue(leftRecord[key], rightRecord[key])) return false;
  }
  return true;
}

export function sameCanvasSnapshot(left: Snapshot, right: Snapshot): boolean {
  return left.format === right.format
    && left.version === right.version
    && sameJsonValue(left.data, right.data);
}

export function hasUnpersistedCanvasEdits(merged: Snapshot, saved: Snapshot): boolean {
  return !sameCanvasSnapshot(merged, saved);
}

export function acknowledgeCanvasSnapshot(content: WorkspaceContent, saved: Snapshot): WorkspaceContent {
  return applyCanvasSnapshot(content, mergeCanvasSnapshots(content.canvas, saved));
}
