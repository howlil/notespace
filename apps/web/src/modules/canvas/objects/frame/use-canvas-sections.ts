import { CaptureUpdateAction, convertToExcalidrawElements, newElementWith } from "@excalidraw/excalidraw";
import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/element/transform";
import type { ExcalidrawArrowElement, OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useCallback, type RefObject } from "react";
import { notePlacement } from "../../../../entities/note";
import { withCanvasWorkspaceShortcut } from "../../../../entities/workspace-shortcut";
import { codeOverlayElements } from "../../core/state/canvas-scene-state";
import { excalidrawConnectionRouter } from "../../core/excalidraw-bridge/connection-router";
import { isBoundConnection } from "../connection/model/connection-sync";
import { planSectionMove } from "../connection/model/section-connections";
import { isFrameElement } from "./canvas-frame-style";
import {
  computeAutoGrownSectionUpdates,
  computeFitSectionBounds,
  computeNestedSectionCascadeDeltas,
  computeSectionBoundsAroundElements,
  computeTidySectionLayout,
  findDeepestContainingFrame,
  readSectionParentFrameId,
  withSectionParentFrameId,
} from "./model/section-model";

type UseCanvasSectionsParams = {
  apiRef: RefObject<ExcalidrawImperativeAPI | null>;
  surfaceRef?: RefObject<HTMLDivElement | null>;
  dark?: boolean;
  setSceneElements: (elements: readonly OrderedExcalidrawElement[]) => void;
  setOverlayElements?: (elements: readonly OrderedExcalidrawElement[]) => void;
  setHasElements?: (has: boolean) => void;
  setSelectedElementCount?: (count: number) => void;
  setSelectedElementId?: (id: string | null) => void;
  emitSnapshot?: (elements: readonly OrderedExcalidrawElement[], state: AppState) => void;
  onTurnSectionIntoSubWorkspace?: (
    frameId: string,
    sectionTitle: string,
    memberElements: readonly OrderedExcalidrawElement[],
  ) => Promise<string | null>;
};

