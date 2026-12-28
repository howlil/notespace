import assert from "node:assert/strict";
import test from "node:test";
import {
  cardPopupStore,
  closeCardPopup,
  openCardPopup,
  pruneCardPopup,
  resetCardPopupStore,
} from "./card-popup-store.ts";

test("the card popup opens one card, refocuses on re-open and closes when that card goes away", () => {
  resetCardPopupStore();
  openCardPopup("  ");
  assert.equal(cardPopupStore.getSnapshot().noteId, null);

  openCardPopup("a");
  const first = cardPopupStore.getSnapshot();
  assert.equal(first.noteId, "a");
  openCardPopup("a");
  assert.ok(cardPopupStore.getSnapshot().token > first.token);

  openCardPopup("b");
  pruneCardPopup("a");
  assert.equal(cardPopupStore.getSnapshot().noteId, "b");
  pruneCardPopup("b");
  assert.equal(cardPopupStore.getSnapshot().noteId, null);

  openCardPopup("c");
  closeCardPopup();
  assert.equal(cardPopupStore.getSnapshot().noteId, null);
  resetCardPopupStore();
});
