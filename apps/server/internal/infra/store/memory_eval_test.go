package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

// TestLongMemEval_FiveDimensions_AndSleepTimeConsolidation verifies all 5 LongMemEval
// competencies (extraction, multi-session reasoning, temporal ordering, knowledge update /
// contradiction resolution, abstention) plus sleep-time consolidation and human-in-the-loop
// procedural skill promotion against real SQLite storage.
func TestLongMemEval_FiveDimensions_AndSleepTimeConsolidation(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "longmemeval.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ws, err := st.CreateWorkspace(ctx, "System Design")
	if err != nil {
		t.Fatal(err)
	}
	scope := domain.RetrievalScope{Mode: domain.ScopeWhiteboard, WorkspaceID: ws.ID}

	// Dimension 1: Information Extraction (specific detail from earlier session).
	_, err = st.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
		Tier:       domain.AIMemoryTierSemantic,
		ScopeKind:  domain.AIMemoryScopeWorkspace,
		ScopeID:    ws.ID,
		SubjectKey: "cache_ttl",
		Content:    "Redis session cache TTL is configured to 900 seconds",
		Importance: 0.8,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Dimension 2: Multi-Session Reasoning (global stack memory + workspace deployment memory).
	_, err = st.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
		Tier:       domain.AIMemoryTierSemantic,
		ScopeKind:  domain.AIMemoryScopeGlobal,
		SubjectKey: "primary_language",
		Content:    "Backend service runtime uses Go 1.24 with SQLite WAL",
		Importance: 0.8,
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = st.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
		Tier:       domain.AIMemoryTierSemantic,
		ScopeKind:  domain.AIMemoryScopeWorkspace,
		ScopeID:    ws.ID,
		SubjectKey: "deploy_target",
		Content:    "System Design staging cluster deploys via Docker Compose in Singapore",
		Importance: 0.8,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Dimension 3 & 4: Knowledge Update / Contradiction Resolution + Temporal Ordering.
	_, err = st.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
		Tier:       domain.AIMemoryTierSemantic,
		ScopeKind:  domain.AIMemoryScopeWorkspace,
		ScopeID:    ws.ID,
		SubjectKey: "auth_strategy",
		Content:    "Auth uses legacy JWT cookies without rotation",
		Importance: 0.85,
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = st.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
		Tier:       domain.AIMemoryTierSemantic,
		ScopeKind:  domain.AIMemoryScopeWorkspace,
		ScopeID:    ws.ID,
		SubjectKey: "auth_strategy",
		Content:    "Auth switched to one-use loopback session cookie with rotation",
		Importance: 0.9,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Assert D1 (Extraction): exact 900 seconds TTL retrieved.
	_, d1, err := st.RetrieveRelevantMemories(ctx, scope, "What is our Redis session cache TTL?", 5)
	if err != nil || len(d1) == 0 || !strings.Contains(d1[0].Content, "900 seconds") {
		t.Fatalf("LongMemEval D1 (Extraction) failed: %+v (err=%v)", d1, err)
	}

	// Assert D2 (Multi-Session): query spanning global + workspace surfaces BOTH facts.
	_, d2, err := st.RetrieveRelevantMemories(ctx, scope, "What Go SQLite runtime and Singapore Docker Compose deployment do we use?", 5)
	if err != nil {
		t.Fatal(err)
	}
	joinedD2 := ""
	for _, m := range d2 {
		joinedD2 += " " + m.Content
	}
	if !strings.Contains(joinedD2, "Go 1.24") || !strings.Contains(joinedD2, "Singapore") {
		t.Fatalf("LongMemEval D2 (Multi-Session) expected both global and workspace memories, got: %s", joinedD2)
	}

	// Assert D4 (Knowledge Update / Contradiction): returns ONLY new rotation cookie, NEVER legacy JWT.
	_, d4, err := st.RetrieveRelevantMemories(ctx, scope, "What auth strategy do we use?", 5)
	if err != nil {
		t.Fatal(err)
	}
	foundNewAuth := false
	for _, m := range d4 {
		if strings.Contains(m.Content, "legacy JWT") {
			t.Fatalf("LongMemEval D4 (Contradiction) leaked superseded legacy JWT memory: %+v", m)
		}
		if strings.Contains(m.Content, "loopback session cookie") {
			foundNewAuth = true
		}
	}
	if !foundNewAuth {
		t.Fatalf("LongMemEval D4 (Contradiction) missed updated auth strategy, got %+v", d4)
	}

	// Assert D5 (Abstention): totally unrelated query returns 0 dynamic memories.
	_, d5, err := st.RetrieveRelevantMemories(ctx, scope, "What is the recipe for French croissant pastry?", 5)
	if err != nil {
		t.Fatal(err)
	}
	if len(d5) != 0 {
		t.Fatalf("LongMemEval D5 (Abstention) expected 0 dynamic memories for unrelated query, got %+v", d5)
	}

	// Sleep-Time Consolidation Test:
	// Seed 3 old (45 days ago) unpinned episodic sessions + 1 pinned old episodic session.
	staleIDs := make([]string, 0, 3)
	for i, topic := range []string{"raft_elections", "paxos_quorum", "mvcc_snapshots"} {
		m, mErr := st.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
			Tier:       domain.AIMemoryTierEpisodic,
			ScopeKind:  domain.AIMemoryScopeWorkspace,
			ScopeID:    ws.ID,
			SubjectKey: "session_" + topic,
			Content:    "Practiced " + topic + " study drill",
		})
		if mErr != nil {
			t.Fatal(mErr)
		}
		staleIDs = append(staleIDs, m.ID)
		_ = i
	}
	pinnedOld, err := st.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
		Tier:       domain.AIMemoryTierEpisodic,
		ScopeKind:  domain.AIMemoryScopeWorkspace,
		ScopeID:    ws.ID,
		SubjectKey: "pinned_milestone",
		Content:    "Completed distributed consensus capstone",
		Pinned:     true,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Backdate those 4 rows to 45 days ago so decay < threshold.
	oldTimestamp := time.Now().UTC().Add(-45 * 24 * time.Hour).Format(time.RFC3339)
	if err := st.db.WithTx(ctx, func(tx *sql.Tx) error {
		for _, id := range append(staleIDs, pinnedOld.ID) {
			if _, e := tx.ExecContext(ctx, `UPDATE ai_memories SET updated_at=?, last_accessed_at='' WHERE id=?`, oldTimestamp, id); e != nil {
				return e
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Seed 2 recurring learning_gap episodic memories to trigger a procedural skill proposal.
	for _, gap := range []string{"wal_checkpoint", "btree_locking"} {
		if _, err := st.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
			Tier:       domain.AIMemoryTierEpisodic,
			ScopeKind:  domain.AIMemoryScopeWorkspace,
			ScopeID:    ws.ID,
			SubjectKey: "learning_gap_" + gap,
			Content:    "Learning lapse on " + gap + " (conceptual_gap)",
		}); err != nil {
			t.Fatal(err)
		}
	}

	report, err := st.RunMemoryConsolidation(ctx, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if report.ArchivedCount != 3 || report.DigestsCreated != 1 {
		t.Fatalf("expected 3 stale episodic memories archived and 1 digest created, got %+v", report)
	}
	if len(report.Proposals) == 0 {
		t.Fatalf("expected recurring learning lapses to emit at least 1 procedural skill proposal")
	}

	// Verify pinned old episodic memory survived untouched.
	activeAfter, err := st.ListAIMemories(ctx, domain.ListAIMemoriesFilter{
		ScopeKind: domain.AIMemoryScopeWorkspace,
		ScopeID:   ws.ID,
		Status:    domain.AIMemoryStatusActive,
	})
	if err != nil {
		t.Fatal(err)
	}
	pinnedSurvived := false
	for _, m := range activeAfter {
		if m.ID == pinnedOld.ID {
			pinnedSurvived = true
		}
	}
	if !pinnedSurvived {
		t.Fatalf("pinned episodic memory must survive consolidation")
	}

	// Human-in-the-loop promotion of proposal -> active procedural rule.
	prop := report.Proposals[0]
	promoted, err := st.ApproveProceduralProposal(ctx, domain.ApproveProceduralProposalRequest{
		ScopeKind:     prop.ScopeKind,
		ScopeID:       prop.ScopeID,
		SubjectKey:    prop.SubjectKey,
		SuggestedRule: prop.SuggestedRule,
		Pinned:        true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if promoted.Tier != domain.AIMemoryTierProcedural || !promoted.Pinned {
		t.Fatalf("expected promoted procedural pinned memory, got %+v", promoted)
	}

	// Diagnostics snapshot reflects active/superseded/retracted counts and cleared proposal.
	diag, err := st.GetAIDiagnostics(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if diag.SupersededMemories < 1 || diag.RetractedMemories < 3 || diag.MemoriesByTier[domain.AIMemoryTierProcedural] < 1 {
		t.Fatalf("unexpected diagnostics snapshot: %+v", diag)
	}
}
