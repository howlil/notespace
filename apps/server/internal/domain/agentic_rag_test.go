package domain

import (
	"strings"
	"testing"
)

func TestFormatContextualChunkHeader(t *testing.T) {
	if got := FormatContextualChunkHeader(ChunkKindCard, "Sync Engine", []string{"Sync Engine", "Conflict Resolution"}, 0, 0); got != "Sync Engine > Conflict Resolution" {
		t.Fatalf("unexpected card header: %q", got)
	}
	if got := FormatContextualChunkHeader(ChunkKindSourcePDF, "DDIA", []string{"Chapter 5", "Replication"}, 154, 0); got != "DDIA > Chapter 5 > Replication (p.154)" {
		t.Fatalf("unexpected pdf header: %q", got)
	}
	if got := FormatContextualChunkHeader(ChunkKindTranscript, "System Design Talk", nil, 0, 125); got != "System Design Talk (@02:05)" {
		t.Fatalf("unexpected transcript header: %q", got)
	}
}

func TestDecomposeMultiHopQuery(t *testing.T) {
	cases := []struct {
		name      string
		query     string
		wantCount int
		want0     string
		want1     string
	}{
		{
			name:      "indonesian comparison with shared context",
			query:     "Bandingkan SQLite dan PostgreSQL untuk concurrency?",
			wantCount: 2,
			want0:     "sqlite concurrency",
			want1:     "postgresql concurrency",
		},
		{
			name:      "vs query",
			query:     "WAL vs rollback journal",
			wantCount: 2,
			want0:     "wal",
			want1:     "rollback journal",
		},
		{
			name:      "english difference between",
			query:     "What is the difference between BM25 and dense vectors?",
			wantCount: 2,
			want0:     "bm25",
			want1:     "dense vectors",
		},
		{
			name:      "compound Indonesian two-clause question",
			query:     "Apa target INP di catatan saya, dan berapa benchmark CPU server produksi kita saat Black Friday?",
			wantCount: 2,
			want0:     "target inp",
			want1:     "berapa benchmark cpu server produksi black",
		},
		{
			name:      "single-hop query returns nil",
			query:     "Bagaimana cara kerja WAL mode di SQLite?",
			wantCount: 0,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := DecomposeMultiHopQuery(tc.query)
			if len(got) != tc.wantCount {
				t.Fatalf("DecomposeMultiHopQuery(%q) = %#v, want len %d", tc.query, got, tc.wantCount)
			}
			if tc.wantCount == 2 {
				if !strings.EqualFold(got[0], tc.want0) || !strings.EqualFold(got[1], tc.want1) {
					t.Fatalf("DecomposeMultiHopQuery(%q) = %#v, want [%q, %q]", tc.query, got, tc.want0, tc.want1)
				}
			}
		})
	}
}

func TestExpandBilingualQuery(t *testing.T) {
	rewritten, changed := ExpandBilingualQuery("Bagaimana arsitektur penyimpanan dan keamanan SQLite?")
	if !changed {
		t.Fatalf("expected bilingual rewrite to trigger")
	}
	for _, want := range []string{"architecture", "storage", "security", "sqlite"} {
		if !strings.Contains(rewritten, want) {
			t.Fatalf("expected %q in rewritten query %q", want, rewritten)
		}
	}

	rewrittenEN, changedEN := ExpandBilingualQuery("How does backup recovery work?")
	if !changedEN || !strings.Contains(rewrittenEN, "cadangan") || !strings.Contains(rewrittenEN, "pemulihan") {
		t.Fatalf("expected EN->ID rewrite, got (%q, %v)", rewrittenEN, changedEN)
	}

	if _, changedNone := ExpandBilingualQuery("Kubernetes pod readiness probe"); changedNone {
		t.Fatalf("expected no rewrite when no lexicon terms match")
	}
}

func TestMergeMultiHopEvidence(t *testing.T) {
	primary := []EvidenceChunk{
		{ChunkID: "c1", NoteID: "n1", Content: "SQLite details"},
		{ChunkID: "c2", NoteID: "n1", Content: "SQLite more"},
	}
	sec1 := []EvidenceChunk{
		{ChunkID: "c1", NoteID: "n1", Content: "SQLite details"}, // duplicate
		{ChunkID: "c3", NoteID: "n2", Content: "Postgres details"},
	}
	sec2 := []EvidenceChunk{
		{ChunkID: "c4", NoteID: "n3", Content: "Shared concurrency"},
	}

	merged := MergeMultiHopEvidence(primary, [][]EvidenceChunk{sec1, sec2}, 4)
	if len(merged) != 4 {
		t.Fatalf("expected 4 unique merged chunks, got %d", len(merged))
	}
	if merged[0].EvidenceID != "E1" || merged[1].EvidenceID != "E2" || merged[2].EvidenceID != "E3" || merged[3].EvidenceID != "E4" {
		t.Fatalf("unexpected evidence IDs: %+v", merged)
	}
	// Verify interleaved balance: primary[0]=c1, sec1[1]=c3, sec2[0]=c4, primary[1]=c2.
	wantOrder := []string{"c1", "c3", "c4", "c2"}
	for i, id := range wantOrder {
		if merged[i].ChunkID != id {
			t.Fatalf("merged[%d].ChunkID = %q, want %q (all=%+v)", i, merged[i].ChunkID, id, merged)
		}
	}
}

