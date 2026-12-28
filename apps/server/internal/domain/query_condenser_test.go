package domain

import (
	"strings"
	"testing"
	"time"
)

func TestCondenseFollowUpQuery_EnrichesAnaphoraAndPreservesSelfContained(t *testing.T) {
	history := []AIMessage{
		{Role: AIMessageRoleUser, ContentText: "Bagaimana mekanisme SQLite WAL checkpoint di Notespace?"},
		{
			Role:        AIMessageRoleAssistant,
			ContentText: "SQLite memakai WAL mode dengan synchronous=FULL [E1].",
			Citations:   []AICitation{{Title: "SQLite Persistence Architecture", SourceKind: ChunkKindCard}},
		},
	}

	follow := CondenseFollowUpQuery("Jelasin poin itu lebih detail", history)
	if !follow.Rewritten {
		t.Fatalf("expected follow-up query to be rewritten, got %+v", follow)
	}
	lowerEff := strings.ToLower(follow.EffectiveQuery)
	if !strings.Contains(lowerEff, "sqlite") || !strings.Contains(lowerEff, "persistence") {
		t.Fatalf("expected carried context terms in effective query, got %q", follow.EffectiveQuery)
	}

	possFollow := CondenseFollowUpQuery("Jelasin batas timeout-nya lebih detail", history)
	if !possFollow.Rewritten {
		t.Fatalf("expected possessive '-nya' follow-up query to be rewritten, got %+v", possFollow)
	}
	lowerPoss := strings.ToLower(possFollow.EffectiveQuery)
	if !strings.Contains(lowerPoss, "timeout") || !strings.Contains(lowerPoss, "sqlite") {
		t.Fatalf("expected carried sqlite + timeout in effective query, got %q", possFollow.EffectiveQuery)
	}

	standalone := CondenseFollowUpQuery("Bagaimana cara backup ZIP memvalidasi integritas schema SQLite sebelum restore?", history)
	if standalone.Rewritten {
		t.Fatalf("expected self-contained detailed query NOT to be rewritten, got %+v", standalone)
	}
}

func TestIndonesianStemVariant_AndFTSExpansion(t *testing.T) {
	cases := map[string]string{
		"menjalankan": "jalan",
		"penyimpanan": "simpan",
		"tersimpan":   "simpan",
		"dikirimkan":  "kirim",
		"berjalan":    "jalan",
		"memtable":    "",
		"metadata":    "",
		"terminal":    "",
		"persist":     "",
		"boolean":     "",
	}
	for in, want := range cases {
		if got := IndonesianStemVariant(in); got != want {
			t.Errorf("IndonesianStemVariant(%q) = %q, want %q", in, got, want)
		}
	}

	strict, relaxed, _ := BuildRetrievalFTSQueries("bagaimana penyimpanan menjalankan transaksi")
	if !strings.Contains(strict, `"simpan"*`) || !strings.Contains(relaxed, `"jalan"*`) {
		t.Fatalf("expected Indonesian stemmed FTS expansion, got strict=%q relaxed=%q", strict, relaxed)
	}

	// Long query (>8 terms) must still build a salient strictAND + NEAR query.
	longQ := "payment gateway distributed saga outbox idempotency retry backoff exponential deadletter queue kafka consumer"
	longStrict, _, longTerms := BuildRetrievalFTSQueries(longQ)
	if longStrict == "" {
		t.Fatalf("expected salient strictAND for long query (>8 terms)")
	}
	near := BuildRetrievalNEARQuery(longTerms)
	if !strings.HasPrefix(near, "NEAR(") {
		t.Fatalf("expected NEAR query, got %q", near)
	}
}

func TestParseQueryIntent_TagsDatesAndAggregation(t *testing.T) {
	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	intent := ParseQueryIntent("Rangkum semua catatan #backend #payments minggu lalu", now)
	if !intent.IsAggregation {
		t.Fatalf("expected aggregation intent")
	}
	if len(intent.Tags) != 2 || intent.Tags[0] != "backend" || intent.Tags[1] != "payments" {
		t.Fatalf("unexpected tags: %v", intent.Tags)
	}
	if intent.DateFrom != "2026-12-08" || intent.DateTo != "2026-12-15" {
		t.Fatalf("unexpected date window: %s..%s", intent.DateFrom, intent.DateTo)
	}

	iso := ParseQueryIntent("Catatan pada 2026-11-05 tentang migrasi", now)
	if iso.DateFrom != "2026-11-05" || iso.DateTo != "2026-11-05" {
		t.Fatalf("unexpected ISO date: %+v", iso)
	}
}
