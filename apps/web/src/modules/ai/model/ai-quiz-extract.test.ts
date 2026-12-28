import assert from "node:assert/strict";
import test from "node:test";
import { extractQuizCardsFromText } from "./ai-quiz-extract.ts";

test("extractQuizCardsFromText parses Indonesian Pertanyaan + Jawaban pairs", () => {
  const sample = `
**Pertanyaan 1:** Pengaturan SQLite apa saja yang digunakan Notespace dalam mode WAL?
**Jawaban singkat:** journal_mode=WAL, MaxOpenConns=1, synchronous=FULL, dan busy_timeout=5000.

**Pertanyaan 2:** Bagaimana Notespace membuat snapshot backup online tanpa menghentikan reader?
**Jawaban singkat:** Menggunakan VACUUM INTO.
`;
  const cards = extractQuizCardsFromText(sample);
  assert.equal(cards.length, 2);
  assert.match(cards[0].promptText, /Pengaturan SQLite/);
  assert.equal(cards[0].expectedKeyPoints.length, 1);
  assert.match(cards[0].expectedKeyPoints[0], /MaxOpenConns=1/);
  assert.match(cards[1].promptText, /snapshot backup/);
  assert.match(cards[1].expectedKeyPoints[0], /VACUUM INTO/);
});

test("extractQuizCardsFromText parses English numbered questions and inline Q&A", () => {
  const sample = `
1. Why does Payment API require an Idempotency-Key header?
Answer: To prevent double charges on client retries using a unique constraint.
2. What HTTP status code is returned when an in-flight retry collides?
Hint: 409 Conflict with Retry-After.
`;
  const cards = extractQuizCardsFromText(sample);
  assert.equal(cards.length, 2);
  assert.match(cards[0].promptText, /Idempotency-Key/);
  assert.match(cards[0].expectedKeyPoints[0], /double charges/);
  assert.match(cards[1].expectedKeyPoints[0], /409 Conflict/);
});

test("extractQuizCardsFromText returns empty array for plain non-quiz prose", () => {
  const sample = "SQLite uses single-writer WAL mode with busy_timeout=5000.";
  assert.deepEqual(extractQuizCardsFromText(sample), []);
});
