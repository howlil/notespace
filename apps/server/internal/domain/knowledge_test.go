package domain

import (
	"encoding/json"
	"strconv"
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

func TestChunkNoteDocument_MetadataOnAllChunksAndBlockOverlap(t *testing.T) {
	p1 := strings.Repeat("Alpha retry payment protocol sentence. ", 35) + "UNIQUE_BOUNDARY_MARKER_XYZ."
	p2 := strings.Repeat("Beta settlement ledger paragraph. ", 35)
	doc := DocV2{
		Type:    "doc",
		Version: 2,
		Content: []DocNode{
			{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "h1"}, Content: []DocNode{{Type: "text", Text: "Payments Spec"}}},
			{Type: "paragraph", Attrs: map[string]any{"blockId": "b1"}, Content: []DocNode{{Type: "text", Text: p1}}},
			{Type: "paragraph", Attrs: map[string]any{"blockId": "b2"}, Content: []DocNode{{Type: "text", Text: p2}}},
		},
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	chunks := ChunkNoteDocument(Note{ID: "n_long", Kind: NoteKindNote, Revision: 1, Document: raw}, "", []Tag{{ID: "t1", Name: "payments"}}, "Status: Deprecated")
	if len(chunks) < 2 {
		t.Fatalf("expected >= 2 chunks, got %d", len(chunks))
	}
	for i, c := range chunks {
		if !strings.Contains(c.Content, "payments") || !strings.Contains(c.Content, "Deprecated") {
			t.Fatalf("chunk[%d] missing tag/property metadata: %q", i, c.Content)
		}
	}
	if !strings.Contains(chunks[1].Content, "UNIQUE_BOUNDARY_MARKER_XYZ") {
		t.Fatalf("expected second chunk in same heading section to carry boundary overlap from first chunk, got: %q", chunks[1].Content)
	}
}

func TestChunkSourcePDF_ConsecutivePageOverlap(t *testing.T) {
	chunks := ChunkSourcePDF("n_pdf2", "Spec", 1, "sha1", []SourceTextPage{
		{Page: 4, Text: "Configuration ends with CROSS_PAGE_ANCHOR_99."},
		{Page: 5, Text: "Therefore the retry limit is 3 attempts."},
	}, "")
	if len(chunks) != 2 {
		t.Fatalf("expected 2 chunks, got %d", len(chunks))
	}
	if chunks[1].PageNumber != 5 || !strings.Contains(chunks[1].Content, "CROSS_PAGE_ANCHOR_99") {
		t.Fatalf("expected page 5 chunk to include cross-page overlap from page 4: %+v", chunks[1])
	}
}

func TestComputeTermCoverage_TokenBoundary(t *testing.T) {
	overall, _ := ComputeTermCoverage("Sidebar Good", "", "This main build is valid and orderly.", []string{"go", "ai", "db", "id", "ui"})
	if overall != 0 {
		t.Fatalf("expected 0 coverage for short terms inside unrelated words, got %.2f", overall)
	}
	overall2, header2 := ComputeTermCoverage("Go AI Service", "", "Uses SQLite db with idempotent retries.", []string{"go", "ai", "idempot"})
	if overall2 != 1.0 || header2 < 0.6 {
		t.Fatalf("expected exact/prefix token matches to succeed, got overall=%.2f header=%.2f", overall2, header2)
	}
}

func TestBuildGroundedPromptWithOptions_StripsHistoryLabelsAndIncludesIMG(t *testing.T) {
	att := AttachmentEvidenceChunks([]AIAttachmentInput{{Label: "Whiteboard Diagram", MimeType: "image/png", DataBase64: "x"}})
	history := []AIMessage{
		{Role: AIMessageRoleUser, ContentText: "Apa itu WAL?"},
		{Role: AIMessageRoleAssistant, ContentText: "SQLite memakai WAL mode [E1][E2]."},
	}
	prompt := BuildGroundedPromptWithOptions("Jelaskan diagram ini", RetrievalScope{Mode: ScopeLibrary}, att, history, GroundedPromptOptions{BudgetChars: 16000})
	if strings.Contains(prompt, "WAL mode [E1]") {
		t.Fatalf("expected prior [E#] labels stripped from history:\n%s", prompt)
	}
	if !strings.Contains(prompt, "[IMG1]") || !strings.Contains(prompt, "Whiteboard Diagram") {
		t.Fatalf("expected IMG1 attachment in prompt:\n%s", prompt)
	}
}

func TestHasHolisticScopeIntent_PDFBookAndTypos(t *testing.T) {
	positives := []string{
		"ringaksin gw masing masing chapetr di buku ini",
		"rangkumin tiap bab di pdf ini dong",
		"summarize each chapter in this book",
		"daftar isi dokumen ini apa aja?",
		"jelaskan isi buku ini secara garis besar",
	}
	for _, q := range positives {
		if !HasHolisticScopeIntent(q) {
			t.Errorf("expected HasHolisticScopeIntent(%q) = true", q)
		}
	}
	negatives := []string{
		"what is @WebFluxTest?",
		"apa itu Reactive Streams?",
		"Apa isi TrashedPhantomSecretToken?",
		"Apa aturan FrontendSecretPref dan TailwindForbidden di workspace ini?",
		"Bagaimana hubungan Payment API ke Outbox, apa isi mindmap Bulkhead Isolation, dan ke mana poison pill diarahkan?",
	}
	for _, q := range negatives {
		if HasHolisticScopeIntent(q) {
			t.Errorf("expected HasHolisticScopeIntent(%q) = false", q)
		}
	}
}

func TestComputeTermCoverage_SnakeCaseSubtokens(t *testing.T) {
	overall, _ := ComputeTermCoverage("SQLite Storage", "", "Notespace uses busy_timeout=5000 and statement_timeout=15s.", []string{"timeout", "sqlite"})
	if overall != 1.0 {
		t.Fatalf("expected snake_case subtoken coverage 1.0 for 'timeout' matching busy_timeout, got %.2f", overall)
	}
}

func TestHasActivePageIntent(t *testing.T) {
	for _, q := range []string{
		"jelaskan halaman ini",
		"apa maksud kode di page ini?",
		"explain this page simply",
		"summarize current page",
	} {
		if !HasActivePageIntent(q) {
			t.Errorf("expected HasActivePageIntent(%q) = true", q)
		}
	}
	for _, q := range []string{
		"ringaksin gw masing masing chapetr di buku ini",
		"what is Spring Security?",
	} {
		if HasActivePageIntent(q) {
			t.Errorf("expected HasActivePageIntent(%q) = false", q)
		}
	}
}

func TestChunkSourcePDFWithOutline_TOCAndChapterEnrichedHeadings(t *testing.T) {
	outline := []SourceTextOutlineItem{
		{Title: "Chapter 1. Getting Started", Page: 1, Level: 0},
		{Title: "Chapter 10. Securing Your Spring Boot Application", Page: 271, Level: 0},
		{Title: "Authentication", Page: 280, Level: 1},
	}
	pages := []SourceTextPage{
		{Page: 1, Text: "Welcome to Spring Boot Up and Running."},
		{Page: 271, Text: "Spring Security protects endpoints with filter chains."},
		{Page: 285, Text: "OAuth2 and OpenID Connect details."},
	}
	chunks := ChunkSourcePDFWithOutline("n_book", "Spring Boot: Up and Running", 3, "sha-book", 438, pages, "", outline)
	if len(chunks) != 4 {
		t.Fatalf("expected 1 pdf_overview + 3 page chunks, got %d", len(chunks))
	}
	if chunks[0].ElementID != "pdf_overview" || !strings.Contains(chunks[0].Content, "Chapter 10. Securing Your Spring Boot Application (p.271)") {
		t.Fatalf("expected pdf_overview with embedded TOC, got %+v", chunks[0])
	}
	if !containsString(chunks[2].HeadingPath, "Chapter 10. Securing Your Spring Boot Application") {
		t.Fatalf("expected page 271 chunk heading path to include chapter title, got %v", chunks[2].HeadingPath)
	}
}

func TestBuildPDFOverviewChunk_PreservesAllTopLevelChaptersWithoutMidBookCutoff(t *testing.T) {
	// Simulate a 380-page textbook with 17 chapters + 12 subsections each + 2 appendices
	// (220+ total outline items) — previously truncated at Chapter 14 under 3200-rune linear loop.
	outline := make([]SourceTextOutlineItem, 0, 240)
	outline = append(outline, SourceTextOutlineItem{Title: "Preface", Page: 13, Level: 0})
	for ch := 1; ch <= 17; ch++ {
		outline = append(outline, SourceTextOutlineItem{
			Title: "Chapter " + strconv.Itoa(ch) + ". Detailed SQL Topic Number " + strconv.Itoa(ch),
			Page:  15 + ch*18,
			Level: 0,
		})
		for sub := 1; sub <= 12; sub++ {
			outline = append(outline, SourceTextOutlineItem{
				Title: "Subsection " + strconv.Itoa(ch) + "." + strconv.Itoa(sub) + " Extended Example Walkthrough",
				Page:  15 + ch*18 + sub,
				Level: 1,
			})
		}
	}
	outline = append(outline,
		SourceTextOutlineItem{Title: "Appendix A. ER Diagram for Example Database", Page: 345, Level: 0},
		SourceTextOutlineItem{Title: "Appendix B. MySQL Extensions to the SQL Language", Page: 355, Level: 0},
	)

	ov, ok := BuildPDFOverviewChunk("note-sql", "Learning SQL", 1, "sha123", 380, nil, outline)
	if !ok {
		t.Fatal("expected BuildPDFOverviewChunk to succeed")
	}
	for _, mustHave := range []string{
		"Preface (p.13)",
		"Chapter 1. Detailed SQL Topic Number 1",
		"Chapter 15. Detailed SQL Topic Number 15",
		"Chapter 16. Detailed SQL Topic Number 16",
		"Chapter 17. Detailed SQL Topic Number 17",
		"Appendix A. ER Diagram for Example Database",
		"Appendix B. MySQL Extensions to the SQL Language",
	} {
		if !strings.Contains(ov.Content, mustHave) {
			t.Fatalf("expected complete TOC to contain %q, got:\n%s", mustHave, ov.Content)
		}
	}
}

func TestHasPDFTOCIntent(t *testing.T) {
	shouldMatch := []string{
		"apa aja daftar siisnya yang perlu di pahami",
		"daftar isi buku ini",
		"Table of Contents",
		"show me the TOC",
		"bab apa saja yang ada di buku ini?",
		"list of chapters",
	}
	for _, q := range shouldMatch {
		if !HasPDFTOCIntent(q) {
			t.Errorf("expected HasPDFTOCIntent(%q) = true", q)
		}
	}
	shouldNotMatch := []string{
		"rangkum buku ini",
		"mulai belajar dari mana di buku ini?",
		"jelaskan halaman 250",
		"jelaskan chapter 15",
		"apa itu correlated subquery?",
	}
	for _, q := range shouldNotMatch {
		if HasPDFTOCIntent(q) {
			t.Errorf("expected HasPDFTOCIntent(%q) = false", q)
		}
	}
}
