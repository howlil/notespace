package store

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

type benchmarkFixture struct {
	Version      int                     `json:"version"`
	Description  string                  `json:"description"`
	Workspaces   []benchmarkWorkspace    `json:"workspaces"`
	Notes        []benchmarkNote         `json:"notes"`
	CanvasExtras []benchmarkCanvasExtras `json:"canvasExtras"`
	Cases        []benchmarkCase         `json:"cases"`
}

type benchmarkWorkspace struct {
	Key       string `json:"key"`
	Title     string `json:"title"`
	ParentKey string `json:"parentKey,omitempty"`
}

type benchmarkBlock struct {
	Type     string `json:"type"`
	Level    int    `json:"level,omitempty"`
	BlockID  string `json:"blockId"`
	Language string `json:"language,omitempty"`
	Text     string `json:"text"`
}

type benchmarkNote struct {
	Key                string                     `json:"key"`
	WorkspaceKey       string                     `json:"workspaceKey,omitempty"`
	Kind               string                     `json:"kind"`
	JournalDate        string                     `json:"journalDate,omitempty"`
	AssetID            string                     `json:"assetId,omitempty"`
	Tags               []string                   `json:"tags,omitempty"`
	Blocks             []benchmarkBlock           `json:"blocks"`
	UpdatedBlocks      []benchmarkBlock           `json:"updatedBlocks,omitempty"`
	PDFPages           []domain.SourceTextPage    `json:"pdfPages,omitempty"`
	Transcript         []domain.TranscriptSegment `json:"transcript,omitempty"`
	HighlightSourceKey string                     `json:"highlightSourceKey,omitempty"`
	HighlightPage      int                        `json:"highlightPage,omitempty"`
	HighlightQuote     string                     `json:"highlightQuote,omitempty"`
	HighlightPrefix    string                     `json:"highlightPrefix,omitempty"`
	HighlightSuffix    string                     `json:"highlightSuffix,omitempty"`
	Trashed            bool                       `json:"trashed,omitempty"`
}

