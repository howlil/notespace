package store

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func docV2FromBlocks(t *testing.T, blocks ...domain.DocNode) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(domain.DocV2{
		Type:    "doc",
		Version: domain.DocV2Version,
		Content: blocks,
	})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func placeNoteOnWorkspace(t *testing.T, st *Store, wsID, noteID, elemID string) {
	t.Helper()
	ctx := context.Background()
	canvas, err := st.GetCanvasState(ctx, wsID)
	if err != nil {
		t.Fatal(err)
	}
	var scene map[string]any
	if err := json.Unmarshal(canvas.Canvas.Data, &scene); err != nil {
		t.Fatal(err)
	}
	elems, _ := scene["elements"].([]any)
	elems = append(elems, map[string]any{
		"id":        elemID,
		"type":      "rectangle",
		"x":         100,
		"y":         100,
		"width":     240,
		"height":    160,
		"isDeleted": false,
		"customData": map[string]any{
			"notespaceNote": map[string]any{
				"noteId":     noteID,
				"instanceId": "inst-" + elemID,
			},
		},
	})
	scene["elements"] = elems
	rawData, err := json.Marshal(scene)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpdateCanvas(ctx, wsID, domain.CanvasUpdate{
		Version: canvas.Version,
		Canvas:  domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: rawData},
	}); err != nil {
		t.Fatal(err)
	}
}

