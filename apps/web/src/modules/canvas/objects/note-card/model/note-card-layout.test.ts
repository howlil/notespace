import assert from "node:assert/strict";
import test from "node:test";
import {
  NOTE_CARD_CULL_RECOMPUTE_DELTA,
  NOTE_CARD_FOLDED_HEIGHT,
  NOTE_CARD_LABEL_ZOOM,
  NOTE_CARD_MAX_AUTO_HEIGHT,
  NOTE_CARD_MIN_HEIGHT,
  NOTE_CARD_SUMMARY_ZOOM,
  clampNoteAutoHeight,
  elementIntersectsViewport,
  noteCardBodyMaxHeight,
  noteCardDetail,
  noteCardFrame,
  noteCardLabelFontSize,
  noteCardWorldFrame,
  shouldRecomputeViewportCull,
  shouldSwitchNoteToFixedHeight,
  worldLayerTransform,
} from "./note-card-layout.ts";

const element = { x: 100, y: 40, width: 320, height: 200, angle: 0 };

test("card frame keeps Canvas-unit size and scales as one surface at any zoom", () => {
  for (const zoom of [0.5, 1, 2]) {
    const frame = noteCardFrame(element, { zoom, scrollX: 10, scrollY: -20 }, false);
    assert.equal(frame.left, 110 * zoom);
    assert.equal(frame.top, 20 * zoom);
    assert.equal(frame.width, 320, "width stays in Canvas units so wrapping never depends on zoom");
    assert.equal(frame.minHeight, 200);
    assert.equal(frame.transform, `scale(${zoom})`);
    assert.equal(frame.transformOrigin, "0 0");
  }
});

test("folded cards align tightly with the 48px folded bar, and rotation turns around the center", () => {
  assert.equal(NOTE_CARD_FOLDED_HEIGHT, 48);
  const collapsed = noteCardFrame({ ...element, height: NOTE_CARD_FOLDED_HEIGHT }, { zoom: 1, scrollX: 0, scrollY: 0 }, true);
  assert.equal(collapsed.minHeight, NOTE_CARD_FOLDED_HEIGHT);
  assert.equal(collapsed.height, NOTE_CARD_FOLDED_HEIGHT);
  assert.ok(noteCardLabelFontSize(0.01, true) <= 24, "folded bar label stays inside 48px even at low zoom");
  const rotated = noteCardFrame({ ...element, angle: Math.PI / 2 }, { zoom: 2, scrollX: 0, scrollY: 0 }, false);
  assert.equal(rotated.transform, `scale(2) translate(160px, 100px) rotate(${Math.PI / 2}rad) translate(-160px, -100px)`);
});

test("zoomed-out cards show multi-tier LOD (label/summary) while editing or selected keeps content", () => {
  assert.equal(noteCardDetail(1, false), "content");
  assert.equal(noteCardDetail(NOTE_CARD_SUMMARY_ZOOM, false), "content");
  assert.equal(noteCardDetail(NOTE_CARD_LABEL_ZOOM, false), "summary");
  assert.equal(noteCardDetail(NOTE_CARD_LABEL_ZOOM, false, { selected: true }), "content");
  assert.equal(noteCardDetail(1, false, { dense: true }), "summary");
  assert.equal(noteCardDetail(1, false, { dense: true, selected: true }), "content");
  assert.equal(noteCardDetail(0.2, false), "label");
  assert.equal(noteCardDetail(0.2, true), "content");
  assert.equal(noteCardLabelFontSize(1), 14);
  assert.ok(noteCardLabelFontSize(0.2) > 14 && noteCardLabelFontSize(0.2) <= 48);
  assert.equal(noteCardLabelFontSize(0.01), 48);
});

test("invalid zoom falls back to identity so the card and its popups stay unscaled", () => {
  assert.equal(noteCardFrame(element, { zoom: Number.NaN, scrollX: 0, scrollY: 0 }, false).transform, "scale(1)");
});

