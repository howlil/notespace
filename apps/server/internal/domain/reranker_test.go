package domain

import "testing"

func TestApplyPerNoteDiversityCap(t *testing.T) {
	cands := []EvidenceChunk{
		{ChunkID: "a1", NoteID: "noteA", Score: 0.95},
		{ChunkID: "a2", NoteID: "noteA", Score: 0.90},
		{ChunkID: "a3", NoteID: "noteA", Score: 0.85},
		{ChunkID: "b1", NoteID: "noteB", Score: 0.80},
		{ChunkID: "c1", NoteID: "noteC", Score: 0.75},
	}
	got := ApplyPerNoteDiversityCap(cands, 2, 4)
	if len(got) != 4 {
		t.Fatalf("expected 4 chunks, got %d", len(got))
	}
	noteACount := 0
	for _, c := range got {
		if c.NoteID == "noteA" {
			noteACount++
		}
	}
	if noteACount != 2 {
		t.Fatalf("expected noteA capped at 2 so noteB & noteC surface, got %+v", got)
	}
}

func TestHeuristicRerank_PromotesExactPhraseAndConsensus(t *testing.T) {
	cands := []EvidenceChunk{
		{
			ChunkID: "c1",
			Title:   "General Overview",
			Content: "Payment systems sometimes retry operations when timeouts happen.",
			Score:   0.80,
			Signals: []string{"bm25"},
		},
		{
			ChunkID: "c2",
			Title:   "Idempotency Key Retry",
			Content: "Use an idempotency key retry guard with unique database constraints.",
			Score:   0.78,
			Signals: []string{"bm25", "semantic"},
		},
	}
	ranked := HeuristicRerank("idempotency key retry", cands)
	if ranked[0].ChunkID != "c2" {
		t.Fatalf("expected c2 (exact phrase + consensus) to rank #1, got %+v", ranked)
	}
}
