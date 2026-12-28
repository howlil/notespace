package store

import (
	"context"
	"encoding/json"
	"fmt"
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

func TestRetrieve_GraphExpansionRespectsScope(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "graph-rag.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	wsA, err := st.CreateWorkspace(ctx, "Board A")
	if err != nil {
		t.Fatal(err)
	}
	wsB, err := st.CreateWorkspace(ctx, "Board B")
	if err != nil {
		t.Fatal(err)
	}

	// Note B (in Board A) defines the token TTL policy without mentioning "AuthGatewayDesign".
	noteB, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b_pol_h"}, Content: []domain.DocNode{{Type: "text", Text: "Rotation Policy"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b_pol_p"}, Content: []domain.DocNode{{Type: "text", Text: "Refresh tokens rotate every 15 minutes with strict replay detection."}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	// Note C (in Board B — out of scope for Board A!) is also linked by Note A.
	noteC, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b_sec_h"}, Content: []domain.DocNode{{Type: "text", Text: "Private Board B Secret"}}},
			domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b_sec_p"}, Content: []domain.DocNode{{Type: "text", Text: "OutOfScopeLinkedSecret999"}}},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	// Note A (in Board A) links to both Note B and Note C.
	noteA, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: docV2FromBlocks(t,
			domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b_a_h"}, Content: []domain.DocNode{{Type: "text", Text: "AuthGatewayDesign"}}},
			domain.DocNode{
				Type:  "paragraph",
				Attrs: map[string]any{"blockId": "b_a_p"},
				Content: []domain.DocNode{
					{Type: "text", Text: "AuthGatewayDesign delegates token expiry to "},
					{Type: "text", Text: "Rotation Policy", Marks: []domain.DocMark{{Type: "link", Attrs: map[string]any{"href": "/cards/" + noteB.ID + "#b_pol_p"}}}},
					{Type: "text", Text: " and "},
					{Type: "text", Text: "Private Board B", Marks: []domain.DocMark{{Type: "link", Attrs: map[string]any{"href": "/cards/" + noteC.ID}}}},
				},
			},
		),
	})
	if err != nil {
		t.Fatal(err)
	}

	placeNoteOnWorkspace(t, st, wsA.ID, noteA.ID, "el-a")
	placeNoteOnWorkspace(t, st, wsA.ID, noteB.ID, "el-b")
	placeNoteOnWorkspace(t, st, wsB.ID, noteC.ID, "el-c")

	// Querying AuthGatewayDesign inside Board A must pull Note A + linked in-scope Note B,
	// and MUST NOT leak out-of-scope linked Note C!
	res, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "AuthGatewayDesign",
		Scope: domain.RetrievalScope{Mode: domain.ScopeWhiteboard, WorkspaceID: wsA.ID},
		Limit: 8,
	})
	if err != nil {
		t.Fatal(err)
	}
	var foundA, foundB, leakedC bool
	for _, ev := range res.Evidence {
		switch ev.NoteID {
		case noteA.ID:
			foundA = true
		case noteB.ID:
			foundB = true
		case noteC.ID:
			leakedC = true
		}
	}
	if !foundA || !foundB {
		t.Fatalf("expected 1-hop graph expansion to include both noteA and in-scope noteB, got %+v", res.Evidence)
	}
	if leakedC {
		t.Fatalf("OUT-OF-SCOPE LEAK: linked noteC from Board B appeared in Board A retrieval: %+v", res.Evidence)
	}
}