test("auto height follows full content length while manual resize switches to fixed height", () => {
  assert.equal(clampNoteAutoHeight(80), NOTE_CARD_MIN_HEIGHT);
  assert.equal(clampNoteAutoHeight(310.2), 311);
  assert.equal(clampNoteAutoHeight(2000), 2000);
  assert.equal(clampNoteAutoHeight(20000), NOTE_CARD_MAX_AUTO_HEIGHT);
  assert.equal(shouldSwitchNoteToFixedHeight({ heightMode: "auto", previousHeight: 180, currentHeight: 260, expectedAutoFitHeight: 260 }), false);
  assert.equal(shouldSwitchNoteToFixedHeight({ heightMode: "auto", previousHeight: 180, currentHeight: 260, expectedAutoFitHeight: undefined }), true);
  assert.equal(shouldSwitchNoteToFixedHeight({ heightMode: "fixed", previousHeight: 260, currentHeight: 320, expectedAutoFitHeight: undefined }), false);
  assert.equal(noteCardBodyMaxHeight(220, true, "auto"), undefined);
  assert.equal(noteCardBodyMaxHeight(220, false, "auto"), undefined);
  assert.equal(noteCardBodyMaxHeight(240, false, "fixed"), 240);
});

test("worldLayerTransform and noteCardWorldFrame isolate cards from scroll/zoom re-layouts", () => {
  assert.equal(
    worldLayerTransform({ zoom: 1.5, scrollX: 20, scrollY: -40 }),
    "translate3d(30px, -60px, 0) scale(1.5)",
  );
  assert.equal(
    worldLayerTransform({ zoom: Number.NaN, scrollX: Number.POSITIVE_INFINITY, scrollY: 0 }),
    "translate3d(0px, 0px, 0) scale(1)",
  );

  const world = noteCardWorldFrame(element, false);
  assert.equal(world.left, 0);
  assert.equal(world.top, 0);
  assert.equal(world.width, 320);
  assert.equal(world.minHeight, 200);
  assert.equal(world.transform, "translate3d(100px, 40px, 0)");

  const rotated = noteCardWorldFrame({ ...element, angle: Math.PI / 2 }, false);
  assert.equal(
    rotated.transform,
    `translate3d(100px, 40px, 0) translate(160px, 100px) rotate(${Math.PI / 2}rad) translate(-160px, -100px)`,
  );
});

test("elementIntersectsViewport culls offscreen elements while respecting rotation, zoom, and overscan", () => {
  const baseViewport = { zoom: 1, scrollX: 0, scrollY: 0, viewportWidth: 1000, viewportHeight: 800, overscan: 200 };
  assert.equal(elementIntersectsViewport({ ...element, ...baseViewport }), true);
  assert.equal(elementIntersectsViewport({ x: 1500, y: 100, width: 300, height: 200, ...baseViewport }), false);
  // Within 200px overscan outside right edge (1000 + 200 = 1200 >= 1150)
  assert.equal(elementIntersectsViewport({ x: 1150, y: 100, width: 300, height: 200, ...baseViewport }), true);
  // Zero viewport size safely keeps elements visible until measured
  assert.equal(elementIntersectsViewport({ x: 5000, y: 5000, width: 300, height: 200, ...baseViewport, viewportWidth: 0 }), true);
  // Zoomed out to 0.25 brings x=3200 into screen x=800
  assert.equal(elementIntersectsViewport({ x: 3200, y: 100, width: 300, height: 200, ...baseViewport, zoom: 0.25 }), true);
});

test("shouldRecomputeViewportCull suppresses micro-pans and triggers on overscan threshold or LOD crossing", () => {
  const origin = { zoom: 1, scrollX: 0, scrollY: 0 };
  assert.equal(shouldRecomputeViewportCull(origin, { zoom: 1, scrollX: 50, scrollY: 20 }), false);
  assert.equal(shouldRecomputeViewportCull(origin, { zoom: 1, scrollX: NOTE_CARD_CULL_RECOMPUTE_DELTA, scrollY: 0 }), true);
  // Small zoom change staying above LOD threshold does not trigger
  assert.equal(shouldRecomputeViewportCull(origin, { zoom: 1.05, scrollX: 0, scrollY: 0 }), false);
  // >=12% zoom change triggers
  assert.equal(shouldRecomputeViewportCull(origin, { zoom: 1.15, scrollX: 0, scrollY: 0 }), true);
  // Crossing NOTE_CARD_LABEL_ZOOM always triggers even with tiny zoom delta
  assert.equal(
    shouldRecomputeViewportCull(
      { zoom: NOTE_CARD_LABEL_ZOOM + 0.01, scrollX: 0, scrollY: 0 },
      { zoom: NOTE_CARD_LABEL_ZOOM - 0.01, scrollX: 0, scrollY: 0 },
    ),
    true,
  );
});
