import assert from "node:assert/strict";
import test from "node:test";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { defaultCanvasCodeBlock, withCanvasCodeBlock } from "../../objects/code-block/model/canvas-code-block.ts";
import { codeBlockMinimumHeight } from "../../objects/code-block/model/canvas-code-block-layout.ts";
import { createCodeBlockResizeAdapter } from "../../objects/code-block/code-block-plugin.ts";
import { createNoteCardResizeAdapter } from "../../objects/note-card/note-card-plugin.ts";
import { withCanvasNoteReference } from "../../../../entities/note.ts";
import { NATIVE_MINDMAP_STORAGE_KEY } from "../../../mindmap/model/mindmap-types.ts";
import {
  authoredSceneData,
  captureObjectGeometryMap,
  compactDeletedElements,
  deriveCanvasElementState,
  elementsVersionKey,
  sameElementVersions,
  sceneSignature,
} from "./canvas-scene-state.ts";

function codeElement(overrides: Record<string, unknown> = {}) {
  return {
    id: "code-1",
    type: "rectangle",
    x: 0,
    y: 0,
    width: 320,
    height: 180,
    angle: 0,
    strokeColor: "#111",
    backgroundColor: "#fff",
    fillStyle: "solid",
    strokeWidth: 1,
    strokeStyle: "solid",
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: "a0",
    roundness: null,
    seed: 1,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    customData: withCanvasCodeBlock({}, defaultCanvasCodeBlock()),
    ...overrides,
  } as unknown as OrderedExcalidrawElement;
}

const codeAdapter = createCodeBlockResizeAdapter((element, block) => ({
  ...element,
  customData: withCanvasCodeBlock(element.customData, block),
}) as OrderedExcalidrawElement);

const noteAdapter = createNoteCardResizeAdapter((element, ref) => ({
  ...element,
  customData: withCanvasNoteReference(element.customData, ref),
}) as OrderedExcalidrawElement);

const adapters = [noteAdapter, codeAdapter] as const;

test("canvas element derivation keeps non-code elements out of the HTML overlay", () => {
  const code = codeElement();
  const ordinary = { ...codeElement({ id: "shape-1", customData: undefined }), type: "rectangle" } as OrderedExcalidrawElement;
  const result = deriveCanvasElementState([ordinary, code], new Map(), new Map(), adapters);

  assert.equal(result.hasLiveElements, true);
  assert.deepEqual(result.codeElements.map((element) => element.id), ["code-1"]);
  assert.equal(result.codeGeometry.get("code-1")?.width, 320);
});

test("canvas element derivation converts a user-resized auto code block to manual height", () => {
  const previous = codeElement({ height: 180 });
  const resized = codeElement({ height: 240, version: 2, versionNonce: 2 });
  const result = deriveCanvasElementState(
    [resized],
    new Map([["code-1", { width: previous.width, height: previous.height }]]),
    new Map(),
    adapters,
  );

  assert.equal(result.normalizedManualResize, true);
  const customData = result.authoredElements[0].customData as { notespaceCodeBlock?: { heightMode?: string } } | undefined;
  assert.equal(customData?.notespaceCodeBlock?.heightMode, "manual");
});

test("canvas element derivation clamps code blocks to one line when resized too small", () => {
  const previous = codeElement({ height: 180 });
  const resized = codeElement({ height: 1, version: 2, versionNonce: 2 });
  const result = deriveCanvasElementState(
    [resized],
    new Map([["code-1", { width: previous.width, height: previous.height }]]),
    new Map(),
    adapters,
  );

  assert.equal(result.authoredElements[0]?.height, codeBlockMinimumHeight());
  const customData = result.authoredElements[0]?.customData as { notespaceCodeBlock?: { heightMode?: string } } | undefined;
  assert.equal(customData?.notespaceCodeBlock?.heightMode, "manual");
});

test("canvas element derivation acknowledges expected auto-fit height without switching modes", () => {
  const resized = codeElement({ height: 220, version: 2, versionNonce: 2 });
  const result = deriveCanvasElementState(
    [resized],
    new Map([["code-1", { width: 320, height: 180 }]]),
    new Map([["code-1", 220]]),
    adapters,
  );

  assert.deepEqual(result.acknowledgedAutoFitIds, ["code-1"]);
  assert.equal(result.normalizedManualResize, false);
});