func TestRetrieve_WhiteboardAndGlobalMapManifest_HolisticOrientation(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "board-map-manifest.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	hub, err := st.CreateWorkspace(ctx, "QA Showcase — Knowledge Hub")
	if err != nil {
		t.Fatal(err)
	}
	subBoard, err := st.CreateWorkspace(ctx, "Sub-board: Architecture")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.MoveWorkspaceParent(ctx, subBoard.ID, &hub.ID, domain.OptionalString{}); err != nil {
		t.Fatal(err)
	}

	// Create enough large cards so the whiteboard exceeds direct_scope (>16k chars)
	// and exercises the L1 Whiteboard Manifest + outline_scope fallback.
	var firstCardID string
	for i := 0; i < 6; i++ {
		bigBody := strings.Repeat("Stress test block content for editor rendering verification. ", 60)
		note, nErr := st.CreateNote(ctx, domain.CreateNoteRequest{
			Document: docV2FromBlocks(t,
				domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "h1"}, Content: []domain.DocNode{{Type: "text", Text: "Stress Card " + string(rune('A'+i))}}},
				domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "p1"}, Content: []domain.DocNode{{Type: "text", Text: bigBody}}},
			),
		})
		if nErr != nil {
			t.Fatal(nErr)
		}
		if i == 0 {
			firstCardID = note.ID
		}
		placeNoteOnWorkspace(t, st, hub.ID, note.ID, "el-card-"+string(rune('a'+i)))
	}

	// Add a Section frame geometrically enclosing el-card-a and an unlabeled arrow onto the existing canvas.
	canvasCur, err := st.GetCanvasState(ctx, hub.ID)
	if err != nil {
		t.Fatal(err)
	}
	var scene map[string]any
	if err := json.Unmarshal(canvasCur.Canvas.Data, &scene); err != nil {
		t.Fatal(err)
	}
	elems, _ := scene["elements"].([]any)
	elems = append(elems,
		map[string]any{"id": "sec-1", "type": "frame", "name": "Section 2: Editor Stress", "x": 0, "y": 0, "width": 600, "height": 500, "isDeleted": false},
		map[string]any{"id": "arr-unlabeled", "type": "arrow", "isDeleted": false, "startBinding": map[string]any{"elementId": "el-card-a"}, "endBinding": map[string]any{"elementId": "el-card-b"}},
	)
	scene["elements"] = elems
	rawScene, _ := json.Marshal(scene)
	if _, err := st.UpdateCanvas(ctx, hub.ID, domain.CanvasUpdate{
		Version: canvasCur.Version,
		Canvas:  domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: rawScene},
	}); err != nil {
		t.Fatal(err)
	}
	_ = firstCardID

	// 1. Exact user query from screenshot: "jelaskan saya ini apa ya" on large Whiteboard (Hybrid scope).
	wbRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "jelaskan saya ini apa ya",
		Scope: domain.RetrievalScope{Mode: domain.ScopeHybrid, WorkspaceID: hub.ID},
		Limit: 8,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !wbRes.HasSufficientSignal || len(wbRes.Evidence) == 0 {
		t.Fatalf("expected holistic whiteboard overview evidence for 'jelaskan saya ini apa ya', got %+v", wbRes)
	}
	if wbRes.Evidence[0].ElementID != "board_overview" {
		t.Fatalf("expected L1 board_overview chunk first, got %+v", wbRes.Evidence[0])
	}
	overviewText := wbRes.Evidence[0].Content
	for _, want := range []string{"QA Showcase — Knowledge Hub", "Sub-board: Architecture", "Section 2: Editor Stress", "Stress Card A"} {
		if !strings.Contains(overviewText, want) {
			t.Fatalf("board_overview missing %q:\n%s", want, overviewText)
		}
	}

	// 2. Global /map orientation query ("peta workspace saya isinya apa saja?") returns L0 Global Map overview.
	mapRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "peta workspace saya isinya apa saja?",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
		Limit: 8,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !mapRes.HasSufficientSignal || len(mapRes.Evidence) == 0 || mapRes.Evidence[0].ElementID != "map_overview" {
		t.Fatalf("expected L0 map_overview first on global map holistic query, got %+v", mapRes)
	}
	if !strings.Contains(mapRes.Evidence[0].Content, "QA Showcase — Knowledge Hub") || !strings.Contains(mapRes.Evidence[0].Content, "Sub-board: Architecture") {
		t.Fatalf("map_overview missing hierarchy:\n%s", mapRes.Evidence[0].Content)
	}
}