func TestRetrieve_BilingualNaturalQueryAndBlockCitations(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "knowledge.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	note, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "h_pay"}, Content: []domain.DocNode{{Type: "text", Text: "Payment API Reliability"}}},
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 2, "blockId": "h_idem"}, Content: []domain.DocNode{{Type: "text", Text: "Idempotency"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b_idem"}, Content: []domain.DocNode{{Type: "text", Text: "Payment API memakai Idempotency-Key dengan unique constraint di database saat client melakukan retry agar transaksi tidak diproses dua kali."}}},
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 2, "blockId": "h_other"}, Content: []domain.DocNode{{Type: "text", Text: "Logging"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b_log"}, Content: []domain.DocNode{{Type: "text", Text: "Structured JSON logs disimpan ke central collector."}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}

	// Natural Indonesian question where old AND-only search returns 0 results.
	oldHits, err := st.Search(ctx, "Gimana cara Payment API mencegah transaksi ganda saat retry?")
	if err != nil {
		t.Fatal(err)
	}
	if len(oldHits) != 0 {
		t.Fatalf("expected legacy AND search to miss natural query, got %d hits", len(oldHits))
	}

	res, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "Gimana cara Payment API mencegah transaksi ganda saat retry?",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
		Limit: 8,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !res.HasSufficientSignal || len(res.Evidence) == 0 {
		t.Fatalf("expected relevant evidence, got %+v", res)
	}
	top := res.Evidence[0]
	if top.EvidenceID != "E1" || top.NoteID != note.ID {
		t.Fatalf("unexpected top evidence: %+v", top)
	}
	if top.SourceRevision != note.Revision {
		t.Fatalf("expected sourceRevision=%d, got %d", note.Revision, top.SourceRevision)
	}
	foundBlock := false
	for _, bid := range top.BlockIDs {
		if bid == "b_idem" {
			foundBlock = true
		}
	}
	if !foundBlock {
		t.Fatalf("expected blockId b_idem in top evidence, got %v", top.BlockIDs)
	}
}

func TestRetrieve_StrictScopeIsolation_ZeroOutOfScope(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "scope.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	wsA, err := st.CreateWorkspace(ctx, "Board Alpha")
	if err != nil {
		t.Fatal(err)
	}
	wsChild, err := st.CreateWorkspace(ctx, "Sub-Board Alpha")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.MoveWorkspaceParent(ctx, wsChild.ID, &wsA.ID, domain.OptionalString{}); err != nil {
		t.Fatal(err)
	}
	wsB, err := st.CreateWorkspace(ctx, "Board Beta")
	if err != nil {
		t.Fatal(err)
	}

	noteA, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "bA"}, Content: []domain.DocNode{{Type: "text", Text: "AlphaBoardToken Kafka consumer group design"}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	noteChild, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "bChild"}, Content: []domain.DocNode{{Type: "text", Text: "SubWorkspaceSecretToken Kafka partition rebalancing"}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	noteB, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "bB"}, Content: []domain.DocNode{{Type: "text", Text: "BetaBoardSecretToken Kafka dead letter queue"}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}

	placeNoteOnWorkspace(t, st, wsA.ID, noteA.ID, "el-a")
	placeNoteOnWorkspace(t, st, wsChild.ID, noteChild.ID, "el-child")
	placeNoteOnWorkspace(t, st, wsB.ID, noteB.ID, "el-b")

	// Whiteboard(wsA) must NOT leak child sub-workspace or wsB cards.
	wbRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "Kafka",
		Scope: domain.RetrievalScope{Mode: domain.ScopeWhiteboard, WorkspaceID: wsA.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(wbRes.Evidence) != 1 || wbRes.Evidence[0].NoteID != noteA.ID {
		t.Fatalf("whiteboard scope leaked or missed: %+v", wbRes.Evidence)
	}

	// Querying exclusively for BetaBoardSecretToken inside wsA must return 0 results.
	leakRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "BetaBoardSecretToken SubWorkspaceSecretToken",
		Scope: domain.RetrievalScope{Mode: domain.ScopeWhiteboard, WorkspaceID: wsA.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(leakRes.Evidence) != 0 {
		t.Fatalf("expected 0 out-of-scope chunks in whiteboard, got %+v", leakRes.Evidence)
	}

	// Selected([noteB]) must return ONLY noteB.
	selRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "Kafka",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{noteB.ID}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(selRes.Evidence) != 1 || selRes.Evidence[0].NoteID != noteB.ID {
		t.Fatalf("selected scope leaked or missed: %+v", selRes.Evidence)
	}

	// General mode returns 0 library chunks.
	genRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "Kafka",
		Scope: domain.RetrievalScope{Mode: domain.ScopeGeneral},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(genRes.Evidence) != 0 {
		t.Fatalf("general mode must not retrieve library chunks, got %+v", genRes.Evidence)
	}
}

func TestRetrieve_PerPagePDFCitationAndBackupRoundTrip(t *testing.T) {
	ctx := context.Background()
	from, err := Open(ctx, filepath.Join(t.TempDir(), "pdf-from.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer from.Close()

	ws, err := from.CreateWorkspace(ctx, "Systems")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := from.PutAsset(ctx, domain.StoredAsset{
		ID: "ddia-pdf", WorkspaceID: ws.ID, MimeType: "application/pdf", Data: []byte("%PDF-1.7\nddia\n"),
	}); err != nil {
		t.Fatal(err)
	}
	src, err := from.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# DDIA\n[ddia.pdf](/api/workspaces/" + ws.ID + "/assets/ddia-pdf)"),
	})
	if err != nil {
		t.Fatal(err)
	}
	placeNoteOnWorkspace(t, from, ws.ID, src.ID, "el-src")

	putRes, err := from.PutNoteSourceText(ctx, src.ID, domain.PutSourceTextRequest{
		AssetID:   "ddia-pdf",
		PageCount: 240,
		Text:      "Intro\n\nSerializable snapshot isolation prevents write skew.",
		Pages: []domain.SourceTextPage{
			{Page: 1, Text: "Intro"},
			{Page: 235, Text: "Serializable snapshot isolation prevents write skew."},
		},
	})
	if err != nil || !putRes.HasPages {
		t.Fatalf("PutNoteSourceText = %+v err=%v", putRes, err)
	}

	res, err := from.Retrieve(ctx, domain.RetrieveRequest{
		Query: "write skew serializable snapshot isolation",
		Scope: domain.RetrievalScope{Mode: domain.ScopeWhiteboard, WorkspaceID: ws.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Evidence) == 0 || res.Evidence[0].SourceKind != domain.ChunkKindSourcePDF || res.Evidence[0].PageNumber != 235 {
		t.Fatalf("expected source_pdf page 235, got %+v", res.Evidence)
	}

	// Verify per-page boundaries survive portable backup/restore and rebuild cleanly.
	backup, err := from.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}
	to, err := Open(ctx, filepath.Join(t.TempDir(), "pdf-to.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer to.Close()
	if err := to.RestoreBackupArchive(ctx, backup); err != nil {
		t.Fatal(err)
	}
	restoredStatus, err := to.GetNoteSourceText(ctx, src.ID)
	if err != nil || !restoredStatus.HasPages || !restoredStatus.Current {
		t.Fatalf("restored source text status = %+v err=%v", restoredStatus, err)
	}
	restoredRes, err := to.Retrieve(ctx, domain.RetrieveRequest{
		Query: "write skew",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(restoredRes.Evidence) == 0 || restoredRes.Evidence[0].PageNumber != 235 {
		t.Fatalf("expected restored page 235 chunk, got %+v", restoredRes.Evidence)
	}
}

func TestRetrieve_IncrementalHashReuseAndZeroStaleAfterEditOrTrash(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "freshness.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	note, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "h1"}, Content: []domain.DocNode{{Type: "text", Text: "Architecture"}}},
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 2, "blockId": "h2a"}, Content: []domain.DocNode{{Type: "text", Text: "Section Stable"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b_stable"}, Content: []domain.DocNode{{Type: "text", Text: "StableQuantumToken remains untouched across edits."}}},
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 2, "blockId": "h2b"}, Content: []domain.DocNode{{Type: "text", Text: "Section Mutable"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b_mut"}, Content: []domain.DocNode{{Type: "text", Text: "OldObsoleteToken before revision update."}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}

	firstStable, err := st.Retrieve(ctx, domain.RetrieveRequest{Query: "StableQuantumToken"})
	if err != nil || len(firstStable.Evidence) != 1 {
		t.Fatalf("first stable retrieve = %+v err=%v", firstStable, err)
	}
	originalStableChunkID := firstStable.Evidence[0].ChunkID

	// Edit ONLY the mutable paragraph.
	updated, err := st.UpdateNote(ctx, note.ID, domain.UpdateNoteRequest{
		ExpectedRevision: note.Revision,
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "h1"}, Content: []domain.DocNode{{Type: "text", Text: "Architecture"}}},
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 2, "blockId": "h2a"}, Content: []domain.DocNode{{Type: "text", Text: "Section Stable"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b_stable"}, Content: []domain.DocNode{{Type: "text", Text: "StableQuantumToken remains untouched across edits."}}},
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 2, "blockId": "h2b"}, Content: []domain.DocNode{{Type: "text", Text: "Section Mutable"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b_mut"}, Content: []domain.DocNode{{Type: "text", Text: "FreshUpdatedToken after revision update."}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}

	// Unchanged section chunk MUST keep its exact ChunkID (hash reuse) with updated sourceRevision.
	secondStable, err := st.Retrieve(ctx, domain.RetrieveRequest{Query: "StableQuantumToken"})
	if err != nil || len(secondStable.Evidence) != 1 {
		t.Fatalf("second stable retrieve = %+v err=%v", secondStable, err)
	}
	if secondStable.Evidence[0].ChunkID != originalStableChunkID {
		t.Fatalf("expected unchanged chunk ID %q to be reused, got %q", originalStableChunkID, secondStable.Evidence[0].ChunkID)
	}
	if secondStable.Evidence[0].SourceRevision != updated.Revision {
		t.Fatalf("expected updated sourceRevision=%d, got %d", updated.Revision, secondStable.Evidence[0].SourceRevision)
	}

	// Old deleted text MUST return 0 stale results.
	staleRes, err := st.Retrieve(ctx, domain.RetrieveRequest{Query: "OldObsoleteToken"})
	if err != nil {
		t.Fatal(err)
	}
	if len(staleRes.Evidence) != 0 {
		t.Fatalf("expected 0 stale chunks for OldObsoleteToken, got %+v", staleRes.Evidence)
	}

	// New text MUST be retrievable immediately.
	freshRes, err := st.Retrieve(ctx, domain.RetrieveRequest{Query: "FreshUpdatedToken"})
	if err != nil || len(freshRes.Evidence) != 1 || !strings.Contains(freshRes.Evidence[0].Content, "FreshUpdatedToken") {
		t.Fatalf("expected FreshUpdatedToken chunk, got %+v err=%v", freshRes, err)
	}

	// Trashing the note MUST exclude it immediately (0% trashed evidence).
	if err := st.TrashNote(ctx, note.ID); err != nil {
		t.Fatal(err)
	}
	afterTrash, err := st.Retrieve(ctx, domain.RetrieveRequest{Query: "StableQuantumToken FreshUpdatedToken"})
	if err != nil {
		t.Fatal(err)
	}
	if len(afterTrash.Evidence) != 0 {
		t.Fatalf("expected 0 chunks after trashing note, got %+v", afterTrash.Evidence)
	}
}
