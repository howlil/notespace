package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi"
	"github.com/howlil/notespace/apps/server/internal/infra/store"
)

func TestHTTPAPI_AIMemories_CRUD_PromptInjection_AndMemoryPaused(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "http-ai-memory.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	fakeAI := &fakeAIProvider{
		output: `{"status":"general","claims":[],"generalClaims":[{"text":"Noted with Go examples."}],"missingInformation":[]}`,
	}
	api := httpapi.WithSameOriginMutations(httpapi.New(httpapi.Dependencies{
		Library: st,
		Icons:   testIconSource{},
		AI:      fakeAI,
	}))

	// 1. Create a pinned procedural memory via POST /api/ai/memories.
	createRes := call(t, api, http.MethodPost, "/api/ai/memories", domain.CreateAIMemoryRequest{
		Tier:       domain.AIMemoryTierProcedural,
		ScopeKind:  domain.AIMemoryScopeGlobal,
		SubjectKey: "coding_style",
		Content:    "Always prefer concise Go idiomatic examples",
		Pinned:     true,
	})
	expect(t, createRes, http.StatusCreated)
	var created domain.AIMemory
	if err := json.Unmarshal(createRes.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if !created.Pinned || created.Tier != domain.AIMemoryTierProcedural {
		t.Fatalf("unexpected created memory: %+v", created)
	}

	// 2. List memories via GET /api/ai/memories.
	listRes := call(t, api, http.MethodGet, "/api/ai/memories?tier=procedural", nil)
	expect(t, listRes, http.StatusOK)
	if !strings.Contains(listRes.Body.String(), created.ID) {
		t.Fatalf("expected created memory in list response: %s", listRes.Body.String())
	}

	// 3. Patch memory content & pinned flag via PATCH /api/ai/memories/{id}.
	newContent := "Always prefer concise Go + SQLite idiomatic examples"
	patchRes := call(t, api, http.MethodPatch, "/api/ai/memories/"+created.ID, domain.UpdateAIMemoryRequest{
		Content: &newContent,
	})
	expect(t, patchRes, http.StatusOK)
	if !strings.Contains(patchRes.Body.String(), "SQLite") {
		t.Fatalf("expected updated content in patch response: %s", patchRes.Body.String())
	}

	// 4. AskAI injects pinned memory inside <untrusted_memory_data> and respects memoryPaused=true.
	convRes := call(t, api, http.MethodPost, "/api/ai/conversations", domain.CreateAIConversationRequest{
		Scope:      domain.RetrievalScope{Mode: domain.ScopeGeneral},
		ProviderID: domain.ProviderCodex,
	})
	expect(t, convRes, http.StatusCreated)
	var conv domain.AIConversation
	_ = json.Unmarshal(convRes.Body.Bytes(), &conv)

	pausedRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/ask", domain.AskAIRequest{
		Question:     "Remember that my staging port is 8081",
		Scope:        domain.RetrievalScope{Mode: domain.ScopeGeneral},
		MemoryPaused: true,
	})
	expect(t, pausedRes, http.StatusOK)
	if !strings.Contains(fakeAI.lastReq.Prompt, "<untrusted_memory_data>") || !strings.Contains(fakeAI.lastReq.Prompt, "concise Go + SQLite") {
		t.Fatalf("expected pinned memory inside <untrusted_memory_data> in prompt:\n%s", fakeAI.lastReq.Prompt)
	}
	if err := st.FlushMemoryWorker(ctx); err != nil {
		t.Fatal(err)
	}
	semAfterPaused, _ := st.ListAIMemories(ctx, domain.ListAIMemoriesFilter{Tier: domain.AIMemoryTierSemantic})
	if len(semAfterPaused) != 0 {
		t.Fatalf("memoryPaused=true must skip auto memory extraction, got %+v", semAfterPaused)
	}

	// 5. With memoryPaused=false, explicit "Remember that..." extracts asynchronously.
	activeRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/ask", domain.AskAIRequest{
		Question:     "Remember that my staging port is 8081",
		Scope:        domain.RetrievalScope{Mode: domain.ScopeGeneral},
		MemoryPaused: false,
	})
	expect(t, activeRes, http.StatusOK)
	if err := st.FlushMemoryWorker(ctx); err != nil {
		t.Fatal(err)
	}
	semAfterActive, _ := st.ListAIMemories(ctx, domain.ListAIMemoriesFilter{Tier: domain.AIMemoryTierSemantic})
	if len(semAfterActive) != 1 || !strings.Contains(semAfterActive[0].Content, "8081") {
		t.Fatalf("expected async extracted semantic memory with port 8081, got %+v", semAfterActive)
	}

	// 6. Delete memory via DELETE /api/ai/memories/{id}.
	delRes := call(t, api, http.MethodDelete, "/api/ai/memories/"+created.ID, nil)
	expect(t, delRes, http.StatusNoContent)
}

