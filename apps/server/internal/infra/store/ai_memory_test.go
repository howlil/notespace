package store

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func TestAIMemory_BiTemporalInvalidation_Reinforcement_AndScopeIsolation(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "ai-memory.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	wsA, err := st.CreateWorkspace(ctx, "Workspace A")
	if err != nil {
		t.Fatal(err)
	}
	wsB, err := st.CreateWorkspace(ctx, "Workspace B")
	if err != nil {
		t.Fatal(err)
	}

	// 1. Insert initial semantic memory in Workspace A.
	m1, err := st.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
		Tier:       domain.AIMemoryTierSemantic,
		ScopeKind:  domain.AIMemoryScopeWorkspace,
		ScopeID:    wsA.ID,
		SubjectKey: "database_port",
		Content:    "Database port is 3306",
		Importance: 0.8,
	})
	if err != nil {
		t.Fatal(err)
	}
	if m1.Status != domain.AIMemoryStatusActive || m1.ValidFrom == "" || m1.ValidTo != "" {
		t.Fatalf("unexpected initial memory state: %+v", m1)
	}

	// 2. Duplicate upsert reinforces access_count & stability instead of duplicating rows.
	m1Reinforced, err := st.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
		Tier:       domain.AIMemoryTierSemantic,
		ScopeKind:  domain.AIMemoryScopeWorkspace,
		ScopeID:    wsA.ID,
		SubjectKey: "database_port",
		Content:    "database port is 3306",
	})
	if err != nil {
		t.Fatal(err)
	}
	if m1Reinforced.ID != m1.ID || m1Reinforced.AccessCount != 1 || m1Reinforced.Stability <= m1.Stability {
		t.Fatalf("expected reinforcement on duplicate content, got %+v", m1Reinforced)
	}

	// 3. Contradictory update on same subject_key supersedes old memory bi-temporally.
	m2, err := st.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
		Tier:       domain.AIMemoryTierSemantic,
		ScopeKind:  domain.AIMemoryScopeWorkspace,
		ScopeID:    wsA.ID,
		SubjectKey: "database_port",
		Content:    "Database port is now 5432",
		Importance: 0.9,
	})
	if err != nil {
		t.Fatal(err)
	}
	if m2.ID == m1.ID || m2.Status != domain.AIMemoryStatusActive {
		t.Fatalf("expected new active memory row, got %+v", m2)
	}

	allRows, err := st.ListAIMemories(ctx, domain.ListAIMemoriesFilter{
		ScopeKind: domain.AIMemoryScopeWorkspace,
		ScopeID:   wsA.ID,
		Status:    "all",
	})
	if err != nil {
		t.Fatal(err)
	}
	foundSuperseded := false
	for _, r := range allRows {
		if r.ID == m1.ID {
			if r.Status != domain.AIMemoryStatusSuperseded || r.SupersededBy != m2.ID || r.ValidTo == "" {
				t.Fatalf("expected old row to be bi-temporally superseded by %s, got %+v", m2.ID, r)
			}
			foundSuperseded = true
		}
	}
	if !foundSuperseded {
		t.Fatalf("expected superseded history row preserved for audit")
	}

	// 4. Add a pinned global procedural preference.
	pinnedGlobal, err := st.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
		Tier:       domain.AIMemoryTierProcedural,
		ScopeKind:  domain.AIMemoryScopeGlobal,
		SubjectKey: "response_style",
		Content:    "Always answer concisely with Go code examples",
		Pinned:     true,
		Importance: 0.9,
	})
	if err != nil {
		t.Fatal(err)
	}

	// 5. Retrieve in Workspace A returns pinned global + active new port (5432), NEVER superseded 3306.
	pinnedA, dynA, err := st.RetrieveRelevantMemories(ctx, domain.RetrievalScope{Mode: domain.ScopeWhiteboard, WorkspaceID: wsA.ID}, "What database port do we use?", 5)
	if err != nil {
		t.Fatal(err)
	}
	if len(pinnedA) != 1 || pinnedA[0].ID != pinnedGlobal.ID {
		t.Fatalf("expected pinned global memory in Workspace A, got %+v", pinnedA)
	}
	if len(dynA) != 1 || dynA[0].ID != m2.ID || !strings.Contains(dynA[0].Content, "5432") {
		t.Fatalf("expected only active port 5432 memory in Workspace A, got %+v", dynA)
	}

	// 6. Strict scope isolation: Workspace B sees pinned global, NEVER Workspace A's database port!
	pinnedB, dynB, err := st.RetrieveRelevantMemories(ctx, domain.RetrievalScope{Mode: domain.ScopeWhiteboard, WorkspaceID: wsB.ID}, "What database port do we use?", 5)
	if err != nil {
		t.Fatal(err)
	}
	if len(pinnedB) != 1 || pinnedB[0].ID != pinnedGlobal.ID {
		t.Fatalf("expected pinned global memory in Workspace B, got %+v", pinnedB)
	}
	for _, m := range dynB {
		if m.ScopeID == wsA.ID {
			t.Fatalf("cross-workspace memory leak! Workspace A memory surfaced in Workspace B: %+v", m)
		}
	}

	// 7. Async background worker + flush works cleanly without blocking.
	st.EnqueueAIMemoryExtraction([]domain.CreateAIMemoryRequest{{
		Tier:       domain.AIMemoryTierSemantic,
		ScopeKind:  domain.AIMemoryScopeWorkspace,
		ScopeID:    wsB.ID,
		SubjectKey: "deploy_region",
		Content:    "Workspace B deploys to ap-southeast-1",
	}})
	if err := st.FlushMemoryWorker(ctx); err != nil {
		t.Fatal(err)
	}
	wsBItems, err := st.ListAIMemories(ctx, domain.ListAIMemoriesFilter{
		ScopeKind: domain.AIMemoryScopeWorkspace,
		ScopeID:   wsB.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(wsBItems) != 1 || !strings.Contains(wsBItems[0].Content, "ap-southeast-1") {
		t.Fatalf("expected async queued memory to persist after FlushMemoryWorker, got %+v", wsBItems)
	}
}
