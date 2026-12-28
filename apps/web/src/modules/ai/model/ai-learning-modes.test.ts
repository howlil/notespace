import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getContextualStarters,
  matchingSlashLearningModes,
  parseSlashLearningMode,
} from "./ai-learning-modes.ts";

describe("ai-learning-modes", () => {
  it("parses slash commands and aliases cleanly", () => {
    assert.deepEqual(parseSlashLearningMode("/eli5 Raft consensus"), {
      mode: "simple",
      remainder: "Raft consensus",
    });
    assert.deepEqual(parseSlashLearningMode("/quiz"), {
      mode: "quiz",
      remainder: "",
    });
    assert.equal(parseSlashLearningMode("/unknown test"), null);
    assert.equal(parseSlashLearningMode("normal prompt"), null);
  });

  it("matches slash menu suggestions incrementally", () => {
    assert.equal(matchingSlashLearningModes("/").length, 7);
    assert.deepEqual(
      matchingSlashLearningModes("/men").map((m) => m.id),
      ["mentor"],
    );
    assert.deepEqual(
      matchingSlashLearningModes("/sum").map((m) => m.id),
      ["synthesize"],
    );
    assert.deepEqual(
      matchingSlashLearningModes("/feyn").map((m) => m.id),
      ["check"],
    );
    assert.deepEqual(
      matchingSlashLearningModes("/road").map((m) => m.id),
      ["path"],
    );
    assert.deepEqual(matchingSlashLearningModes("hello /quiz"), []);
  });

  it("adapts starter cards to the active whiteboard title", () => {
    const boardStarters = getContextualStarters("Distributed Systems");
    assert.equal(boardStarters.length, 4);
    assert.equal(boardStarters[0].mode, "path");
    assert.ok(boardStarters[0].prompt.includes("Distributed Systems"));
    const genericStarters = getContextualStarters();
    assert.equal(genericStarters.length, 4);
    assert.equal(genericStarters[0].mode, "path");
  });
});
