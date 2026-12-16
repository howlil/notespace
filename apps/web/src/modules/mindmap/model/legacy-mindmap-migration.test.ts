import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { migrateLegacyExcalidrawMindmaps } from "./legacy-mindmap-migration.ts";

describe("migrateLegacyExcalidrawMindmaps", () => {
  it("converts legacy Excalidraw mindmap shapes, bound texts, linked notes, and arrows into NativeMindmap", () => {
    const rawElements: Record<string, unknown>[] = [
      {
        id: "rect-root",
        type: "rectangle",
        x: 240,
        y: 180,
        width: 180,
        height: 48,
        strokeColor: "#1971c2",
        isDeleted: false,
        customData: {
          notespaceMindmap: {
            version: 1,
            mindmapId: "mm-legacy-1",
            parentId: null,
            label: "Legacy Root",
            layout: "down",
            branchColor: "#1971c2",
            order: 0,
          },
        },
      },
      {
        id: "rect-child-text",
        type: "rectangle",
        x: 460,
        y: 180,
        width: 156,
        height: 44,
        strokeColor: "#2f9e44",
        isDeleted: false,
        customData: {
          notespaceMindmap: {
            version: 1,
            mindmapId: "mm-legacy-1",
            parentId: "rect-root",
            order: 1,
            collapsed: true,
          },
        },
      },
      {
        id: "bound-text-1",
        type: "text",
        containerId: "rect-child-text",
        text: "Bound Label",
        isDeleted: false,
      },
      {
        id: "rect-card-node",
        type: "rectangle",
        x: 460,
        y: 260,
        width: 240,
        height: 120,
        isDeleted: false,
        customData: {
          notespaceMindmap: {
            version: 1,
            mindmapId: "mm-legacy-1",
            parentId: "rect-root",
            order: 0,
          },
          notespaceNote: {
            noteId: "note-abc",
            instanceId: "inst-1",
          },
        },
      },
      {
        id: "arrow-1",
        type: "arrow",
        isDeleted: false,
        customData: {
          notespaceMindmapEdge: {
            version: 1,
            mindmapId: "mm-legacy-1",
            fromId: "rect-root",
            toId: "rect-child-text",
          },
        },
      },
      {
        id: "unrelated-shape",
        type: "rectangle",
        x: 0,
        y: 0,
        isDeleted: false,
      },
      {
        id: "deleted-node",
        type: "rectangle",
        isDeleted: true,
        customData: {
          notespaceMindmap: {
            version: 1,
            mindmapId: "mm-legacy-1",
            parentId: "rect-root",
            label: "Deleted",
            order: 9,
          },
        },
      },
    ];

    const result = migrateLegacyExcalidrawMindmaps(rawElements, []);
    assert.equal(result.migratedCount, 1);
    assert.equal(result.mindmaps.length, 1);

    const mm = result.mindmaps[0]!;
    assert.equal(mm.id, "mm-legacy-1");
    assert.equal(mm.rootId, "rect-root");
    assert.equal(mm.x, 240);
    assert.equal(mm.y, 180);
    assert.equal(mm.layout, "down");
    assert.equal(mm.nodes.length, 3);

    const textChild = mm.nodes.find((n) => n.id === "rect-child-text")!;
    assert.equal(textChild.text, "Bound Label");
    assert.equal(textChild.collapsed, true);
    assert.equal(textChild.branchColor, "green");

    const cardChild = mm.nodes.find((n) => n.id === "rect-card-node")!;
    assert.equal(cardChild.noteId, "note-abc");
    assert.equal(cardChild.order, 0);

    // Migrated elements include shapes, bound text, and arrows — NOT unrelated shapes.
    assert.equal(result.migratedElementIds.has("rect-root"), true);
    assert.equal(result.migratedElementIds.has("rect-child-text"), true);
    assert.equal(result.migratedElementIds.has("bound-text-1"), true);
    assert.equal(result.migratedElementIds.has("rect-card-node"), true);
    assert.equal(result.migratedElementIds.has("arrow-1"), true);
    assert.equal(result.migratedElementIds.has("unrelated-shape"), false);
  });

  it("is idempotent when a mindmap id already exists in existingMindmaps", () => {
    const rawElements: Record<string, unknown>[] = [
      {
        id: "r1",
        type: "rectangle",
        x: 10,
        y: 20,
        customData: {
          notespaceMindmap: {
            version: 1,
            mindmapId: "mm-existing",
            parentId: null,
            label: "Old",
            order: 0,
          },
        },
      },
      {
        id: "e1",
        type: "arrow",
        customData: {
          notespaceMindmapEdge: {
            version: 1,
            mindmapId: "mm-existing",
            fromId: "r1",
            toId: "c1",
          },
        },
      },
    ];

    const existing = [
      {
        id: "mm-existing",
        version: 1 as const,
        rootId: "r1",
        x: 100,
        y: 200,
        layout: "balanced" as const,
        edgeStyle: "bezier" as const,
        nodes: [{ id: "r1", parentId: null, text: "Already Native", order: 0 }],
      },
    ];

    const result = migrateLegacyExcalidrawMindmaps(rawElements, existing);
    assert.equal(result.migratedCount, 0);
    assert.equal(result.mindmaps.length, 1);
    assert.equal(result.mindmaps[0]!.nodes[0]!.text, "Already Native");
    assert.equal(result.migratedElementIds.has("r1"), true);
    assert.equal(result.migratedElementIds.has("e1"), true);
  });
});