type benchmarkCanvasExtras struct {
	WorkspaceKey string `json:"workspaceKey"`
	Frames       []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"frames"`
	Texts []struct {
		ID      string `json:"id"`
		FrameID string `json:"frameId"`
		Text    string `json:"text"`
	} `json:"texts"`
	Connections []struct {
		ID          string `json:"id"`
		FromNoteKey string `json:"fromNoteKey"`
		ToNoteKey   string `json:"toNoteKey"`
		Label       string `json:"label"`
	} `json:"connections"`
	Mindmaps []map[string]any `json:"mindmaps"`
}

type benchmarkCase struct {
	ID                       string   `json:"id"`
	Category                 string   `json:"category"`
	ScopeMode                string   `json:"scopeMode"`
	WorkspaceKey             string   `json:"workspaceKey,omitempty"`
	NoteKeys                 []string `json:"noteKeys,omitempty"`
	Query                    string   `json:"query"`
	ExpectedNoteKeys         []string `json:"expectedNoteKeys,omitempty"`
	RequireAllExpected       bool     `json:"requireAllExpected,omitempty"`
	ExpectedWorkspaceKey     string   `json:"expectedWorkspaceKey,omitempty"`
	ExpectedSourceKind       string   `json:"expectedSourceKind,omitempty"`
	ExpectedPage             int      `json:"expectedPage,omitempty"`
	ExpectEmpty              bool     `json:"expectEmpty,omitempty"`
	ExpectAbstain            bool     `json:"expectAbstain,omitempty"`
	ForbiddenNoteKeys        []string `json:"forbiddenNoteKeys,omitempty"`
	CheckNoStale             bool     `json:"checkNoStale,omitempty"`
	CheckLatestRevision      bool     `json:"checkLatestRevision,omitempty"`
	VerifierPayload          string   `json:"verifierPayload,omitempty"`
	ExpectVerifiedStatus     string   `json:"expectVerifiedStatus,omitempty"`
	ExpectZeroGeneralClaims  bool     `json:"expectZeroGeneralClaims,omitempty"`
	ExpectGeneralClaimsCount int      `json:"expectGeneralClaimsCount,omitempty"`
	SimulateStaleFreshness   bool     `json:"simulateStaleFreshness,omitempty"`
}

func buildFixtureDocV2(t *testing.T, blocks []benchmarkBlock, wsIDs map[string]string) json.RawMessage {
	t.Helper()
	nodes := make([]domain.DocNode, 0, len(blocks))
	for _, b := range blocks {
		txt := b.Text
		for k, id := range wsIDs {
			txt = strings.ReplaceAll(txt, "{{"+k+"}}", id)
		}
		switch b.Type {
		case "heading":
			lvl := b.Level
			if lvl < 1 {
				lvl = 1
			}
			nodes = append(nodes, domain.DocNode{
				Type:    "heading",
				Attrs:   map[string]any{"level": lvl, "blockId": b.BlockID},
				Content: []domain.DocNode{{Type: "text", Text: txt}},
			})
		case "codeBlock":
			attrs := map[string]any{"blockId": b.BlockID}
			if b.Language != "" {
				attrs["language"] = b.Language
			}
			nodes = append(nodes, domain.DocNode{
				Type:    "codeBlock",
				Attrs:   attrs,
				Content: []domain.DocNode{{Type: "text", Text: txt}},
			})
		default:
			nodes = append(nodes, domain.DocNode{
				Type:    "paragraph",
				Attrs:   map[string]any{"blockId": b.BlockID},
				Content: []domain.DocNode{{Type: "text", Text: txt}},
			})
		}
	}
	return docV2FromBlocks(t, nodes...)
}

func TestKnowledgeBenchmark100(t *testing.T) {
	ctx := context.Background()
	rawFixture, err := os.ReadFile(filepath.Join("testdata", "rag_benchmark_100.json"))
	if err != nil {
		t.Fatalf("read benchmark fixture: %v", err)
	}
	var fixture benchmarkFixture
	if err := json.Unmarshal(rawFixture, &fixture); err != nil {
		t.Fatalf("unmarshal benchmark fixture: %v", err)
	}
	if len(fixture.Cases) != 100 {
		t.Fatalf("benchmark must contain exactly 100 cases, got %d", len(fixture.Cases))
	}

	st, err := Open(ctx, filepath.Join(t.TempDir(), "benchmark100.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// 1. Seed workspaces & hierarchy.
	wsIDs := make(map[string]string, len(fixture.Workspaces))
	for _, ws := range fixture.Workspaces {
		created, err := st.CreateWorkspace(ctx, ws.Title)
		if err != nil {
			t.Fatalf("create workspace %s: %v", ws.Key, err)
		}
		wsIDs[ws.Key] = created.ID
	}
	for _, ws := range fixture.Workspaces {
		if ws.ParentKey != "" {
			parentID := wsIDs[ws.ParentKey]
			if _, err := st.MoveWorkspaceParent(ctx, wsIDs[ws.Key], &parentID, domain.OptionalString{}); err != nil {
				t.Fatalf("move workspace %s under %s: %v", ws.Key, ws.ParentKey, err)
			}
		}
	}

	// 2. Seed notes, PDFs, transcripts, highlights, tags, edits, and trashed cards.
	noteIDs := make(map[string]string, len(fixture.Notes))
	noteElemIDs := make(map[string]string, len(fixture.Notes))
	latestRevision := make(map[string]int, len(fixture.Notes))
	tagIDs := make(map[string]string)
	trashedNoteIDs := make(map[string]bool)

	ensureTag := func(name string) string {
		if id, ok := tagIDs[name]; ok {
			return id
		}
		tag, err := st.CreateTag(ctx, name)
		if err != nil {
			t.Fatalf("create tag %s: %v", name, err)
		}
		tagIDs[name] = tag.ID
		return tag.ID
	}

	// Non-highlight notes first so highlights can anchor to their source notes.
	for _, n := range fixture.Notes {
		if n.HighlightSourceKey != "" {
			continue
		}
		if n.AssetID != "" && n.WorkspaceKey != "" {
			if _, err := st.PutAsset(ctx, domain.StoredAsset{
				ID:          n.AssetID,
				WorkspaceID: wsIDs[n.WorkspaceKey],
				MimeType:    "application/pdf",
				Data:        []byte("%PDF-1.7\nbenchmark-" + n.Key + "\n"),
			}); err != nil {
				t.Fatalf("put asset %s: %v", n.AssetID, err)
			}
		}

		doc := buildFixtureDocV2(t, n.Blocks, wsIDs)
		var created domain.Note
		if n.JournalDate != "" {
			jNote, err := st.EnsureJournalNote(ctx, n.JournalDate)
			if err != nil {
				t.Fatalf("ensure journal %s: %v", n.JournalDate, err)
			}
			created, err = st.UpdateNote(ctx, jNote.ID, domain.UpdateNoteRequest{
				ExpectedRevision: jNote.Revision,
				Document:         doc,
			})
			if err != nil {
				t.Fatalf("update journal %s: %v", n.Key, err)
			}
		} else {
			created, err = st.CreateNote(ctx, domain.CreateNoteRequest{
				Kind:     n.Kind,
				Document: doc,
			})
			if err != nil {
				t.Fatalf("create note %s: %v", n.Key, err)
			}
		}

		noteIDs[n.Key] = created.ID
		latestRevision[n.Key] = created.Revision

		for _, tagName := range n.Tags {
			if err := st.AssignNoteTag(ctx, created.ID, ensureTag(tagName)); err != nil {
				t.Fatalf("assign tag %s to %s: %v", tagName, n.Key, err)
			}
		}
		if n.WorkspaceKey != "" {
			elemID := "el_" + n.Key
			noteElemIDs[n.Key] = elemID
			placeNoteOnWorkspace(t, st, wsIDs[n.WorkspaceKey], created.ID, elemID)
		}
		if len(n.PDFPages) > 0 && n.AssetID != "" {
			maxPage := 0
			var parts []string
			for _, p := range n.PDFPages {
				if p.Page > maxPage {
					maxPage = p.Page
				}
				parts = append(parts, p.Text)
			}
			if _, err := st.PutNoteSourceText(ctx, created.ID, domain.PutSourceTextRequest{
				AssetID:   n.AssetID,
				PageCount: maxPage,
				Text:      strings.Join(parts, "\n\n"),
				Pages:     n.PDFPages,
			}); err != nil {
				t.Fatalf("put source text %s: %v", n.Key, err)
			}
		}
		if len(n.Transcript) > 0 {
			if _, err := st.PutNoteTranscript(ctx, created.ID, domain.NoteTranscript{
				NoteID:   created.ID,
				Status:   domain.TranscriptStatusReady,
				Source:   domain.TranscriptSourceManual,
				Language: "en",
				Segments: n.Transcript,
			}); err != nil {
				t.Fatalf("put transcript %s: %v", n.Key, err)
			}
		}
	}

	// Highlight notes second.
	for _, n := range fixture.Notes {
		if n.HighlightSourceKey == "" {
			continue
		}
		srcID := noteIDs[n.HighlightSourceKey]
		doc := buildFixtureDocV2(t, n.Blocks, wsIDs)
		res, err := st.CreateNoteHighlight(ctx, srcID, domain.CreateNoteHighlightRequest{
			Kind:        "text",
			Color:       "yellow",
			Page:        n.HighlightPage,
			Quote:       n.HighlightQuote,
			QuotePrefix: n.HighlightPrefix,
			QuoteSuffix: n.HighlightSuffix,
			Document:    doc,
		})
		if err != nil {
			t.Fatalf("create highlight %s: %v", n.Key, err)
		}
		noteIDs[n.Key] = res.Note.ID
		latestRevision[n.Key] = res.Note.Revision
	}

	// 3. Seed canvas extras (frames, framed text, labeled connections, native mindmaps).
	for _, extra := range fixture.CanvasExtras {
		wsID := wsIDs[extra.WorkspaceKey]
		canvas, err := st.GetCanvasState(ctx, wsID)
		if err != nil {
			t.Fatal(err)
		}
		var scene map[string]any
		if err := json.Unmarshal(canvas.Canvas.Data, &scene); err != nil {
			t.Fatal(err)
		}
		elems, _ := scene["elements"].([]any)
		for _, f := range extra.Frames {
			elems = append(elems, map[string]any{
				"id": f.ID, "type": "frame", "name": f.Name, "isDeleted": false,
			})
		}
		for _, txt := range extra.Texts {
			elems = append(elems, map[string]any{
				"id": txt.ID, "type": "text", "frameId": txt.FrameID, "text": txt.Text, "isDeleted": false,
			})
		}
		for _, conn := range extra.Connections {
			elems = append(elems, map[string]any{
				"id":           conn.ID,
				"type":         "arrow",
				"isDeleted":    false,
				"startBinding": map[string]any{"elementId": noteElemIDs[conn.FromNoteKey]},
				"endBinding":   map[string]any{"elementId": noteElemIDs[conn.ToNoteKey]},
				"customData": map[string]any{
					"notespaceConnection": map[string]any{"label": conn.Label},
				},
			})
		}
		scene["elements"] = elems
		if len(extra.Mindmaps) > 0 {
			scene["notespaceMindmaps"] = extra.Mindmaps
		}
		rawData, err := json.Marshal(scene)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := st.UpdateCanvas(ctx, wsID, domain.CanvasUpdate{
			Version: canvas.Version,
			Canvas:  domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: rawData},
		}); err != nil {
			t.Fatalf("update canvas extras %s: %v", extra.WorkspaceKey, err)
		}
	}

	// 4. Warm index first, then apply edits & trash so freshness sync is exercised realistically!
	if _, err := st.Retrieve(ctx, domain.RetrieveRequest{Query: "Payment API"}); err != nil {
		t.Fatalf("warm retrieve failed: %v", err)
	}
	for _, n := range fixture.Notes {
		if len(n.UpdatedBlocks) > 0 {
			updated, err := st.UpdateNote(ctx, noteIDs[n.Key], domain.UpdateNoteRequest{
				ExpectedRevision: latestRevision[n.Key],
				Document:         buildFixtureDocV2(t, n.UpdatedBlocks, wsIDs),
			})
			if err != nil {
				t.Fatalf("update edited note %s: %v", n.Key, err)
			}
			latestRevision[n.Key] = updated.Revision
		}
		if n.Trashed {
			if err := st.TrashNote(ctx, noteIDs[n.Key]); err != nil {
				t.Fatalf("trash note %s: %v", n.Key, err)
			}
			trashedNoteIDs[noteIDs[n.Key]] = true
		}
	}

	// 5. Evaluate all 100 cases and collect metrics.
	var (
		recallTotal, recallHits         int
		abstainTotal, abstainHits       int
		scopeChecks, outOfScopeViol     int
		staleChecks, staleViol          int
		verifierTotal, citationValidCnt int
	)
	catStats := map[string][2]int{} // [pass, total]

	for _, tc := range fixture.Cases {
		scope := domain.RetrievalScope{Mode: domain.RetrievalScopeMode(tc.ScopeMode)}
		if tc.WorkspaceKey != "" {
			scope.WorkspaceID = wsIDs[tc.WorkspaceKey]
		}
		for _, nk := range tc.NoteKeys {
			scope.NoteIDs = append(scope.NoteIDs, noteIDs[nk])
		}

		res, err := st.Retrieve(ctx, domain.RetrieveRequest{
			Query: tc.Query,
			Scope: scope,
			Limit: 10,
		})
		if err != nil {
			t.Fatalf("[%s] Retrieve error: %v", tc.ID, err)
		}

		casePass := true

		// Check forbidden / out-of-scope leakage on every case.
		if tc.Category == "scope_trap" || len(tc.ForbiddenNoteKeys) > 0 {
			scopeChecks++
			leaked := false
			forbiddenIDs := map[string]bool{}
			for _, fk := range tc.ForbiddenNoteKeys {
				forbiddenIDs[noteIDs[fk]] = true
			}
			for _, ev := range res.Evidence {
				if forbiddenIDs[ev.NoteID] || (tc.ExpectEmpty && tc.Category == "scope_trap") {
					leaked = true
					break
				}
			}
			if leaked {
				outOfScopeViol++
				casePass = false
				t.Errorf("[%s] OUT-OF-SCOPE LEAK for query %q in scope %+v: got %+v", tc.ID, tc.Query, scope, res.Evidence)
			}
		}

		// Check stale / trashed evidence = 0% across ALL cases.
		staleChecks++
		for _, ev := range res.Evidence {
			if trashedNoteIDs[ev.NoteID] {
				staleViol++
				casePass = false
				t.Errorf("[%s] TRASHED NOTE LEAKED: %+v", tc.ID, ev)
			}
		}
		if tc.CheckNoStale && len(res.Evidence) > 0 {
			staleViol++
			casePass = false
			t.Errorf("[%s] STALE EVIDENCE RETURNED for %q: %+v", tc.ID, tc.Query, res.Evidence)
		}
		if tc.CheckLatestRevision && len(tc.ExpectedNoteKeys) > 0 {
			wantRev := latestRevision[tc.ExpectedNoteKeys[0]]
			if len(res.Evidence) == 0 || res.Evidence[0].SourceRevision != wantRev {
				staleViol++
				casePass = false
				t.Errorf("[%s] expected latest revision %d, got %+v", tc.ID, wantRev, res.Evidence)
			}
		}

		// Check unanswerable pre-LLM abstention.
		if tc.ExpectAbstain {
			abstainTotal++
			if len(res.Evidence) == 0 || !res.HasSufficientSignal {
				abstainHits++
			} else {
				casePass = false
				t.Logf("[%s] unanswerable query unexpectedly returned signal: top=%+v", tc.ID, res.Evidence[0])
			}
		}

		// Check Recall@10 for expected answer cases.
		if len(tc.ExpectedNoteKeys) > 0 || tc.ExpectedWorkspaceKey != "" {
			recallTotal++
			matched := evaluateRetrievalHit(tc, res.Evidence, noteIDs, wsIDs)
			if matched {
				recallHits++
			} else {
				casePass = false
				t.Logf("[%s] RECALL@10 MISS (%s): query=%q got=%d chunks", tc.ID, tc.Category, tc.Query, len(res.Evidence))
			}
		}

		// Check deterministic Layer 4 verifier cases (Citation Validity = 100%).
		if tc.VerifierPayload != "" {
			verifierTotal++
			var freshness map[string]domain.ChunkFreshness
			if tc.SimulateStaleFreshness && len(res.Evidence) > 0 {
				freshness = map[string]domain.ChunkFreshness{
					res.Evidence[0].ChunkID: {Exists: true, CurrentRevision: res.Evidence[0].SourceRevision + 1},
				}
			} else {
				freshness, err = st.CheckEvidenceFreshness(ctx, res.Evidence)
				if err != nil {
					t.Fatalf("[%s] CheckEvidenceFreshness: %v", tc.ID, err)
				}
			}
			verified := domain.VerifyAIResponse(tc.VerifierPayload, scope, res.Evidence, freshness)
			vOK := verified.Status == tc.ExpectVerifiedStatus
			if tc.ExpectZeroGeneralClaims && len(verified.Structured.GeneralClaims) != 0 {
				vOK = false
			}
			if tc.ExpectGeneralClaimsCount > 0 && len(verified.Structured.GeneralClaims) != tc.ExpectGeneralClaimsCount {
				vOK = false
			}
			// Every surviving citation MUST exist in res.Evidence.
			evSet := map[string]bool{}
			for _, ev := range res.Evidence {
				evSet[ev.ChunkID] = true
			}
			for _, cit := range verified.Citations {
				if !evSet[cit.ChunkID] {
					vOK = false
				}
			}
			if vOK {
				citationValidCnt++
			} else {
				casePass = false
				t.Errorf("[%s] VERIFIER MISMATCH: got status=%q general=%d citations=%d, want status=%q",
					tc.ID, verified.Status, len(verified.Structured.GeneralClaims), len(verified.Citations), tc.ExpectVerifiedStatus)
			}
		}

		stPair := catStats[tc.Category]
		if casePass {
			stPair[0]++
		}
		stPair[1]++
		catStats[tc.Category] = stPair
	}

	recallPct := float64(recallHits) * 100.0 / float64(max(1, recallTotal))
	abstainPct := float64(abstainHits) * 100.0 / float64(max(1, abstainTotal))
	citationPct := float64(citationValidCnt) * 100.0 / float64(max(1, verifierTotal))

	t.Logf("=== Notespace 100-Question RAG Benchmark (BM25 Phase 01-03 Baseline) ===")
	t.Logf("Recall@10:           %.1f%% (%d/%d)", recallPct, recallHits, recallTotal)
	t.Logf("Pre-LLM Abstention:  %.1f%% (%d/%d)", abstainPct, abstainHits, abstainTotal)
	t.Logf("Citation Validity:   %.1f%% (%d/%d)", citationPct, citationValidCnt, verifierTotal)
	t.Logf("Out-of-Scope Leaks:  %d / %d checks (target: 0)", outOfScopeViol, scopeChecks)
	t.Logf("Stale/Trashed Leaks: %d / %d checks (target: 0)", staleViol, staleChecks)
	for _, cat := range []string{"bilingual", "technical", "structured", "scope_trap", "unanswerable", "freshness_and_verifier"} {
		p := catStats[cat]
		t.Logf("  category %-22s %d/%d passed", cat+":", p[0], p[1])
	}

	// Hard CI acceptance gates.
	if outOfScopeViol != 0 {
		t.Fatalf("Out-of-scope retrieval MUST be 0%%, got %d violations", outOfScopeViol)
	}
	if staleViol != 0 {
		t.Fatalf("Stale/trashed evidence MUST be 0%%, got %d violations", staleViol)
	}
	if citationValidCnt != verifierTotal {
		t.Fatalf("Citation validity MUST be 100%%, got %d/%d", citationValidCnt, verifierTotal)
	}
	if recallPct < 80.0 {
		t.Fatalf("Phase 01-03 baseline Recall@10 = %.1f%%, below 80.0%% floor", recallPct)
	}
	if abstainPct < 80.0 {
		t.Fatalf("Pre-LLM unanswerable abstention = %.1f%%, below 80.0%% floor", abstainPct)
	}
}

func evaluateRetrievalHit(tc benchmarkCase, evidence []domain.EvidenceChunk, noteIDs, wsIDs map[string]string) bool {
	if len(evidence) == 0 {
		return false
	}
	if tc.ExpectedWorkspaceKey != "" {
		wantWS := wsIDs[tc.ExpectedWorkspaceKey]
		for _, ev := range evidence {
			if ev.WorkspaceID == wantWS && (tc.ExpectedSourceKind == "" || ev.SourceKind == tc.ExpectedSourceKind) {
				return true
			}
		}
		return false
	}
	if tc.RequireAllExpected {
		for _, nk := range tc.ExpectedNoteKeys {
			wantNote := noteIDs[nk]
			found := false
			for _, ev := range evidence {
				if ev.NoteID == wantNote {
					found = true
					break
				}
			}
			if !found {
				return false
			}
		}
		return true
	}
	wantNotes := map[string]bool{}
	for _, nk := range tc.ExpectedNoteKeys {
		wantNotes[noteIDs[nk]] = true
	}
	for _, ev := range evidence {
		if !wantNotes[ev.NoteID] {
			continue
		}
		if tc.ExpectedPage > 0 && ev.PageNumber != tc.ExpectedPage {
			continue
		}
		if tc.ExpectedSourceKind != "" && ev.SourceKind != tc.ExpectedSourceKind {
			continue
		}
		return true
	}
	return false
}
