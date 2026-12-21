package store

import (
	"context"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

// fakeConceptEmbedder maps semantic concepts onto orthogonal 4D axes so we can prove
// zero-keyword-overlap semantic recall, hybrid RRF fusion, scope isolation, and
// stale-embedding rejection deterministically with zero external model server.
type fakeConceptEmbedder struct {
	available atomic.Bool
	calls     atomic.Int32
	onEmbed   func()
}

func newFakeConceptEmbedder() *fakeConceptEmbedder {
	f := &fakeConceptEmbedder{}
	f.available.Store(true)
	return f
}

func (f *fakeConceptEmbedder) ModelID() string                { return "fake:concept-4d" }
func (f *fakeConceptEmbedder) Dimensions() int                { return 4 }
func (f *fakeConceptEmbedder) Available(context.Context) bool { return f.available.Load() }

func (f *fakeConceptEmbedder) EmbedBatch(_ context.Context, texts []string) ([][]float32, error) {
	f.calls.Add(1)
	if f.onEmbed != nil {
		f.onEmbed()
	}
	out := make([][]float32, len(texts))
	for i, text := range texts {
		lower := strings.ToLower(text)
		vec := []float32{0.05, 0.05, 0.05, 0.05}
		// Axis 0: Idempotency / deduplication / "pembayaran tidak diproses dua kali"
		if strings.Contains(lower, "idempotency") || strings.Contains(lower, "deduplication") || strings.Contains(lower, "tidak diproses dua kali") {
			vec[0] = 1.0
		}
		// Axis 1: Outbox / CDC / event publishing
		if strings.Contains(lower, "outbox") || strings.Contains(lower, "debezium") || strings.Contains(lower, "kirim event") {
			vec[1] = 1.0
		}
		// Axis 2: Frontend virtualization / 60fps
		if strings.Contains(lower, "virtualization") || strings.Contains(lower, "60fps") || strings.Contains(lower, "daftar kartu mulus") {
			vec[2] = 1.0
		}
		out[i] = domain.NormalizeL2(vec)
	}
	return out, nil
}

func TestRetrieve_HybridSemanticRRF_ScopeIsolation_AndStaleSafety(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "hybrid-rag.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	wsA, err := st.CreateWorkspace(ctx, "Backend")
	if err != nil {
		t.Fatal(err)
	}
	wsB, err := st.CreateWorkspace(ctx, "Frontend")
	if err != nil {
		t.Fatal(err)
	}

	noteIdem, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b1"}, Content: []domain.DocNode{{Type: "text", Text: "Idempotency"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b2"}, Content: []domain.DocNode{{Type: "text", Text: "Use deduplication keys and unique constraints for safe retries."}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	noteOutbox, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b3"}, Content: []domain.DocNode{{Type: "text", Text: "Outbox"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b4"}, Content: []domain.DocNode{{Type: "text", Text: "Debezium reads WAL to publish outbox rows."}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	noteFE, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b5"}, Content: []domain.DocNode{{Type: "text", Text: "Virtualization"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b6"}, Content: []domain.DocNode{{Type: "text", Text: "Render large lists at 60fps using windowing."}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}

	placeNoteOnWorkspace(t, st, wsA.ID, noteIdem.ID, "el-idem")
	placeNoteOnWorkspace(t, st, wsA.ID, noteOutbox.ID, "el-outbox")
	placeNoteOnWorkspace(t, st, wsB.ID, noteFE.ID, "el-fe")

	emb := newFakeConceptEmbedder()
	st.SetEmbedder(emb)

	// 1. Embed all chunks out-of-tx.
	n, err := st.SyncChunkEmbeddingsBatch(ctx, 32)
	if err != nil || n != 3 {
		t.Fatalf("SyncChunkEmbeddingsBatch = %d err=%v, want 3", n, err)
	}
	// Running again should be a no-op (hash reuse -> 0 re-embeds!).
	n2, err := st.SyncChunkEmbeddingsBatch(ctx, 32)
	if err != nil || n2 != 0 {
		t.Fatalf("second SyncChunkEmbeddingsBatch = %d err=%v, want 0", n2, err)
	}

	// 2. Zero-keyword-overlap Indonesian conceptual query succeeds via semantic channel!
	semRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "Gimana caranya supaya pembayaran tidak diproses dua kali?",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !semRes.HasSufficientSignal || len(semRes.Evidence) == 0 || semRes.Evidence[0].NoteID != noteIdem.ID {
		t.Fatalf("expected semantic recall of noteIdem, got %+v", semRes)
	}
	if len(semRes.Stats.ActiveChannels) != 2 || semRes.Stats.ActiveChannels[1] != "semantic" {
		t.Fatalf("expected bm25+semantic active channels, got %v", semRes.Stats.ActiveChannels)
	}

	// 3. Hybrid query matching BOTH BM25 + Semantic records both signals.
	hybRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "Idempotency deduplication tidak diproses dua kali",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	if err != nil || len(hybRes.Evidence) == 0 || hybRes.Evidence[0].NoteID != noteIdem.ID {
		t.Fatalf("unexpected hybrid result: %+v err=%v", hybRes, err)
	}
	if len(hybRes.Evidence[0].Signals) != 2 {
		t.Fatalf("expected top hybrid chunk to carry [bm25, semantic], got %v", hybRes.Evidence[0].Signals)
	}

	// 4. Strict scope isolation holds for semantic vectors (wsA must NEVER return wsB's noteFE!).
	scopeRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "daftar kartu mulus",
		Scope: domain.RetrievalScope{Mode: domain.ScopeWhiteboard, WorkspaceID: wsA.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, ev := range scopeRes.Evidence {
		if ev.NoteID == noteFE.ID {
			t.Fatalf("OUT-OF-SCOPE semantic leak: wsA returned noteFE from wsB")
		}
	}

	// 5. Mid-edit invalidates old vector immediately (0% stale embedding before re-embed).
	if _, err := st.UpdateNote(ctx, noteIdem.ID, domain.UpdateNoteRequest{
		ExpectedRevision: noteIdem.Revision,
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b1"}, Content: []domain.DocNode{{Type: "text", Text: "Completely Unrelated Topic"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b2"}, Content: []domain.DocNode{{Type: "text", Text: "Gardening tips for basil and rosemary."}}},
		),
	}); err != nil {
		t.Fatal(err)
	}
	afterEdit, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "Gimana caranya supaya pembayaran tidak diproses dua kali?",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, ev := range afterEdit.Evidence {
		if ev.NoteID == noteIdem.ID {
			t.Fatalf("stale embedding was returned after editing noteIdem: %+v", ev)
		}
	}

	// 6. Graceful degradation when local embedding server goes offline.
	emb.available.Store(false)
	fallbackRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "Debezium WAL outbox",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	if err != nil || len(fallbackRes.Evidence) == 0 || fallbackRes.Evidence[0].NoteID != noteOutbox.ID {
		t.Fatalf("expected seamless BM25 fallback when embedder offline, got %+v err=%v", fallbackRes, err)
	}
	if len(fallbackRes.Stats.ActiveChannels) != 1 || fallbackRes.Stats.ActiveChannels[0] != "bm25" {
		t.Fatalf("expected activeChannels=[bm25] when offline, got %v", fallbackRes.Stats.ActiveChannels)
	}
}