export function useCanvasSections({
  apiRef,
  surfaceRef,
  dark = false,
  setSceneElements,
  setOverlayElements,
  setHasElements,
  setSelectedElementCount,
  setSelectedElementId,
  emitSnapshot,
  onTurnSectionIntoSubWorkspace,
}: UseCanvasSectionsParams) {
  const commitScene = useCallback((
    api: ExcalidrawImperativeAPI,
    elements: readonly OrderedExcalidrawElement[],
    selectedElementIds?: Record<string, true>,
    options?: { captureUpdate?: CaptureUpdateAction },
  ) => {
    api.updateScene({
      elements,
      ...(selectedElementIds ? { appState: { selectedElementIds } } : {}),
      captureUpdate: options?.captureUpdate ?? CaptureUpdateAction.IMMEDIATELY,
    });
    setSceneElements(elements);
    setOverlayElements?.(codeOverlayElements(elements));
    setHasElements?.(elements.some((element) => !element.isDeleted));
    if (selectedElementIds) {
      const ids = Object.keys(selectedElementIds);
      setSelectedElementCount?.(ids.length);
      setSelectedElementId?.(ids.length === 1 ? ids[0] : null);
    }
    emitSnapshot?.(elements, api.getAppState());
  }, [emitSnapshot, setHasElements, setOverlayElements, setSceneElements, setSelectedElementCount, setSelectedElementId]);

  const createSectionAroundSelection = useCallback((title?: string): string | null => {
    const api = apiRef.current;
    if (!api) return null;
    const state = api.getAppState();
    const selectedIds = new Set(
      Object.entries(state.selectedElementIds)
        .filter(([, selected]) => selected)
        .map(([id]) => id),
    );
    const allElements = api.getSceneElementsIncludingDeleted();
    const selectedElements = allElements.filter(
      (element) => !element.isDeleted && selectedIds.has(element.id) && !isFrameElement(element),
    );
    const bounds = computeSectionBoundsAroundElements(selectedElements);
    if (!bounds) return null;

    const skeleton: ExcalidrawElementSkeleton = {
      type: "frame",
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      name: title?.trim() || "Section",
      // Required by the converter; membership is assigned below.
      children: [],
    };
    const converted = convertToExcalidrawElements([skeleton]) as OrderedExcalidrawElement[];
    if (!converted[0]) return null;
    // The converter derives bounds from `children` wherever a coordinate is zero.
    const frame = newElementWith(converted[0], bounds);

    const updatedElements = allElements.map((element) => (
      selectedIds.has(element.id) && !element.isDeleted && !isFrameElement(element)
        ? newElementWith(element, { frameId: frame.id })
        : element
    )) as OrderedExcalidrawElement[];

    commitScene(api, [...updatedElements, frame], { [frame.id]: true });
    return frame.id;
  }, [apiRef, commitScene]);

  const fitSectionToContent = useCallback((frameId: string): boolean => {
    const api = apiRef.current;
    if (!api) return false;
    const allElements = api.getSceneElementsIncludingDeleted();
    const frame = allElements.find((element) => element.id === frameId && !element.isDeleted && isFrameElement(element));
    if (!frame) return false;

    const members = allElements.filter((element) => (
      !element.isDeleted
      && (element.frameId === frameId || (isFrameElement(element) && readSectionParentFrameId(element) === frameId))
    ));
    const nextBounds = computeFitSectionBounds(frame, members);
    const nextElements = allElements.map((element) => (
      element.id === frameId ? newElementWith(element, nextBounds) : element
    )) as OrderedExcalidrawElement[];

    commitScene(api, nextElements);
    return true;
  }, [apiRef, commitScene]);

  const tidySection = useCallback((frameId: string): boolean => {
    const api = apiRef.current;
    if (!api) return false;
    const allElements = api.getSceneElementsIncludingDeleted();
    const frame = allElements.find((element) => element.id === frameId && !element.isDeleted && isFrameElement(element));
    if (!frame) return false;

    // Bound connections follow their endpoints; laying them out as objects would tear them off.
    const members = allElements.filter((element) => !element.isDeleted && element.frameId === frameId && !("startBinding" in element && isBoundConnection(element)));
    const placements = computeTidySectionLayout(frame, members);
    if (placements.length === 0) return false;

    const placementById = new Map(placements.map((item) => [item.id, item]));
    const nextElements = allElements.map((element) => {
      const placement = placementById.get(element.id);
      return placement ? newElementWith(element, { x: placement.x, y: placement.y }) : element;
    }) as OrderedExcalidrawElement[];

    commitScene(api, nextElements);
    return true;
  }, [apiRef, commitScene]);

  const ungroupSection = useCallback((frameId: string): boolean => {
    const api = apiRef.current;
    if (!api) return false;
    const allElements = api.getSceneElementsIncludingDeleted();
    const frame = allElements.find((element) => element.id === frameId && !element.isDeleted && isFrameElement(element));
    if (!frame) return false;
    const grandParentId = readSectionParentFrameId(frame);

    const nextElements = allElements.map((element) => {
      if (element.id === frameId) {
        return newElementWith(element, { isDeleted: true });
      }
      if (isFrameElement(element) && readSectionParentFrameId(element) === frameId) {
        return newElementWith(element, {
          customData: withSectionParentFrameId(element.customData, grandParentId),
        });
      }
      if (element.frameId === frameId) {
        return newElementWith(element, { frameId: null });
      }
      return element;
    }) as OrderedExcalidrawElement[];

    commitScene(api, nextElements, {});
    return true;
  }, [apiRef, commitScene]);

  const cascadeMovedSections = useCallback((
    preDragPositions: ReadonlyMap<string, { x: number; y: number }>,
  ): boolean => {
    const api = apiRef.current;
    if (!api) return false;
    const allElements = api.getSceneElementsIncludingDeleted();
    const deltas = computeNestedSectionCascadeDeltas(allElements, preDragPositions);
    if (deltas.size === 0) return false;

    const nextElements = allElements.map((element) => {
      const delta = deltas.get(element.id);
      if (!delta || element.isDeleted) return element;
      return newElementWith(element, { x: element.x + delta.dx, y: element.y + delta.dy });
    }) as OrderedExcalidrawElement[];

    commitScene(api, nextElements, undefined, { captureUpdate: CaptureUpdateAction.NEVER });
    return true;
  }, [apiRef, commitScene]);

  const autoGrowSectionsForElements = useCallback((triggerElementIds: readonly string[]): boolean => {
    if (triggerElementIds.length === 0) return false;
    const api = apiRef.current;
    if (!api) return false;
    const allElements = api.getSceneElementsIncludingDeleted();
    const growthUpdates = computeAutoGrownSectionUpdates(allElements, triggerElementIds, 28);
    if (growthUpdates.size === 0) return false;

    const nextElements = allElements.map((element) => {
      const nextBounds = growthUpdates.get(element.id);
      return nextBounds ? newElementWith(element, nextBounds) : element;
    }) as OrderedExcalidrawElement[];

    commitScene(api, nextElements, undefined, { captureUpdate: CaptureUpdateAction.NEVER });
    return true;
  }, [apiRef, commitScene]);

  const syncElementFrameMembership = useCallback((movedElementIds: readonly string[]): boolean => {
    if (movedElementIds.length === 0) return false;
    const api = apiRef.current;
    if (!api) return false;

    const allElements = api.getSceneElementsIncludingDeleted();
    const liveFrames = allElements.filter((element) => !element.isDeleted && isFrameElement(element));
    const movedSet = new Set(movedElementIds);
    let changed = false;

    let nextElements = allElements.map((element) => {
      if (!movedSet.has(element.id) || element.isDeleted) {
        return element;
      }
      if (isFrameElement(element)) {
        const containingFrame = findDeepestContainingFrame(element, liveFrames);
        const nextParentId = containingFrame ? containingFrame.id : null;
        if (readSectionParentFrameId(element) === nextParentId) {
          return element;
        }
        changed = true;
        return newElementWith(element, {
          customData: withSectionParentFrameId(element.customData, nextParentId),
        });
      }
      const containingFrame = findDeepestContainingFrame(element, liveFrames);
      const nextFrameId = containingFrame ? containingFrame.id : null;
      if ((element.frameId ?? null) === nextFrameId) {
        return element;
      }
      changed = true;
      return newElementWith(element, { frameId: nextFrameId });
    }) as OrderedExcalidrawElement[];

    // Expand containing sections (and ancestors) if a moved member still belongs to the section
    // but now sits near or past its boundary.
    const growthUpdates = computeAutoGrownSectionUpdates(nextElements, movedElementIds, 28);
    if (growthUpdates.size > 0) {
      changed = true;
      nextElements = nextElements.map((element) => {
        const nextBounds = growthUpdates.get(element.id);
        return nextBounds ? newElementWith(element, nextBounds) : element;
      }) as OrderedExcalidrawElement[];
    }

    if (!changed) return false;
    // Never create a second Undo step for post-drag membership/auto-grow reconciliation.
    commitScene(api, nextElements, undefined, { captureUpdate: CaptureUpdateAction.NEVER });
    return true;
  }, [apiRef, commitScene]);

  const createWorkspaceShortcutElement = useCallback((
    x: number,
    y: number,
    targetWorkspaceId: string,
  ): OrderedExcalidrawElement | null => {
    const skeleton: ExcalidrawElementSkeleton = {
      type: "rectangle",
      x,
      y,
      width: 240,
      height: 112,
      strokeColor: dark ? "#68707a" : "#b8bec7",
      backgroundColor: dark ? "#25282d" : "#ffffff",
      fillStyle: "solid",
      strokeWidth: 1,
      roughness: 0,
      roundness: { type: 3 },
      opacity: 0,
    };
    const converted = convertToExcalidrawElements([skeleton]) as OrderedExcalidrawElement[];
    const provisional = converted[0];
    if (!provisional) return null;

    return newElementWith(provisional, {
      customData: withCanvasWorkspaceShortcut(provisional.customData, { targetWorkspaceId }),
    });
  }, [dark]);

  const insertWorkspaceShortcut = useCallback((targetWorkspaceId: string): string | null => {
    if (!targetWorkspaceId.trim()) return null;
    const api = apiRef.current;
    if (!api) return null;

    const state = api.getAppState();
    const allElements = api.getSceneElementsIncludingDeleted();
    const placement = notePlacement({
      viewportWidth: surfaceRef?.current?.clientWidth || state.width || 960,
      viewportHeight: surfaceRef?.current?.clientHeight || state.height || 640,
      zoom: state.zoom.value || 1,
      scrollX: state.scrollX,
      scrollY: state.scrollY,
      width: 240,
      height: 112,
      occupied: allElements,
    });

    const shortcutElement = createWorkspaceShortcutElement(placement.x, placement.y, targetWorkspaceId);
    if (!shortcutElement) return null;
    commitScene(api, [...allElements, shortcutElement], { [shortcutElement.id]: true });
    return shortcutElement.id;
  }, [apiRef, commitScene, createWorkspaceShortcutElement, surfaceRef]);

  const turnSectionIntoSubWorkspace = useCallback(async (frameId: string): Promise<string | null> => {
    if (!onTurnSectionIntoSubWorkspace) return null;
    const api = apiRef.current;
    if (!api) return null;

    const allElements = api.getSceneElementsIncludingDeleted();
    const frame = allElements.find((element) => element.id === frameId && !element.isDeleted && isFrameElement(element));
    if (!frame) return null;

    const frameMemberIds = new Set(allElements.filter((element) => !element.isDeleted && element.frameId === frameId).map((element) => element.id));
    const plan = planSectionMove(allElements, frameMemberIds);
    const members = allElements.filter((element) => plan.moveIds.has(element.id));
    const sectionTitle = ("name" in frame && typeof frame.name === "string" ? frame.name.trim() : "") || "Section";
    const workspaceId = await onTurnSectionIntoSubWorkspace(frameId, sectionTitle, members);
    if (!workspaceId) return null;

    const latestApi = apiRef.current;
    if (!latestApi) return null;
    const shortcutElement = createWorkspaceShortcutElement(frame.x, frame.y, workspaceId);
    if (!shortcutElement) return null;

    const latestElements = latestApi.getSceneElementsIncludingDeleted();
    const nextElements = latestElements.map((element) => {
      if (element.id === frameId || plan.moveIds.has(element.id)) return newElementWith(element, { isDeleted: true });
      const crossing = plan.boundary.get(element.id);
      const leftBehind = element.frameId === frameId ? { frameId: null } : null;
      if (crossing) {
        const binding = { elementId: shortcutElement.id, fixedPoint: [0.5001, 0.5001] as [number, number], mode: "orbit" as const };
        return newElementWith(element as ExcalidrawArrowElement, { ...leftBehind, [crossing]: binding }) as OrderedExcalidrawElement;
      }
      return leftBehind ? newElementWith(element, leftBehind) : element;
    }) as OrderedExcalidrawElement[];
    const tile = newElementWith(shortcutElement, {
      boundElements: [...plan.boundary.keys()].map((id) => ({ id, type: "arrow" as const })),
    });
    const routed = excalidrawConnectionRouter.reroute([...nextElements, tile], [tile.id]);

    commitScene(latestApi, routed, { [tile.id]: true });
    return workspaceId;
  }, [apiRef, commitScene, createWorkspaceShortcutElement, onTurnSectionIntoSubWorkspace]);

  return {
    createSectionAroundSelection,
    fitSectionToContent,
    tidySection,
    ungroupSection,
    cascadeMovedSections,
    autoGrowSectionsForElements,
    syncElementFrameMembership,
    insertWorkspaceShortcut,
    turnSectionIntoSubWorkspace,
  };
}
