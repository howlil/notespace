type Binding = { elementId: string } | null | undefined;

type SceneElement = {
  id: string;
  type: string;
  isDeleted?: boolean;
  containerId?: string | null;
  startBinding?: Binding;
  endBinding?: Binding;
};

export type ConnectionEnd = "startBinding" | "endBinding";

export type SectionMovePlan = {
  /** Everything that leaves the board with the section's members. */
  moveIds: Set<string>;
  /** Connections that cross the section edge: they stay, with this end re-attached to the new tile. */
  boundary: Map<string, ConnectionEnd>;
};

/**
 * Decides what happens to each connection when `memberIds` move to another board.
 * Attached ends decide, not frame membership: all inside moves, mixed stays and is
 * re-attached, all outside stays. A connection with no attached end follows membership.
 */
export function planSectionMove(elements: readonly SceneElement[], memberIds: ReadonlySet<string>): SectionMovePlan {
  const moveIds = new Set(memberIds);
  const boundary = new Map<string, ConnectionEnd>();
  for (const element of elements) {
    if (element.isDeleted || element.type !== "arrow") continue;
    const ends: ConnectionEnd[] = (["startBinding", "endBinding"] as const).filter((end) => element[end]);
    if (ends.length === 0) continue;
    const inside = ends.filter((end) => memberIds.has(element[end]!.elementId));
    if (inside.length === ends.length) {
      moveIds.add(element.id);
    } else {
      moveIds.delete(element.id);
      if (inside.length === 1) boundary.set(element.id, inside[0]!);
    }
  }
  // Bound label text goes wherever its connection goes.
  for (const element of elements) {
    if (element.isDeleted || element.type !== "text" || !element.containerId) continue;
    const container = elements.find((candidate) => candidate.id === element.containerId);
    if (container?.type !== "arrow") continue;
    if (moveIds.has(container.id)) moveIds.add(element.id);
    else moveIds.delete(element.id);
  }
  return { moveIds, boundary };
}