func TestRetrieve_PDFBookHolisticActivePageRescueAndUnindexed(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "pdf-rag.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ws, err := st.CreateWorkspace(ctx, "Java Study")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutAsset(ctx, domain.StoredAsset{
		ID: "sb-pdf", WorkspaceID: ws.ID, MimeType: "application/pdf", Data: []byte("%PDF-1.7\nspring-boot\n"),
	}); err != nil {
		t.Fatal(err)
	}
	book, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Spring Boot: Up and Running\n[spring-boot.pdf](/api/workspaces/" + ws.ID + "/assets/sb-pdf)"),
	})
	if err != nil {
		t.Fatal(err)
	}

	// Build a 30-page PDF book (> DirectScopeMaxChunks=20) with 6 chapters in its embedded outline.
	outline := []domain.SourceTextOutlineItem{
		{Title: "Chapter 1. Spring Boot in a Nutshell", Page: 1, Level: 0},
		{Title: "Chapter 2. Choosing Your Tools", Page: 6, Level: 0},
		{Title: "Chapter 3. Creating Your First REST API", Page: 11, Level: 0},
		{Title: "Chapter 4. Database Access with Spring Data", Page: 16, Level: 0},
		{Title: "Chapter 5. Securing Your Spring Boot Application", Page: 21, Level: 0},
		{Title: "Chapter 6. Deploying to Production", Page: 26, Level: 0},
	}
	pages := make([]domain.SourceTextPage, 0, 30)
	for p := 1; p <= 30; p++ {
		pages = append(pages, domain.SourceTextPage{
			Page: p,
			Text: fmt.Sprintf("Page %d technical guide on Spring Boot architecture, beans, autoconfiguration, and cloud native patterns.", p),
		})
	}
	pages[20].Text = "Chapter 5 introduces Spring Security filter chains, HTTP Firewall, OAuth2, and OpenID Connect."

	putStatus, err := st.PutNoteSourceText(ctx, book.ID, domain.PutSourceTextRequest{
		AssetID:   "sb-pdf",
		PageCount: 30,
		Pages:     pages,
		Outline:   outline,
	})
	if err != nil || !putStatus.HasPages || !putStatus.HasOutline {
		t.Fatalf("PutNoteSourceText = %+v err=%v", putStatus, err)
	}

	// 1. Exact user prompt (Indonesian + typos) on a large English PDF book -> outline_scope with TOC + chapter sampling!
	holisticRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "ringaksin gw masing masing chapetr di buku ini",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{book.ID}, ActivePage: 21},
		Limit: 8,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !holisticRes.HasSufficientSignal || holisticRes.Stats.RetrievalStrategy != "outline_scope" {
		t.Fatalf("expected outline_scope with sufficient signal, got strategy=%q sufficient=%v len=%d",
			holisticRes.Stats.RetrievalStrategy, holisticRes.HasSufficientSignal, len(holisticRes.Evidence))
	}
	if len(holisticRes.Evidence) < 5 || holisticRes.Evidence[0].ElementID != "pdf_overview" {
		t.Fatalf("expected pdf_overview + sampled chapters, got %d chunks, first=%+v", len(holisticRes.Evidence), holisticRes.Evidence[0])
	}
	if !strings.Contains(holisticRes.Evidence[0].Content, "Chapter 6. Deploying to Production (p.26)") {
		t.Fatalf("expected full TOC in pdf_overview:\n%s", holisticRes.Evidence[0].Content)
	}

	// 2. Active-page question ("jelaskan halaman ini") reads page 21 window directly.
	activeRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "jelaskan halaman ini dong",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{book.ID}, ActivePage: 21},
		Limit: 6,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !activeRes.HasSufficientSignal || activeRes.Stats.RetrievalStrategy != "active_page" {
		t.Fatalf("expected active_page retrieval, got strategy=%q sufficient=%v", activeRes.Stats.RetrievalStrategy, activeRes.HasSufficientSignal)
	}
	if len(activeRes.Evidence) == 0 || activeRes.Evidence[0].PageNumber != 21 || !strings.Contains(activeRes.Evidence[0].Content, "Spring Security") {
		t.Fatalf("expected page 21 content first, got %+v", activeRes.Evidence)
	}

	// 3. Cross-language non-holistic query (zero lexical overlap with English book) triggers pdf_outline_rescue.
	rescueRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "gimana cara mengerahkan aplikasi ke produksi?",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{book.ID}, ActivePage: 21},
		Limit: 6,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !rescueRes.HasSufficientSignal || rescueRes.Stats.RetrievalStrategy != "pdf_outline_rescue" {
		t.Fatalf("expected pdf_outline_rescue, got strategy=%q sufficient=%v", rescueRes.Stats.RetrievalStrategy, rescueRes.HasSufficientSignal)
	}
	if len(rescueRes.Evidence) == 0 || rescueRes.Evidence[0].ElementID != "pdf_overview" {
		t.Fatalf("expected pdf_overview first in rescue evidence, got %+v", rescueRes.Evidence)
	}

	// 4. Unindexed PDF source card cleanly diagnoses pdf_not_indexed instead of generic 0 matches.
	if _, err := st.PutAsset(ctx, domain.StoredAsset{
		ID: "unindexed-pdf", WorkspaceID: ws.ID, MimeType: "application/pdf", Data: []byte("%PDF-1.7\nraw\n"),
	}); err != nil {
		t.Fatal(err)
	}
	unindexed, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Clean Architecture\n[clean.pdf](/api/workspaces/" + ws.ID + "/assets/unindexed-pdf)"),
	})
	if err != nil {
		t.Fatal(err)
	}
	unindexedRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "ringkas buku ini",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{unindexed.ID}},
		Limit: 6,
	})
	if err != nil {
		t.Fatal(err)
	}
	if unindexedRes.HasSufficientSignal || unindexedRes.Stats.RetrievalStrategy != "pdf_not_indexed" {
		t.Fatalf("expected pdf_not_indexed diagnosis, got strategy=%q sufficient=%v len=%d",
			unindexedRes.Stats.RetrievalStrategy, unindexedRes.HasSufficientSignal, len(unindexedRes.Evidence))
	}

	// 5. Backup/restore preserves HasOutline cleanly.
	backup, err := st.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := Open(ctx, filepath.Join(t.TempDir(), "pdf-rag-restored.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	if err := restored.RestoreBackupArchive(ctx, backup); err != nil {
		t.Fatal(err)
	}
	restoredStatus, err := restored.GetNoteSourceText(ctx, book.ID)
	if err != nil || !restoredStatus.HasOutline || !restoredStatus.HasPages {
		t.Fatalf("expected restored HasOutline=true HasPages=true, got %+v err=%v", restoredStatus, err)
	}
}