test("element version equality only changes when render-relevant geometry/version changes", () => {
  const element = codeElement();
  assert.equal(sameElementVersions([element], [element]), true);
  assert.equal(sameElementVersions([element], [codeElement({ version: 2 })]), false);
});

test("folding and unfolding a Note card does not switch heightMode to fixed", () => {
  const expanded = codeElement({
    id: "note-1",
    height: 220,
    customData: withCanvasNoteReference({}, { noteId: "n1", instanceId: "i1", compact: false }),
  });
  const folded = codeElement({
    id: "note-1",
    height: 48,
    version: 2,
    customData: withCanvasNoteReference({}, { noteId: "n1", instanceId: "i1", compact: true, expandedHeight: 220 }),
  });

  const prev = captureObjectGeometryMap([expanded], adapters);
  const foldedResult = deriveCanvasElementState([folded], prev, new Map(), adapters);
  assert.equal(foldedResult.normalizedManualResize, false);

  const unfoldedResult = deriveCanvasElementState([expanded], foldedResult.codeGeometry, new Map(), adapters);
  assert.equal(unfoldedResult.normalizedManualResize, false, "unfolding/undoing fold keeps heightMode auto");

  const manualResized = codeElement({
    id: "note-1",
    height: 310,
    version: 3,
    customData: withCanvasNoteReference({}, { noteId: "n1", instanceId: "i1", compact: false }),
  });
  const resizedResult = deriveCanvasElementState([manualResized], unfoldedResult.codeGeometry, new Map(), adapters);
  assert.equal(resizedResult.normalizedManualResize, true, "manual vertical resize of unfolded Note still locks fixed heightMode");
});

test("authoredSceneData preserves native mindmaps array and defaults missing or invalid entries to []", () => {
  const sampleMindmap = {
    id: "mm-1",
    version: 1,
    rootId: "n-root",
    x: 100,
    y: 120,
    layout: "right",
    edgeStyle: "bezier",
    nodes: [{ id: "n-root", parentId: null, text: "Central", order: 0 }],
  };

  const withMindmaps = authoredSceneData({
    elements: [],
    appState: { viewBackgroundColor: "#ffffff" },
    [NATIVE_MINDMAP_STORAGE_KEY]: [sampleMindmap],
  });
  assert.deepEqual(withMindmaps[NATIVE_MINDMAP_STORAGE_KEY], [sampleMindmap]);

  const missing = authoredSceneData({ elements: [] });
  assert.deepEqual(missing[NATIVE_MINDMAP_STORAGE_KEY], []);

  const invalid = authoredSceneData({ [NATIVE_MINDMAP_STORAGE_KEY]: "bad" });
  assert.deepEqual(invalid[NATIVE_MINDMAP_STORAGE_KEY], []);

  assert.notEqual(
    sceneSignature({ elements: [], [NATIVE_MINDMAP_STORAGE_KEY]: [sampleMindmap] }),
    sceneSignature({ elements: [], [NATIVE_MINDMAP_STORAGE_KEY]: [] }),
  );
});

test("sceneSignature and elementsVersionKey detect in-place Excalidraw mutations and compactDeletedElements strips tombstones", () => {
  const a = codeElement({ id: "e1", version: 1, versionNonce: 10 });
  const b = codeElement({ id: "e1", version: 2, versionNonce: 11 });
  const deleted = codeElement({ id: "e2", isDeleted: true });

  assert.equal(sceneSignature({ elements: [a] }), sceneSignature({ elements: [a] }));
  assert.notEqual(sceneSignature({ elements: [a] }), sceneSignature({ elements: [b] }));

  // Simulate Excalidraw's mutateElement mutating the same array/object reference in place.
  const elements = [a];
  const keyBefore = elementsVersionKey(elements);
  (a as { version: number; width: number }).version = 2;
  (a as { version: number; width: number }).width = 420;
  const keyAfter = elementsVersionKey(elements);
  assert.notEqual(keyBefore, keyAfter);

  const clean = [b];
  assert.equal(compactDeletedElements(clean), clean, "returns original reference when no tombstones exist");
  assert.deepEqual(compactDeletedElements([b, deleted]).map((el) => el.id), ["e1"]);
});