func TestGroundedRepairHelpersAndDiagnostics(t *testing.T) {
	scope := RetrievalScope{Mode: ScopeLibrary}
	evidence := []EvidenceChunk{
		{EvidenceID: "E1", ChunkID: "chk_1", SourceKind: ChunkKindCard, Title: "WAL", Content: "SQLite WAL uses busy_timeout=5000 and does not allow concurrent writers."},
	}

	rawBad := `{"status":"supported","claims":[
		{"text":"Invalid ref claim","evidence":["E99"],"quote":"anything"},
		{"text":"SQLite WAL uses busy_timeout=9999.","evidence":["E1"],"quote":"busy_timeout=5000"}
	],"missingInformation":[]}`

	verified := VerifyAIResponse(rawBad, scope, evidence, nil)
	if verified.Status != AIStatusInsufficient || verified.Structured.DroppedClaims != 2 {
		t.Fatalf("expected 2 dropped claims and insufficient status, got %+v", verified)
	}
	if len(verified.Diagnostics) != 2 {
		t.Fatalf("expected 2 deterministic diagnostics, got %#v", verified.Diagnostics)
	}
	if ShouldAttemptGroundedRepair(verified, scope, evidence, AIAccuracyModeStandard) {
		t.Fatalf("standard accuracy mode must NOT trigger automatic grounded repair retries")
	}
	if !ShouldAttemptGroundedRepair(verified, scope, evidence, AIAccuracyModeHigh) {
		t.Fatalf("high accuracy mode should trigger 1x grounded repair when claims were dropped with diagnostics")
	}

	repairPrompt := BuildGroundedRepairPrompt("Berapa busy_timeout WAL?", scope, evidence, rawBad, verified.Diagnostics)
	if !strings.Contains(repairPrompt, "VERIFIER ERRORS TO FIX:") || !strings.Contains(repairPrompt, "VALID EVIDENCE IDS: E1") {
		t.Fatalf("repair prompt missing deterministic diagnostics or valid IDs:\n%s", repairPrompt)
	}

	rawFixed := `{"status":"supported","claims":[{"text":"SQLite WAL uses busy_timeout=5000.","evidence":["E1"],"quote":"busy_timeout=5000"}],"missingInformation":[]}`
	repaired := VerifyAIResponse(rawFixed, scope, evidence, nil)
	if !PreferRepairedResult(verified, repaired) {
		t.Fatalf("expected valid repaired result to be preferred over 0-claim abstention")
	}
	if PreferRepairedResult(repaired, verified) {
		t.Fatalf("must never downgrade from verified claims to failed abstention")
	}
}

func TestParseExplicitPageRangeAndChapter(t *testing.T) {
	if sp, ep, ok := ParseExplicitPageRange("jelaskan halaman 250 dong"); !ok || sp != 250 || ep != 250 {
		t.Fatalf("expected (250,250,true), got (%d,%d,%v)", sp, ep, ok)
	}
	if sp, ep, ok := ParseExplicitPageRange("ringkas hal. 250-253"); !ok || sp != 250 || ep != 253 {
		t.Fatalf("expected (250,253,true), got (%d,%d,%v)", sp, ep, ok)
	}
	if sp, ep, ok := ParseExplicitPageRange("summarize page 14 to 16"); !ok || sp != 14 || ep != 16 {
		t.Fatalf("expected (14,16,true), got (%d,%d,%v)", sp, ep, ok)
	}
	if sp, ep, ok := ParseExplicitPageRange("what is on p.250?"); !ok || sp != 250 || ep != 250 {
		t.Fatalf("expected (250,250,true), got (%d,%d,%v)", sp, ep, ok)
	}
	if ch, ok := ParseExplicitChapterNumber("jelaskan bab 9"); !ok || ch != 9 {
		t.Fatalf("expected chapter 9, got (%d,%v)", ch, ok)
	}
	if ch, ok := ParseExplicitChapterNumber("summarize Chapter 10"); !ok || ch != 10 {
		t.Fatalf("expected chapter 10, got (%d,%v)", ch, ok)
	}
}

func TestVerifier_AllowsClaimMentioningCitedChunkPageNumber(t *testing.T) {
	scope := RetrievalScope{Mode: ScopeSelected, NoteIDs: []string{"note_pdf"}}
	evidence := []EvidenceChunk{
		{
			EvidenceID: "E1",
			ChunkID:    "chk_p250",
			SourceKind: ChunkKindSourcePDF,
			Title:      "Spring Boot Up and Running",
			PageNumber: 250,
			Content:    "Using @SpringBootTest loads the full ApplicationContext for integration tests.",
		},
	}
	raw := `{"status":"supported","claims":[{"text":"Pada halaman 250 dijelaskan bahwa @SpringBootTest memuat full ApplicationContext untuk integration tests.","evidence":["E1"],"quote":"@SpringBootTest loads the full ApplicationContext"}],"missingInformation":[]}`
	verified := VerifyAIResponse(raw, scope, evidence, nil)
	if verified.Status != AIStatusSupported || len(verified.Structured.Claims) != 1 || verified.Structured.DroppedClaims != 0 {
		t.Fatalf("claim citing actual chunk PageNumber=250 must NOT be dropped as unsupported number: %+v", verified)
	}
}
