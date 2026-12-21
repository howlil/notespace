package domain

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestBuildRetrievalFTSQueries_BilingualAndTechnical(t *testing.T) {
	strict, relaxed, terms := BuildRetrievalFTSQueries("Gimana cara Payment API mencegah transaksi ganda saat retry?")
	if strict == "" || relaxed == "" {
		t.Fatalf("expected non-empty FTS queries, got strict=%q relaxed=%q", strict, relaxed)
	}
	for _, want := range []string{"payment", "api", "mencegah", "transaksi", "ganda", "retry"} {
		found := false
		for _, got := range terms {
			if got == want {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("expected term %q in %v", want, terms)
		}
	}
	for _, stop := range []string{"gimana", "cara", "saat"} {
		for _, got := range terms {
			if got == stop {
				t.Fatalf("expected stopword %q to be filtered out from %v", stop, terms)
			}
		}
	}

	_, _, techTerms := BuildRetrievalFTSQueries("@Transactional HTTP 409 Idempotency-Key")
	for _, want := range []string{"transactional", "http", "409", "idempotency", "key"} {
		found := false
		for _, got := range techTerms {
			if got == want {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("expected technical term %q in %v", want, techTerms)
		}
	}
}

func TestValidateRetrieveRequest(t *testing.T) {
	req, err := ValidateRetrieveRequest(RetrieveRequest{Query: "  idempotency  "})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if req.Scope.Mode != ScopeLibrary || req.Limit != DefaultRetrieveLimit || req.Query != "idempotency" {
		t.Fatalf("unexpected normalized req: %+v", req)
	}

	if _, err := ValidateRetrieveRequest(RetrieveRequest{Query: "   "}); err == nil {
		t.Fatalf("expected empty query error")
	}
	if _, err := ValidateRetrieveRequest(RetrieveRequest{Query: "ok", Scope: RetrievalScope{Mode: ScopeWhiteboard}}); err == nil {
		t.Fatalf("expected missing workspaceId error for whiteboard scope")
	}
	if _, err := ValidateRetrieveRequest(RetrieveRequest{Query: "ok", Scope: RetrievalScope{Mode: ScopeSelected}}); err == nil {
		t.Fatalf("expected missing noteIds error for selected scope")
	}
	sel, err := ValidateRetrieveRequest(RetrieveRequest{
		Query: "ok",
		Scope: RetrievalScope{Mode: ScopeSelected, NoteIDs: []string{"n1", "n1", "n2"}},
		Limit: 99,
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(sel.Scope.NoteIDs) != 2 || sel.Limit != MaxRetrieveLimit {
		t.Fatalf("expected deduped noteIds and clamped limit, got %+v", sel)
	}
}

func TestChunkNoteDocument_MultiHeadingAndCodeAndTable(t *testing.T) {
	longCode := strings.Repeat("func handleRetry(key string) error { return nil }\n", 15)
	doc := DocV2{
		Type:    "doc",
		Version: 2,
		Content: []DocNode{
			{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b1"}, Content: []DocNode{{Type: "text", Text: "Distributed Transaction"}}},
			{Type: "heading", Attrs: map[string]any{"level": 2, "blockId": "b2"}, Content: []DocNode{{Type: "text", Text: "Saga Pattern"}}},
			{Type: "paragraph", Attrs: map[string]any{"blockId": "b3"}, Content: []DocNode{{Type: "text", Text: "Saga coordinates local transactions via compensating actions."}}},
			{Type: "codeBlock", Attrs: map[string]any{"blockId": "b4", "language": "go"}, Content: []DocNode{{Type: "text", Text: longCode}}},
			{Type: "heading", Attrs: map[string]any{"level": 2, "blockId": "b5"}, Content: []DocNode{{Type: "text", Text: "Outbox Pattern"}}},
			{Type: "paragraph", Attrs: map[string]any{"blockId": "b6"}, Content: []DocNode{{Type: "text", Text: "Outbox guarantees reliable event publication with local DB commits."}}},
		},
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	note := Note{ID: "note_tx", Kind: NoteKindNote, Revision: 4, Document: raw}
	chunks := ChunkNoteDocument(note, "", []Tag{{ID: "t1", Name: "backend"}}, "")
	if len(chunks) < 3 {
		t.Fatalf("expected at least 3 structured chunks, got %d: %+v", len(chunks), chunks)
	}

	var foundSaga, foundCode, foundOutbox bool
	for _, c := range chunks {
		if c.ID == "" || c.ContentHash == "" {
			t.Fatalf("missing ID or hash on chunk: %+v", c)
		}
		if strings.Contains(c.Content, "compensating actions") {
			foundSaga = true
			if len(c.HeadingPath) < 2 || c.HeadingPath[len(c.HeadingPath)-1] != "Saga Pattern" {
				t.Fatalf("unexpected Saga headingPath: %v", c.HeadingPath)
			}
			if !containsString(c.BlockIDs, "b3") {
				t.Fatalf("expected blockId b3 in %v", c.BlockIDs)
			}
		}
		if strings.Contains(c.Content, "handleRetry") {
			foundCode = true
			if !containsString(c.BlockIDs, "b4") {
				t.Fatalf("expected blockId b4 for code chunk, got %v", c.BlockIDs)
			}
		}
		if strings.Contains(c.Content, "reliable event publication") {
			foundOutbox = true
			if len(c.HeadingPath) < 2 || c.HeadingPath[len(c.HeadingPath)-1] != "Outbox Pattern" {
				t.Fatalf("unexpected Outbox headingPath: %v", c.HeadingPath)
			}
			if !containsString(c.BlockIDs, "b6") {
				t.Fatalf("expected blockId b6 in %v", c.BlockIDs)
			}
		}
	}
	if !foundSaga || !foundCode || !foundOutbox {
		t.Fatalf("missing expected chunks: saga=%v code=%v outbox=%v", foundSaga, foundCode, foundOutbox)
	}
}

func TestChunkSourcePDF_PreservesPageNumbersAndLegacyFallback(t *testing.T) {
	perPage := ChunkSourcePDF("n_pdf", "DDIA", 2, "abc123", []SourceTextPage{
		{Page: 12, Text: "Idempotency allows safe retries."},
		{Page: 235, Text: "Two-phase commit requires a coordinator."},
	}, "ignored flat")
	if len(perPage) != 2 {
		t.Fatalf("expected 2 page chunks, got %d", len(perPage))
	}
	if perPage[0].PageNumber != 12 || perPage[1].PageNumber != 235 {
		t.Fatalf("expected page numbers 12 and 235, got %d and %d", perPage[0].PageNumber, perPage[1].PageNumber)
	}

	legacy := ChunkSourcePDF("n_pdf", "DDIA", 2, "abc123", nil, "Legacy extracted PDF text without page numbers.")
	if len(legacy) != 1 || legacy[0].PageNumber != 0 {
		t.Fatalf("expected 1 legacy chunk with page 0, got %+v", legacy)
	}
}

func TestChunkCanvasScene_MindmapAndConnections(t *testing.T) {
	canvasJSON := `{
		"data": {
			"elements": [
				{"id": "f1", "type": "frame", "name": "Payment Flow", "isDeleted": false},
				{"id": "t1", "type": "text", "text": "Retry with exponential backoff", "frameId": "f1", "isDeleted": false},
				{"id": "nA", "type": "rectangle", "isDeleted": false, "customData": {"notespaceNote": {"noteId": "cardA"}}},
				{"id": "nB", "type": "rectangle", "isDeleted": false, "customData": {"notespaceNote": {"noteId": "cardB"}}},
				{"id": "arr1", "type": "arrow", "isDeleted": false, "startBinding": {"elementId": "nA"}, "endBinding": {"elementId": "nB"}, "customData": {"notespaceConnection": {"label": "enforces"}}}
			],
			"notespaceMindmaps": [
				{
					"id": "mm1",
					"nodes": [
						{"id": "r1", "parentId": "", "text": "Reliability"},
						{"id": "c1", "parentId": "r1", "text": "Idempotency"},
						{"id": "c2", "parentId": "c1", "text": "Unique Constraint"}
					]
				}
			]
		}
	}`
	chunks := ChunkCanvasScene("ws1", "Architecture", 3, canvasJSON, map[string]string{
		"cardA": "Payment API",
		"cardB": "Idempotency",
	})
	var foundFramed, foundConn, foundMindmap bool
	for _, c := range chunks {
		switch c.SourceKind {
		case ChunkKindCanvasText:
			if strings.Contains(c.Content, "exponential backoff") && containsString(c.HeadingPath, "Payment Flow") {
				foundFramed = true
			}
		case ChunkKindConnection:
			if strings.Contains(c.Content, "Payment API") && strings.Contains(c.Content, "enforces") && strings.Contains(c.Content, "Idempotency") {
				foundConn = true
			}
		case ChunkKindMindmap:
			if strings.Contains(c.Content, "Reliability > Idempotency") && strings.Contains(c.Content, "Unique Constraint") {
				foundMindmap = true
			}
		}
	}
	if !foundFramed || !foundConn || !foundMindmap {
		t.Fatalf("expected framed=%v conn=%v mindmap=%v; chunks=%+v", foundFramed, foundConn, foundMindmap, chunks)
	}
}

func containsString(slice []string, target string) bool {
	for _, s := range slice {
		if s == target {
			return true
		}
	}
	return false
}
