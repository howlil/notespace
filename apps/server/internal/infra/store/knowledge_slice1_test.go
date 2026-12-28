package store

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func TestParentChildSectionAssemblyAcrossMultiChunkHeading(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "parent-child.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// Build a single heading section long enough to split into 3 child chunks under the same
	// heading path ("Architecture > Storage Engine"), followed by a distinct heading section
	// ("Architecture > Networking") that must NOT bleed into parent assembly.
	pad := func(prefix string) string {
		return prefix + " " + strings.Repeat("deterministic storage invariant detail ", 22)
	}
	doc := docV2FromBlocks(t,
		domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "h1"}, Content: []domain.DocNode{{Type: "text", Text: "Architecture"}}},
		domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 2, "blockId": "h2_storage"}, Content: []domain.DocNode{{Type: "text", Text: "Storage Engine"}}},
		domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b_part1"}, Content: []domain.DocNode{{Type: "text", Text: pad("PART_ONE_ANCHOR write-ahead log initializes checkpoint state.")}}},
		domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b_part2"}, Content: []domain.DocNode{{Type: "text", Text: pad("PART_TWO_TARGET_TOKEN_XYZ controls dual-pool busy timeout calibration.")}}},
		domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b_part3"}, Content: []domain.DocNode{{Type: "text", Text: pad("PART_THREE_CONCLUSION guarantees atomic recovery on crash.")}}},
		domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 2, "blockId": "h2_net"}, Content: []domain.DocNode{{Type: "text", Text: "Networking"}}},
		domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b_net"}, Content: []domain.DocNode{{Type: "text", Text: "NETWORK_SECTION_ISOLATED_MARKER loopback only HTTP transport."}}},
	)

	note, err := st.CreateNote(ctx, domain.CreateNoteRequest{Document: doc})
	if err != nil {
		t.Fatal(err)
	}

	res, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "PART_TWO_TARGET_TOKEN_XYZ",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
		Limit: 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !res.HasSufficientSignal || len(res.Evidence) == 0 {
		t.Fatalf("expected sufficient signal for PART_TWO_TARGET_TOKEN_XYZ, got %+v", res)
	}

	top := res.Evidence[0]
	if top.NoteID != note.ID {
		t.Fatalf("expected note %s, got %s", note.ID, top.NoteID)
	}
	if !strings.Contains(top.Content, "PART_ONE_ANCHOR") || !strings.Contains(top.Content, "PART_TWO_TARGET_TOKEN_XYZ") {
		t.Fatalf("expected parent section assembly to pull sibling child chunks from same heading, got:\n%s", top.Content)
	}
	if strings.Contains(top.Content, "NETWORK_SECTION_ISOLATED_MARKER") {
		t.Fatalf("parent section assembly must NOT bleed across heading boundaries")
	}

	hasParentSig := false
	for _, s := range top.Signals {
		if s == "parent_section" {
			hasParentSig = true
			break
		}
	}
	if !hasParentSig {
		t.Fatalf("expected parent_section signal on expanded evidence, got %v", top.Signals)
	}

	hasBlock1 := false
	hasBlock2 := false
	for _, b := range top.BlockIDs {
		if b == "b_part1" {
			hasBlock1 = true
		}
		if b == "b_part2" {
			hasBlock2 = true
		}
	}
	if !hasBlock1 || !hasBlock2 {
		t.Fatalf("expected merged BlockIDs to include b_part1 and b_part2, got %v", top.BlockIDs)
	}
}

func TestPDFExplicitPageAndChapterRetrieval(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "pdf-explicit-page.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ws, err := st.CreateWorkspace(ctx, "Java Study")
	if err != nil {
		t.Fatal(err)
	}
	assetID := "asset_sb_pdf"
	if _, err := st.PutAsset(ctx, domain.StoredAsset{
		ID:          assetID,
		WorkspaceID: ws.ID,
		MimeType:    "application/pdf",
		Data:        []byte("%PDF-1.7\nspring-boot-book\n"),
	}); err != nil {
		t.Fatal(err)
	}

	doc := docV2FromBlocks(t,
		domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b1"}, Content: []domain.DocNode{{Type: "text", Text: "Spring Boot Book"}}},
		domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "b2"}, Content: []domain.DocNode{{Type: "text", Text: "Source: /api/workspaces/" + ws.ID + "/assets/" + assetID}}},
	)
	note, err := st.CreateNote(ctx, domain.CreateNoteRequest{Kind: domain.NoteKindSource, Document: doc})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := st.PutNoteSourceText(ctx, note.ID, domain.PutSourceTextRequest{
		AssetID:   assetID,
		PageCount: 300,
		Pages: []domain.SourceTextPage{
			{Page: 10, Text: "Preface and welcome to Spring Boot."},
			{Page: 246, Text: "Chapter 9 Testing Spring Boot Applications introduces unit testing."},
			{Page: 250, Text: "Page 250 discusses @SpringBootTest WebEnvironment MOCK vs RANDOM_PORT configuration details."},
			{Page: 255, Text: "Page 255 shows @AutoConfigureWebTestClient usage with WebTestClient."},
			{Page: 275, Text: "Chapter 10 Securing Your Spring Boot Application covers Spring Security."},
		},
		Outline: []domain.SourceTextOutlineItem{
			{Title: "9. Testing Spring Boot Applications", Page: 246, Level: 0},
			{Title: "Introducing @SpringBootTest", Page: 247, Level: 1},
			{Title: "10. Securing Your Spring Boot Application", Page: 275, Level: 0},
		},
	}); err != nil {
		t.Fatal(err)
	}

	// 1. User viewing p.255 asks explicitly about "halaman 250" -> MUST load page 250 directly!
	resPage, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "jelaskan halaman 250 dong",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{note.ID}, ActivePage: 255},
		Limit: 8,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !resPage.HasSufficientSignal || resPage.Stats.RetrievalStrategy != "explicit_page" {
		t.Fatalf("expected explicit_page retrieval strategy, got strategy=%q sufficient=%v", resPage.Stats.RetrievalStrategy, resPage.HasSufficientSignal)
	}
	found250 := false
	for _, ev := range resPage.Evidence {
		if ev.PageNumber == 250 && strings.Contains(ev.Content, "WebEnvironment MOCK vs RANDOM_PORT") {
			found250 = true
		}
	}
	if !found250 {
		t.Fatalf("expected page 250 chunk in evidence, got %+v", resPage.Evidence)
	}

	// 2. User asks about "bab 9" -> MUST resolve Chapter 9 (p.246-274) and exclude Chapter 10 (p.275)!
	resCh, err := st.Retrieve(ctx, domain.RetrieveRequest{
		Query: "ringkas bab 9 buku ini",
		Scope: domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{note.ID}, ActivePage: 10},
		Limit: 8,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !resCh.HasSufficientSignal || resCh.Stats.RetrievalStrategy != "explicit_chapter" {
		t.Fatalf("expected explicit_chapter strategy, got strategy=%q sufficient=%v", resCh.Stats.RetrievalStrategy, resCh.HasSufficientSignal)
	}
	foundCh9 := false
	for _, ev := range resCh.Evidence {
		if ev.PageNumber == 250 || ev.PageNumber == 246 {
			foundCh9 = true
		}
		if ev.PageNumber == 275 {
			t.Fatalf("chapter 9 retrieval should not include chapter 10 page 275")
		}
	}
	if !foundCh9 {
		t.Fatalf("expected chapter 9 pages in evidence, got %+v", resCh.Evidence)
	}
}
