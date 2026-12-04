import { actions, mutateElement, newElementWith } from "@excalidraw/excalidraw";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ConnectionRouter } from "../../objects/connection/model/connection-sync";

type Element = OrderedExcalidrawElement;
type MutateArgs = Parameters<typeof mutateElement>;

function routeChanged(before: Element, after: Element): boolean {
  const left = "points" in before ? before.points : null;
  const right = "points" in after ? after.points : null;
  if (!left || !right) return before.x !== after.x || before.y !== after.y || before.width !== after.width || before.height !== after.height;
  return left.length !== right.length
    || Math.abs(before.x - after.x) > 0.01
    || Math.abs(before.y - after.y) > 0.01
    || left.some((point, index) => Math.abs(point[0] - right[index]![0]) > 0.01 || Math.abs(point[1] - right[index]![1]) > 0.01);
}

/**
 * Runs Excalidraw's own bound-arrow update (outline intersection, fixed points, elbow
 * routing, bound text) on copies of the affected elements. The package does not export
 * that function, so it is reached through the public align action on a one-element
 * selection: the translation is zero and only the bound arrows are updated. The stand-in
 * scene confines every write to the copies.
 */
function reroute(elements: readonly Element[], targetIds: readonly string[]): readonly Element[] {
  const targets = new Set(targetIds);
  const live = new Map<string, Element>();
  for (const element of elements) if (!element.isDeleted) live.set(element.id, element);

  const copies = new Map<string, Element>();
  const refsByTarget = new Map<string, Array<{ id: string; type: "arrow" }>>();
  for (const element of live.values()) {
    if (element.type !== "arrow") continue;
    const ends = new Set([element.startBinding?.elementId, element.endBinding?.elementId]);
    let affected = false;
    for (const id of ends) {
      if (!id || !targets.has(id)) continue;
      affected = true;
      const refs = refsByTarget.get(id);
      if (refs) refs.push({ id: element.id, type: "arrow" });
      else refsByTarget.set(id, [{ id: element.id, type: "arrow" }]);
    }
    if (!affected) continue;
    copies.set(element.id, { ...element, points: element.points.map((point) => [...point]) } as unknown as Element);
    const textId = element.boundElements?.find((bound) => bound.type === "text")?.id;
    const text = textId ? live.get(textId) : undefined;
    if (text) copies.set(text.id, { ...text });
  }
  if (copies.size === 0) return elements;

  const map = new Map(live);
  for (const [id, copy] of copies) map.set(id, copy);
  for (const [id, refs] of refsByTarget) {
    const target = map.get(id);
    // The visit list comes from the bindings, so a stale `boundElements` cannot strand a connection.
    if (target) map.set(id, { ...target, boundElements: refs });
  }

  for (const id of refsByTarget.keys()) {
    const target = map.get(id);
    if (!target) continue;
    const selection = [target];
    const scene = {
      getSelectedElements: () => selection.splice(0),
      getNonDeletedElementsMap: () => map,
      mutateElement: (element: Element, updates: MutateArgs[2], options?: MutateArgs[3]) => {
        const copy = copies.get(element.id);
        if (copy) mutateElement(copy as MutateArgs[0], map as unknown as MutateArgs[1], updates, options);
        return copy ?? element;
      },
    };
    (actions.actionAlignTop.perform as unknown as (...args: unknown[]) => unknown)(
      [],
      { selectedElementIds: { [id]: true }, selectedGroupIds: {}, editingGroupId: null },
      null,
      { scene },
    );
  }

  let changed = false;
  const next = elements.map((element) => {
    const copy = copies.get(element.id);
    if (!copy || !routeChanged(element, copy)) return element;
    changed = true;
    return copy;
  });
  return changed ? next : elements;
}

export const excalidrawConnectionRouter: ConnectionRouter<Element> = {
  translate: (arrow, dx, dy) => newElementWith(arrow, { x: arrow.x + dx, y: arrow.y + dy }),
  reroute,
};
