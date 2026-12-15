import { mutateElement, newElementWith } from "@excalidraw/excalidraw";
import type { ElementsMap, OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { followBoundGeometry, type FollowElement } from "./model/follow-bound-geometry";

/** Apply to every scene write that moves or resizes elements outside the engine's own gestures. */
export function followConnections(
  before: readonly OrderedExcalidrawElement[],
  after: readonly OrderedExcalidrawElement[],
): OrderedExcalidrawElement[] {
  type Element = OrderedExcalidrawElement & FollowElement;
  return followBoundGeometry(before as readonly Element[], after as readonly Element[], (arrow, patch, scene) => {
    const next = newElementWith(arrow, patch as never) as Element;
    // Elbow arrows must stay orthogonal: the engine recomputes their route from the new endpoints.
    if ("elbowed" in next && next.elbowed) {
      mutateElement(next as never, scene as unknown as ElementsMap, { points: next.points } as never);
    }
    return next;
  });
}
