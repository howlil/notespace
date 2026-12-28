import assert from "node:assert/strict";
import test from "node:test";
import { isEmptyNoteDocument, noteFirstLine } from "../../../../entities/note.ts";
import {
  buildCreatedCardDocument,
  getUnresolvedReferenceActions,
  getUnresolvedReferenceCopy,
  normalizeRecoveryPlainText,
  resolveUnresolvedReferenceKind,
} from "./unresolved-reference.ts";

test("resolveUnresolvedReferenceKind classifies trashed, missing note, missing block, and ready states", () => {
  assert.equal(
    resolveUnresolvedReferenceKind({ entryStatus: "trashed", targetNoteId: "n1" }),
    "trashed",
  );
  assert.equal(
    resolveUnresolvedReferenceKind({ entryStatus: "missing", targetNoteId: "n1" }),
    "missing-note",
  );
  assert.equal(
    resolveUnresolvedReferenceKind({ entryStatus: "failed", targetNoteId: "n1" }),
    "missing-note",
  );
  assert.equal(
    resolveUnresolvedReferenceKind({ entryStatus: "ready", targetNoteId: "" }),
    "missing-note",
  );
  assert.equal(
    resolveUnresolvedReferenceKind({ entryStatus: "ready", targetNoteId: "n1", missingBlock: true }),
    "missing-block",
  );
  assert.equal(
    resolveUnresolvedReferenceKind({ entryStatus: "ready", targetNoteId: "n1", missingBlock: false }),
    null,
  );
  assert.equal(
    resolveUnresolvedReferenceKind({ entryStatus: "loading", targetNoteId: "n1" }),
    null,
  );
});

test("getUnresolvedReferenceCopy returns distinct headings for each unresolved state", () => {
  assert.equal(getUnresolvedReferenceCopy("trashed").title, "Card is in Trash");
  assert.equal(getUnresolvedReferenceCopy("missing-note").title, "Referenced card not found");
  assert.equal(getUnresolvedReferenceCopy("missing-block").title, "Referenced block was deleted");
});

test("getUnresolvedReferenceActions gates editor mutations and read-only fallbacks cleanly", () => {
  // Editable trashed reference: restore + relink + convert to plain text (no create card, no library fallback)
  assert.deepEqual(
    getUnresolvedReferenceActions({
      kind: "trashed",
      targetNoteId: "n1",
      canMutateEditor: true,
      canOpenLibrary: true,
    }),
    {
      canRestore: true,
      canCreateCard: false,
      canRelink: true,
      canConvertToPlainText: true,
      canOpenTargetCard: false,
      canOpenCardLibrary: false,
    },
  );

  // Editable missing note: create card + relink + convert to plain text
  assert.deepEqual(
    getUnresolvedReferenceActions({
      kind: "missing-note",
      targetNoteId: "n1",
      canMutateEditor: true,
      canOpenLibrary: true,
    }),
    {
      canRestore: false,
      canCreateCard: true,
      canRelink: true,
      canConvertToPlainText: true,
      canOpenTargetCard: false,
      canOpenCardLibrary: false,
    },
  );

  // Read-only missing note: create card + Open Card Library (no editor mutation)
  assert.deepEqual(
    getUnresolvedReferenceActions({
      kind: "missing-note",
      targetNoteId: "n1",
      canMutateEditor: false,
      canOpenLibrary: true,
    }),
    {
      canRestore: false,
      canCreateCard: true,
      canRelink: false,
      canConvertToPlainText: false,
      canOpenTargetCard: false,
      canOpenCardLibrary: true,
    },
  );

  // Read-only trashed note: Restore from Trash without unnecessary library button
  assert.deepEqual(
    getUnresolvedReferenceActions({
      kind: "trashed",
      targetNoteId: "n1",
      canMutateEditor: false,
      canOpenLibrary: true,
    }),
    {
      canRestore: true,
      canCreateCard: false,
      canRelink: false,
      canConvertToPlainText: false,
      canOpenTargetCard: false,
      canOpenCardLibrary: false,
    },
  );

  // Editable missing block: open target card + relink + convert to plain text
  assert.deepEqual(
    getUnresolvedReferenceActions({
      kind: "missing-block",
      targetNoteId: "n1",
      canMutateEditor: true,
      canOpenLibrary: true,
    }),
    {
      canRestore: false,
      canCreateCard: false,
      canRelink: true,
      canConvertToPlainText: true,
      canOpenTargetCard: true,
      canOpenCardLibrary: false,
    },
  );
});

test("normalizeRecoveryPlainText and buildCreatedCardDocument preserve authored label cleanly", () => {
  assert.equal(normalizeRecoveryPlainText("Unresolved: Project Alpha"), "Project Alpha");
  assert.equal(normalizeRecoveryPlainText("  Architecture Notes  "), "Architecture Notes");
  assert.equal(normalizeRecoveryPlainText("Unresolved reference"), "Unresolved reference");
  assert.equal(normalizeRecoveryPlainText("", "Fallback"), "Fallback");

  const doc = buildCreatedCardDocument("Unresolved: Design Review");
  assert.equal(isEmptyNoteDocument(doc), false);
  assert.equal(noteFirstLine(doc), "Design Review");
  assert.equal(doc.content[0]?.type, "heading");

  const emptyDoc = buildCreatedCardDocument("Unresolved reference");
  assert.equal(isEmptyNoteDocument(emptyDoc), true);
});
