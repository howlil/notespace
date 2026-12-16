type Binding = { elementId: string } | null | undefined;
type BoundElementRef = { id: string; type: string };
type Connectable<B extends BoundElementRef = BoundElementRef> = {
  id: string;
  isDeleted?: boolean;
  containerId?: string | null;
  startBinding?: Binding;
  endBinding?: Binding;
  boundElements?: readonly B[] | null;
};

/** Ids of arrows bound at either end to `elementId`. */
export function arrowsBoundTo(elements: readonly Connectable[], elementId: string): string[] {
  return elements
    .filter((element) => !element.isDeleted && (element.startBinding?.elementId === elementId || element.endBinding?.elementId === elementId))
    .map((element) => element.id);
}

/**
 * Collects live arrows bound to any element in `removedIds` plus any text labels bound inside
 * those arrows, so removing a card atomically cleans up attached connectors without dangling edges.
 */
export function collectBoundArrowsToRemove<T extends Connectable>(
  elements: readonly T[],
  removedIds: ReadonlySet<string>,
): { arrowIds: Set<string>; boundTextIds: Set<string>; arrows: T[] } {
  const arrowIds = new Set<string>();
  const arrows: T[] = [];
  for (const element of elements) {
    if (element.isDeleted || removedIds.has(element.id)) continue;
    const startId = element.startBinding?.elementId;
    const endId = element.endBinding?.elementId;
    if ((startId && removedIds.has(startId)) || (endId && removedIds.has(endId))) {
      arrowIds.add(element.id);
      arrows.push(element);
    }
  }
  const boundTextIds = new Set<string>();
  if (arrowIds.size > 0) {
    for (const element of elements) {
      if (element.isDeleted || !element.containerId) continue;
      if (arrowIds.has(element.containerId)) {
        boundTextIds.add(element.id);
      }
    }
  }
  return { arrowIds, boundTextIds, arrows };
}

/** Clears bindings that point at `elementId` so connectors survive the removal of a Note as free arrows. */
export function releaseArrowBindings<T extends Connectable>(
  elements: readonly T[],
  elementId: string,
  updateElement: (element: T, patch: { startBinding?: null; endBinding?: null }) => T = (element, patch) => ({
    ...element,
    ...patch,
  }),
): T[] {
  return elements.map((element) => {
    const start = element.startBinding?.elementId === elementId;
    const end = element.endBinding?.elementId === elementId;
    if (!start && !end) return element;
    return updateElement(element, {
      ...(start ? { startBinding: null } : {}),
      ...(end ? { endBinding: null } : {}),
    });
  });
}

/** Removes deleted connector ids from surviving elements' `boundElements` lists. */
export function pruneBoundElements<B extends BoundElementRef, T extends Connectable<B>>(
  elements: readonly T[],
  removedIds: ReadonlySet<string>,
  updateElement: (element: T, patch: { boundElements: readonly B[] | null }) => T = (element, patch) => ({
    ...element,
    ...patch,
  }),
): T[] {
  if (removedIds.size === 0) return [...elements];
  return elements.map((element) => {
    const existing = element.boundElements;
    if (!existing || existing.length === 0) return element;
    const next = existing.filter((ref) => !removedIds.has(ref.id));
    if (next.length === existing.length) return element;
    return updateElement(element, { boundElements: next.length > 0 ? next : null });
  });
}
