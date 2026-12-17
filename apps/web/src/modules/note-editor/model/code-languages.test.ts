import assert from "node:assert/strict";
import test from "node:test";
import {
  filterCodeLanguages,
  normalizeCodeLanguage,
  resolveCodeHighlightName,
  resolveCodeLanguageLabel,
} from "./code-languages.ts";

test("normalizeCodeLanguage maps common aliases to canonical language values", () => {
  assert.equal(normalizeCodeLanguage("ts"), "typescript");
  assert.equal(normalizeCodeLanguage("TSX"), "typescript");
  assert.equal(normalizeCodeLanguage("py"), "python");
  assert.equal(normalizeCodeLanguage("sh"), "bash");
  assert.equal(normalizeCodeLanguage("yml"), "yaml");
  assert.equal(normalizeCodeLanguage("plaintext"), "");
  assert.equal(normalizeCodeLanguage(""), "");
  assert.equal(normalizeCodeLanguage("zig"), "zig");
});

test("resolveCodeLanguageLabel and resolveCodeHighlightName handle canonical, aliased, and custom languages", () => {
  assert.equal(resolveCodeLanguageLabel("ts"), "TypeScript");
  assert.equal(resolveCodeLanguageLabel("html"), "HTML");
  assert.equal(resolveCodeLanguageLabel("cpp"), "C++");
  assert.equal(resolveCodeLanguageLabel(""), "Plain text");
  assert.equal(resolveCodeLanguageLabel("elixir"), "elixir");

  assert.equal(resolveCodeHighlightName("html"), "xml");
  assert.equal(resolveCodeHighlightName("py"), "python");
  assert.equal(resolveCodeHighlightName("plaintext"), "");
});

test("filterCodeLanguages matches by label, canonical value, and aliases", () => {
  const tsMatches = filterCodeLanguages("tsx");
  assert.equal(tsMatches.some((opt) => opt.value === "typescript"), true);

  const shellMatches = filterCodeLanguages("zsh");
  assert.equal(shellMatches.some((opt) => opt.value === "bash"), true);

  const emptyMatches = filterCodeLanguages("nonexistent-lang-xyz");
  assert.equal(emptyMatches.length, 0);
});
