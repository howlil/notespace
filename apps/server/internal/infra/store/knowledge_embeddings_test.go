package store

import (
	"context"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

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

func TestVectorCache_ScopeAwareIncremental_AndQueryLRUCache(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "vector-cache-scopes.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	wsA, err := st.CreateWorkspace(ctx, "Systems")
	if err != nil {
		t.Fatal(err)
	}
	noteIdem, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b1"}, Content: []domain.DocNode{{Type: "text", Text: "Idempotency"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b2"}, Content: []domain.DocNode{{Type: "text", Text: "Deduplication keys prevent duplicate payment processing."}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	noteFE, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b3"}, Content: []domain.DocNode{{Type: "text", Text: "Virtualization"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b4"}, Content: []domain.DocNode{{Type: "text", Text: "Render large lists at 60fps with windowing."}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	placeNoteOnWorkspace(t, st, wsA.ID, noteIdem.ID, "el-idem")

	emb := newFakeConceptEmbedder()
	st.SetEmbedder(emb)
	if n, err := st.SyncChunkEmbeddingsBatch(ctx, 32); err != nil || n != 2 {
		t.Fatalf("SyncChunkEmbeddingsBatch = %d err=%v, want 2", n, err)
	}
	st.WarmVectorCache(ctx)
	loaded, count, _ := st.vectorCache.stats()
	if !loaded || count != 2 {
		t.Fatalf("expected warm vector cache with 2 entries, got loaded=%v count=%d", loaded, count)
	}

	// 1. ScopeSelected hits RAM int8 vector cache (< 2000 chunks).
	emb.calls.Store(0)
	sel1, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "pembayaran tidak diproses dua kali",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{noteIdem.ID}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !sel1.Stats.VectorCacheHit || len(sel1.Evidence) == 0 || sel1.Evidence[0].NoteID != noteIdem.ID {
		t.Fatalf("expected ScopeSelected vector cache hit for noteIdem, got %+v", sel1)
	}
	if sel1.Stats.QueryEmbedCacheHit {
		t.Fatalf("expected first query to miss query embedding LRU cache")
	}
	firstCalls := emb.calls.Load()
	if firstCalls != 1 {
		t.Fatalf("expected exactly 1 query embed call, got %d", firstCalls)
	}

	// 2. Identical query hits Query Embedding LRU cache (0 extra EmbedBatch calls).
	sel2, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "pembayaran tidak diproses dua kali",
		Scope: domain.RetrievalScope{Mode: domain.ScopeWhiteboard, WorkspaceID: wsA.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !sel2.Stats.QueryEmbedCacheHit || !sel2.Stats.VectorCacheHit {
		t.Fatalf("expected both query embed LRU and vector cache hit, got stats=%+v", sel2.Stats)
	}
	if emb.calls.Load() != firstCalls {
		t.Fatalf("expected 0 additional EmbedBatch calls on LRU hit, got %d", emb.calls.Load()-firstCalls)
	}

	// 3. Adding a new note updates RAM vectorCache incrementally without resetting loaded=true.
	noteOutbox, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b5"}, Content: []domain.DocNode{{Type: "text", Text: "Outbox"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b6"}, Content: []domain.DocNode{{Type: "text", Text: "Debezium reads WAL to publish outbox rows."}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	if n, err := st.SyncChunkEmbeddingsBatch(ctx, 32); err != nil || n != 1 {
		t.Fatalf("incremental SyncChunkEmbeddingsBatch = %d err=%v, want 1", n, err)
	}
	loadedAfter, countAfter, _ := st.vectorCache.stats()
	if !loadedAfter || countAfter != 3 {
		t.Fatalf("expected incremental upsert to keep cache loaded with 3 entries, got loaded=%v count=%d", loadedAfter, countAfter)
	}
	libRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "kirim event",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	if err != nil || len(libRes.Evidence) == 0 || libRes.Evidence[0].NoteID != noteOutbox.ID || !libRes.Stats.VectorCacheHit {
		t.Fatalf("expected newly upserted noteOutbox via RAM vector cache, got %+v err=%v", libRes, err)
	}

	// 4. Trashing a note removes its chunk incrementally and never leaks from RAM cache.
	if err := st.TrashNote(ctx, noteFE.ID); err != nil {
		t.Fatal(err)
	}
	afterTrash, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "daftar kartu mulus",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, ev := range afterTrash.Evidence {
		if ev.NoteID == noteFE.ID {
			t.Fatalf("trashed noteFE leaked from vector cache: %+v", ev)
		}
	}
}

func TestRetrieve_FastPathsSkipEmbedder(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "fastpath-skip-embed.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	assetID := "asset-fastpath-pdf"
	pdfNote, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind: domain.NoteKindSource,
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "h1"}, Content: []domain.DocNode{{Type: "text", Text: "Distributed Systems"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "p1"}, Content: []domain.DocNode{{Type: "text", Text: "PDF source /api/notes/x/assets/" + assetID}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutNoteAsset(ctx, pdfNote.ID, domain.StoredAsset{
		ID:       assetID,
		MimeType: "application/pdf",
		Data:     []byte("%PDF-1.4\nfake-bytes"),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutNoteSourceText(ctx, pdfNote.ID, domain.PutSourceTextRequest{
		AssetID:   assetID,
		PageCount: 2,
		Pages: []domain.SourceTextPage{
			{Page: 1, Text: "Chapter 1 introduces consensus and Raft leader election."},
			{Page: 2, Text: "Page 2 explains log replication and commit index safety."},
		},
	}); err != nil {
		t.Fatal(err)
	}

	// Sync chunks once, then attach embedder and verify fast-paths make ZERO embedder calls.
	if _, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "jelaskan halaman 2",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{pdfNote.ID}},
	}); err != nil {
		t.Fatal(err)
	}

	emb := newFakeConceptEmbedder()
	st.SetEmbedder(emb)
	emb.calls.Store(0)

	// 1. explicit_page fast-path
	pRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "jelaskan halaman 2",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{pdfNote.ID}},
	})
	if err != nil || pRes.Stats.RetrievalStrategy != "explicit_page" {
		t.Fatalf("expected explicit_page strategy, got %+v err=%v", pRes.Stats, err)
	}

	// 2. active_page fast-path
	aRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "jelaskan halaman ini",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{pdfNote.ID}, ActivePage: 1},
	})
	if err != nil || aRes.Stats.RetrievalStrategy != "active_page" {
		t.Fatalf("expected active_page strategy, got %+v err=%v", aRes.Stats, err)
	}

	// 3. direct_scope fast-path
	dRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "rangkum ini",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{pdfNote.ID}},
	})
	if err != nil || dRes.Stats.RetrievalStrategy != "direct_scope" {
		t.Fatalf("expected direct_scope strategy, got %+v err=%v", dRes.Stats, err)
	}

	if got := emb.calls.Load(); got != 0 {
		t.Fatalf("expected 0 EmbedBatch calls across all fast-paths, got %d", got)
	}
}