func TestHTTPAPI_AIMemory_Consolidation_Proposals_AndDiagnostics(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "http-ai-consolidate.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	api := httpapi.WithSameOriginMutations(httpapi.New(httpapi.Dependencies{
		Library: st,
		Icons:   testIconSource{},
		AI:      &fakeAIProvider{},
	}))

	// Seed 2 recurring episodic learning gaps so diagnostics surfaces a procedural proposal.
	for _, key := range []string{"learning_gap_mvcc", "learning_gap_wal"} {
		res := call(t, api, http.MethodPost, "/api/ai/memories", domain.CreateAIMemoryRequest{
			Tier:       domain.AIMemoryTierEpisodic,
			ScopeKind:  domain.AIMemoryScopeGlobal,
			SubjectKey: key,
			Content:    "Learning lapse on " + key,
		})
		expect(t, res, http.StatusCreated)
	}

	// 1. GET /api/ai/diagnostics exposes stats and pending proposal.
	diagRes := call(t, api, http.MethodGet, "/api/ai/diagnostics", nil)
	expect(t, diagRes, http.StatusOK)
	var diag domain.AIDiagnosticsSnapshot
	if err := json.Unmarshal(diagRes.Body.Bytes(), &diag); err != nil {
		t.Fatal(err)
	}
	if diag.ActiveMemories != 2 || len(diag.PendingProposals) == 0 {
		t.Fatalf("expected 2 active memories and >=1 pending proposal, got %+v", diag)
	}

	// 2. POST /api/ai/memories/consolidate returns clean ConsolidationReport.
	consRes := call(t, api, http.MethodPost, "/api/ai/memories/consolidate", nil)
	expect(t, consRes, http.StatusOK)
	var report domain.ConsolidationReport
	if err := json.Unmarshal(consRes.Body.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	if report.RanAt == "" || len(report.Proposals) == 0 {
		t.Fatalf("unexpected consolidation report: %+v", report)
	}

	// 3. POST /api/ai/memories/proposals/approve promotes proposal to pinned procedural memory.
	prop := report.Proposals[0]
	approveRes := call(t, api, http.MethodPost, "/api/ai/memories/proposals/approve", domain.ApproveProceduralProposalRequest{
		ScopeKind:     prop.ScopeKind,
		ScopeID:       prop.ScopeID,
		SubjectKey:    prop.SubjectKey,
		SuggestedRule: prop.SuggestedRule,
		Pinned:        true,
	})
	expect(t, approveRes, http.StatusCreated)
	var promoted domain.AIMemory
	if err := json.Unmarshal(approveRes.Body.Bytes(), &promoted); err != nil {
		t.Fatal(err)
	}
	if promoted.Tier != domain.AIMemoryTierProcedural || !promoted.Pinned {
		t.Fatalf("expected pinned procedural rule after approval, got %+v", promoted)
	}
}
