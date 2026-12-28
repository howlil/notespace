import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  estimateBase64Bytes,
  MAX_AI_ATTACHMENTS,
  providerSupportsImages,
  validateRasterImageFile,
} from "./ai-attachments.ts";

describe("ai-attachments", () => {
  it("gates image support based on provider and model capabilities", () => {
    assert.equal(providerSupportsImages(null, ""), false);
    assert.equal(
      providerSupportsImages(
        { id: "codex", displayName: "Codex", available: true, imageInput: false },
        "",
      ),
      false,
    );
    assert.equal(
      providerSupportsImages(
        { id: "claude", displayName: "Claude", available: true, imageInput: true },
        "",
      ),
      true,
    );
    assert.equal(
      providerSupportsImages(
        {
          id: "agy",
          displayName: "Agy",
          available: true,
          models: [{ id: "m1", displayName: "M1", imageInput: true }],
        },
        "m1",
      ),
      true,
    );
  });

  it("blocks SVG and enforces attachment count limits", () => {
    assert.equal(validateRasterImageFile("image/png", 1024, 0), null);
    assert.ok(validateRasterImageFile("image/svg+xml", 512, 0));
    assert.ok(validateRasterImageFile("image/png", 1024, MAX_AI_ATTACHMENTS));
    assert.equal(estimateBase64Bytes("YWJj"), 3);
    assert.equal(estimateBase64Bytes("YWI="), 2);
  });
});
