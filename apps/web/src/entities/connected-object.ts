/** One connection seen from a Card: the object at the other end, on the same board. */
export type ConnectedObject = {
  connectionId: string;
  /** The placement at the other end; the focus target. */
  elementId: string;
  noteId?: string;
  kind: "note" | "section" | "workspace" | "object";
  label: string;
  connectionLabel: string;
  /** Which way the arrowheads point, from the Card's side. */
  direction: "out" | "in" | "both" | "none";
};
