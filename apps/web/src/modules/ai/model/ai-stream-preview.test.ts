import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractStreamingAnswerPreview } from "./ai-stream-preview.ts";

describe("extractStreamingAnswerPreview", () => {
  it("streams partial grounded claim text before the JSON object closes", () => {
    const partial = `{"status":"supported","claims":[{"text":"Whiteboard ini berisi arsitektur`;
    const preview = extractStreamingAnswerPreview(partial, "grounded");
    assert.equal(preview.isStructured, true);
    assert.equal(preview.hasContent, true);
    assert.deepEqual(preview.claims, ["Whiteboard ini berisi arsitektur"]);
    assert.deepEqual(preview.generalClaims, []);
  });

  it("extracts multiple claims, generalClaims, and missingInformation while ignoring quote and evidence fields", () => {
    const partial =
      '```json\n{"status":"partial","claims":[{"text":"Poin \\"pertama\\"\\nbaris 2","evidence":["E1"],"quote":"verbatim quote"},{"text":"Poin kedua sedang ditulis';
    const preview = extractStreamingAnswerPreview(partial, "grounded");
    assert.deepEqual(preview.claims, [
      'Poin "pertama"\nbaris 2',
      "Poin kedua sedang ditulis",
    ]);

    const complete = JSON.stringify({
      status: "partial",
      claims: [{ text: "Catatan A menjelaskan WAL.", evidence: ["E1"], quote: "WAL" }],
      generalClaims: [{ text: "Secara umum WAL meningkatkan concurrency." }],
      missingInformation: ["Belum ada angka benchmark di catatan."],
    });
    const fullPreview = extractStreamingAnswerPreview(complete, "grounded");
    assert.deepEqual(fullPreview.claims, ["Catatan A menjelaskan WAL."]);
    assert.deepEqual(fullPreview.generalClaims, ["Secara umum WAL meningkatkan concurrency."]);
    assert.deepEqual(fullPreview.missingInformation, ["Belum ada angka benchmark di catatan."]);
  });

  it("safely handles truncated escape sequences and unicode escapes mid-stream", () => {
    const withDanglingSlash = `{"status":"supported","claims":[{"text":"Halo dunia\\`;
    assert.deepEqual(extractStreamingAnswerPreview(withDanglingSlash, "grounded").claims, ["Halo dunia"]);

    const withUnicode = `{"status":"supported","claims":[{"text":"Step 1 \\u2192 Step 2"}]}`;
    assert.deepEqual(extractStreamingAnswerPreview(withUnicode, "grounded").claims, ["Step 1 → Step 2"]);

    const withPartialUnicode = `{"status":"supported","claims":[{"text":"Panah \\u21`;
    assert.deepEqual(extractStreamingAnswerPreview(withPartialUnicode, "grounded").claims, ["Panah "]);
  });

  it("handles general-mode plain markdown text gracefully", () => {
    const plain = extractStreamingAnswerPreview("Halo! Ini penjelasan singkat.", "general");
    assert.equal(plain.isStructured, false);
    assert.equal(plain.hasContent, true);
    assert.deepEqual(plain.generalClaims, ["Halo! Ini penjelasan singkat."]);
  });
});