func TestPutNoteSourceText_TriggersEventDrivenIngestAndEmbed(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	st, err := Open(ctx, filepath.Join(t.TempDir(), "event-driven-pdf.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	emb := newFakeConceptEmbedder()
	st.SetEmbedder(emb)
	// Use a 10-minute polling interval so ONLY the event-driven wake channel can trigger ingestion!
	workerDone := st.StartKnowledgeIngestWorker(ctx, 10*time.Minute)
	defer func() {
		cancel()
		<-workerDone
	}()

	assetID := "asset-live-pdf"
	pdfNote, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind: domain.NoteKindSource,
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "h1"}, Content: []domain.DocNode{{Type: "text", Text: "Payments Architecture"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "p1"}, Content: []domain.DocNode{{Type: "text", Text: "Source /api/notes/x/assets/" + assetID}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutNoteAsset(ctx, pdfNote.ID, domain.StoredAsset{
		ID:       assetID,
		MimeType: "application/pdf",
		Data:     []byte("%PDF-1.4\npayments"),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutNoteSourceText(ctx, pdfNote.ID, domain.PutSourceTextRequest{
		AssetID:   assetID,
		PageCount: 2,
		Pages: []domain.SourceTextPage{
			{Page: 1, Text: "Idempotency keys guarantee safe payment retries."},
			{Page: 2, Text: "Outbox pattern with Debezium ensures reliable event publishing."},
		},
	}); err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(3 * time.Second)
	var srcStatus domain.SourceText
	for time.Now().Before(deadline) {
		srcStatus, err = st.GetNoteSourceText(ctx, pdfNote.ID)
		if err == nil && srcStatus.EmbeddingTotalChunks > 0 && srcStatus.EmbeddingReadyChunks == srcStatus.EmbeddingTotalChunks {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if srcStatus.EmbeddingTotalChunks == 0 || srcStatus.EmbeddingReadyChunks != srcStatus.EmbeddingTotalChunks {
		t.Fatalf("expected event-driven ingestion to embed all PDF chunks immediately, got total=%d ready=%d", srcStatus.EmbeddingTotalChunks, srcStatus.EmbeddingReadyChunks)
	}

	// Verify semantic recall works immediately on the ingested PDF via RAM vector cache.
	res, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "pembayaran tidak diproses dua kali",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{pdfNote.ID}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !res.HasSufficientSignal || !res.Stats.VectorCacheHit || len(res.Evidence) == 0 {
		t.Fatalf("expected immediate semantic hit from pre-embedded PDF vector cache, got %+v", res)
	}
}

func TestRetrieve_QuietChatWritesDoNotDirtyKnowledgeIndex(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "dirty-gen.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	note, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b1"}, Content: []domain.DocNode{{Type: "text", Text: "WAL"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b2"}, Content: []domain.DocNode{{Type: "text", Text: "SQLite WAL allows concurrent readers during writes."}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}

	first, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "SQLite WAL",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	if err != nil || first.Stats.SyncedNotes != 1 {
		t.Fatalf("expected first retrieve to sync 1 note, got %+v err=%v", first.Stats, err)
	}
	seqBeforeChat := st.db.WriteSeq()

	// Creating AI conversations should use WithTxQuiet and NOT advance authoring WriteSeq.
	if _, err := st.CreateAIConversation(ctx, domain.CreateAIConversationRequest{
		Title: "Chat",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
	}); err != nil {
		t.Fatal(err)
	}
	if st.db.WriteSeq() != seqBeforeChat {
		t.Fatalf("expected AI conversation write not to advance authoring WriteSeq (%d -> %d)", seqBeforeChat, st.db.WriteSeq())
	}

	second, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "SQLite WAL",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	if err != nil || second.Stats.SyncedNotes != 0 || second.Stats.SyncMs != 0 {
		t.Fatalf("expected second retrieve to skip stale scan completely, got %+v err=%v", second.Stats, err)
	}

	// Updating the note MUST advance WriteSeq and trigger sync on next Retrieve.
	if _, err := st.UpdateNote(ctx, note.ID, domain.UpdateNoteRequest{
		ExpectedRevision: note.Revision,
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b1"}, Content: []domain.DocNode{{Type: "text", Text: "WAL Updated"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b2"}, Content: []domain.DocNode{{Type: "text", Text: "Checkpoint frames flush WAL back into main database."}}},
		),
	}); err != nil {
		t.Fatal(err)
	}
	third, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "Checkpoint frames",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	if err != nil || third.Stats.SyncedNotes != 1 || len(third.Evidence) == 0 {
		t.Fatalf("expected retrieve after UpdateNote to sync 1 note and find updated text, got %+v err=%v", third, err)
	}
}

func TestRetrieve_PDFTOCFastPathReturnsOnlyOverviewAndSkipsEmbedder(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "pdf-toc-fastpath.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	assetID := "asset-sql-book"
	pdfNote, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind: domain.NoteKindSource,
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "h1"}, Content: []domain.DocNode{{Type: "text", Text: "Learning SQL"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "p1"}, Content: []domain.DocNode{{Type: "text", Text: "Source /api/notes/x/assets/" + assetID}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutNoteAsset(ctx, pdfNote.ID, domain.StoredAsset{
		ID:       assetID,
		MimeType: "application/pdf",
		Data:     []byte("%PDF-1.4\nsql"),
	}); err != nil {
		t.Fatal(err)
	}
	pages := make([]domain.SourceTextPage, 0, 12)
	for p := 1; p <= 12; p++ {
		pages = append(pages, domain.SourceTextPage{Page: p, Text: "Detailed SQL chapter content on page."})
	}
	if _, err := st.PutNoteSourceText(ctx, pdfNote.ID, domain.PutSourceTextRequest{
		AssetID:   assetID,
		PageCount: 380,
		Pages:     pages,
		Outline: []domain.SourceTextOutlineItem{
			{Title: "Chapter 1. A Little Background", Page: 19, Level: 0},
			{Title: "Chapter 15. Metadata", Page: 273, Level: 0},
			{Title: "Chapter 16. Analytic Functions", Page: 291, Level: 0},
			{Title: "Appendix A. ER Diagram", Page: 345, Level: 0},
		},
	}); err != nil {
		t.Fatal(err)
	}

	emb := newFakeConceptEmbedder()
	st.SetEmbedder(emb)
	emb.calls.Store(0)

	res, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "apa aja daftar siisnya yang perlu di pahami",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{pdfNote.ID}},
		Limit: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Stats.RetrievalStrategy != "pdf_toc" {
		t.Fatalf("expected retrieval strategy pdf_toc, got %+v", res.Stats)
	}
	if len(res.Evidence) != 1 || res.Evidence[0].ElementID != "pdf_overview" {
		t.Fatalf("expected only pdf_overview chunk (1 passage), got %d chunks: %+v", len(res.Evidence), res.Evidence)
	}
	if !strings.Contains(res.Evidence[0].Content, "Chapter 15. Metadata") || !strings.Contains(res.Evidence[0].Content, "Appendix A. ER Diagram") {
		t.Fatalf("expected full TOC content including Chapter 15 and Appendix A, got:\n%s", res.Evidence[0].Content)
	}
	if got := emb.calls.Load(); got != 0 {
		t.Fatalf("expected 0 EmbedBatch calls on pdf_toc fast-path, got %d", got)
	}
}
