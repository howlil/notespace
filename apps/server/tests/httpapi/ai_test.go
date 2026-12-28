package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi"
	"github.com/howlil/notespace/apps/server/internal/infra/store"
)

type fakeAIProvider struct {
	calls        atomic.Int32
	refreshCalls atomic.Int32
	probeCalls   atomic.Int32
	lastReq      domain.AIGenerateRequest
	output       string
}

func (f *fakeAIProvider) DetectProviders(context.Context) []domain.AIProviderStatus {
	return []domain.AIProviderStatus{
		{
			ID:                    domain.ProviderCodex,
			DisplayName:           "Codex CLI",
			Available:             true,
			ReadinessState:        domain.AIReadinessUnknown,
			ThinkingEfforts:       []string{"low", "medium", "high"},
			DefaultThinkingEffort: "medium",
		},
	}
}

func (f *fakeAIProvider) RefreshProviders(ctx context.Context) []domain.AIProviderStatus {
	f.refreshCalls.Add(1)
	return f.DetectProviders(ctx)
}

func (f *fakeAIProvider) ProbeProvider(_ context.Context, id domain.CLIProviderID, _ bool) (domain.AIProviderStatus, error) {
	if !domain.ValidCLIProviderID(id) {
		return domain.AIProviderStatus{}, domain.ErrAIInvalid
	}
	f.probeCalls.Add(1)
	return domain.AIProviderStatus{
		ID:                    id,
		DisplayName:           "Codex CLI",
		Available:             true,
		Version:               "test-1.0",
		ReadinessState:        domain.AIReadinessReady,
		ThinkingEfforts:       []string{"low", "medium", "high"},
		DefaultThinkingEffort: "medium",
	}, nil
}

func (f *fakeAIProvider) Generate(_ context.Context, req domain.AIGenerateRequest) (domain.AIGenerateResult, error) {
	f.calls.Add(1)
	f.lastReq = req
	return domain.AIGenerateResult{RawOutput: f.output, Duration: 12 * time.Millisecond}, nil
}

func (f *fakeAIProvider) GenerateStream(_ context.Context, req domain.AIGenerateRequest, onEvent domain.AIStreamCallback) (domain.AIGenerateResult, error) {
	f.calls.Add(1)
	f.lastReq = req
	usage := &domain.AIUsageSnapshot{InputTokens: 80, OutputTokens: 24, TTFTMs: 5}
	if onEvent != nil {
		onEvent(domain.AIStreamEvent{Kind: "activity", Activity: "Reasoning…"})
		onEvent(domain.AIStreamEvent{Kind: "thought", Thought: "Checking idempotency key constraint"})
		onEvent(domain.AIStreamEvent{Kind: "delta", Delta: "streaming-chunk"})
		onEvent(domain.AIStreamEvent{Kind: "usage", Usage: usage})
	}
	return domain.AIGenerateResult{
		RawOutput: f.output,
		Duration:  12 * time.Millisecond,
		TTFTMs:    5,
		Usage:     usage,
	}, nil
}

func TestHTTPAPI_AIConversation_GroundedSSE_Abstain_AndStaleCitation(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "http-ai.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	fakeAI := &fakeAIProvider{}
	api := httpapi.WithSameOriginMutations(httpapi.New(httpapi.Dependencies{
		Library: st,
		Icons:   testIconSource{},
		AI:      fakeAI,
	}))

	// Seed a Doc v2 card.
	doc, err := json.Marshal(domain.DocV2{
		Type:    "doc",
		Version: domain.DocV2Version,
		Content: []domain.DocNode{
			{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b_title"}, Content: []domain.DocNode{{Type: "text", Text: "Idempotency"}}},
			{Type: "paragraph", Attrs: map[string]any{"blockId": "b_body"}, Content: []domain.DocNode{{Type: "text", Text: "Simpan Idempotency-Key dengan unique constraint agar retry pembayaran aman."}}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	createdNoteRes := call(t, api, http.MethodPost, "/api/notes", domain.CreateNoteRequest{Document: doc})
	expect(t, createdNoteRes, http.StatusCreated)
	var note domain.Note
	if err := json.Unmarshal(createdNoteRes.Body.Bytes(), &note); err != nil {
		t.Fatal(err)
	}

	// 1. Detect providers (fast catalog), refresh, and probe single provider.
	provRes := call(t, api, http.MethodGet, "/api/ai/providers", nil)
	expect(t, provRes, http.StatusOK)
	if !strings.Contains(provRes.Body.String(), `"codex"`) {
		t.Fatalf("expected codex provider in %s", provRes.Body.String())
	}
	refreshRes := call(t, api, http.MethodGet, "/api/ai/providers?refresh=1", nil)
	expect(t, refreshRes, http.StatusOK)
	if fakeAI.refreshCalls.Load() != 1 {
		t.Fatalf("expected refresh=1 to invoke RefreshProviders, got %d", fakeAI.refreshCalls.Load())
	}
	probeRes := call(t, api, http.MethodPost, "/api/ai/providers/codex/probe?force=1", nil)
	expect(t, probeRes, http.StatusOK)
	if !strings.Contains(probeRes.Body.String(), `"ready"`) || fakeAI.probeCalls.Load() != 1 {
		t.Fatalf("unexpected probe response (%d calls): %s", fakeAI.probeCalls.Load(), probeRes.Body.String())
	}
	badProbeRes := call(t, api, http.MethodPost, "/api/ai/providers/not-a-cli/probe", nil)
	expect(t, badProbeRes, http.StatusBadRequest)
	warmRes := call(t, api, http.MethodPost, "/api/ai/providers/codex/warm", nil)
	expect(t, warmRes, http.StatusNoContent)
	limitsRes := call(t, api, http.MethodGet, "/api/ai/providers/codex/limits", nil)
	expect(t, limitsRes, http.StatusOK)
	if !strings.Contains(limitsRes.Body.String(), `"limits"`) {
		t.Fatalf("expected limits payload, got %s", limitsRes.Body.String())
	}

	// 2. Create conversation.
	convRes := call(t, api, http.MethodPost, "/api/ai/conversations", domain.CreateAIConversationRequest{
		Scope:      domain.RetrievalScope{Mode: domain.ScopeLibrary},
		ProviderID: domain.ProviderCodex,
	})
	expect(t, convRes, http.StatusCreated)
	var conv domain.AIConversation
	if err := json.Unmarshal(convRes.Body.Bytes(), &conv); err != nil {
		t.Fatal(err)
	}

	// 3. Pre-LLM abstention when topic does not exist in library (0 CLI calls!).
	abstainRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/ask", domain.AskAIRequest{
		Question: "Bagaimana konfigurasi Spring Boot Kubernetes operator?",
		Scope:    domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	expect(t, abstainRes, http.StatusOK)
	var abstainPayload domain.AIAskResponse
	if err := json.Unmarshal(abstainRes.Body.Bytes(), &abstainPayload); err != nil {
		t.Fatal(err)
	}
	if abstainPayload.AssistantMessage.Status != domain.AIStatusInsufficient {
		t.Fatalf("expected pre-LLM insufficient status, got %q", abstainPayload.AssistantMessage.Status)
	}
	if fakeAI.calls.Load() != 0 {
		t.Fatalf("expected 0 CLI calls on pre-LLM abstention, got %d", fakeAI.calls.Load())
	}

	// 4. Grounded ask over SSE emits stage events + verified message with [E1] citation.
	fakeAI.output = "```json\n" + `{
		"status": "supported",
		"claims": [{"text": "Simpan Idempotency-Key dengan unique constraint agar retry pembayaran aman.", "evidence": ["E1"], "quote": "Idempotency-Key dengan unique constraint"}],
		"missingInformation": []
	}` + "\n```"
	bodyBytes, _ := json.Marshal(domain.AskAIRequest{
		Question: "Gimana cara retry pembayaran aman dengan Idempotency-Key?",
		Scope:    domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	sseReq := httptest.NewRequest(http.MethodPost, "/api/ai/conversations/"+conv.ID+"/ask", bytes.NewReader(bodyBytes))
	sseReq.Header.Set("Content-Type", "application/json")
	sseReq.Header.Set("Accept", "text/event-stream")
	sseRec := httptest.NewRecorder()
	api.ServeHTTP(sseRec, sseReq)
	expect(t, sseRec, http.StatusOK)
	sseBody := sseRec.Body.String()
	for _, want := range []string{
		"event: stage", `"retrieving"`,
		"event: step", `"preparing"`, `"connecting"`, `"reasoning"`, `"drafting"`,
		"event: evidence", `"generating"`, "event: activity",
		"event: thought", "Checking idempotency key constraint",
		"event: delta", "event: usage", `"verifying"`, "event: message", `"supported"`,
	} {
		if !strings.Contains(sseBody, want) {
			t.Fatalf("SSE stream missing %q:\n%s", want, sseBody)
		}
	}
	if fakeAI.calls.Load() != 1 {
		t.Fatalf("expected 1 CLI call, got %d", fakeAI.calls.Load())
	}

	// 5. Fail-closed on hallucinated citation with ZERO retries.
	fakeAI.output = `{"status":"supported","claims":[{"text":"Fake claim","evidence":["E99"]}],"missingInformation":[]}`
	failRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/ask", domain.AskAIRequest{
		Question: "Apa itu Idempotency-Key?",
		Scope:    domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	expect(t, failRes, http.StatusOK)
	var failPayload domain.AIAskResponse
	if err := json.Unmarshal(failRes.Body.Bytes(), &failPayload); err != nil {
		t.Fatal(err)
	}
	if failPayload.AssistantMessage.Status != domain.AIStatusInsufficient || len(failPayload.AssistantMessage.Citations) != 0 {
		t.Fatalf("expected fail-closed insufficient on hallucinated citation, got %+v", failPayload.AssistantMessage)
	}
	if fakeAI.calls.Load() != 2 {
		t.Fatalf("expected zero automatic retries (total 2 calls), got %d", fakeAI.calls.Load())
	}

	// 6. Editing the cited note causes GET conversation to flag old citation as isStale=true.
	updatedDoc, _ := json.Marshal(domain.DocV2{
		Type:    "doc",
		Version: domain.DocV2Version,
		Content: []domain.DocNode{
			{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b_title"}, Content: []domain.DocNode{{Type: "text", Text: "Idempotency"}}},
			{Type: "paragraph", Attrs: map[string]any{"blockId": "b_body"}, Content: []domain.DocNode{{Type: "text", Text: "Updated guidance for Idempotency-Key."}}},
		},
	})
	updRes := call(t, api, http.MethodPut, "/api/notes/"+note.ID, domain.UpdateNoteRequest{
		ExpectedRevision: note.Revision,
		Document:         updatedDoc,
	})
	expect(t, updRes, http.StatusOK)

	detailRes := call(t, api, http.MethodGet, "/api/ai/conversations/"+conv.ID, nil)
	expect(t, detailRes, http.StatusOK)
	var detail domain.AIConversationDetail
	if err := json.Unmarshal(detailRes.Body.Bytes(), &detail); err != nil {
		t.Fatal(err)
	}
	foundStale := false
	for _, msg := range detail.Messages {
		for _, cit := range msg.Citations {
			if cit.NoteID == note.ID && cit.IsStale {
				foundStale = true
			}
		}
	}
	if !foundStale {
		t.Fatalf("expected citation to be flagged isStale=true after editing note, got %+v", detail.Messages)
	}

	// 7. Fork conversation up to the second message preserves original and creates independent copy.
	if len(detail.Messages) < 2 {
		t.Fatalf("expected at least 2 messages for fork test, got %d", len(detail.Messages))
	}
	forkRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/fork", domain.ForkAIConversationRequest{
		UpToMessageID: detail.Messages[1].ID,
	})
	expect(t, forkRes, http.StatusCreated)
	var forked domain.AIConversationDetail
	if err := json.Unmarshal(forkRes.Body.Bytes(), &forked); err != nil {
		t.Fatal(err)
	}
	if forked.Conversation.ID == conv.ID || len(forked.Messages) != 2 {
		t.Fatalf("unexpected forked conversation: id=%q msgs=%d", forked.Conversation.ID, len(forked.Messages))
	}

	// 8. Edit & rerun with truncateFromMessageId atomically replaces target turn on forked conversation.
	fakeAI.output = `{"status":"general","claims":[],"generalClaims":[{"text":"Edited answer"}],"missingInformation":[]}`
	rerunRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+forked.Conversation.ID+"/ask", domain.AskAIRequest{
		Question:              "Edited general question",
		Scope:                 domain.RetrievalScope{Mode: domain.ScopeGeneral},
		TruncateFromMessageID: forked.Messages[0].ID,
	})
	expect(t, rerunRes, http.StatusOK)
	afterRerunRes := call(t, api, http.MethodGet, "/api/ai/conversations/"+forked.Conversation.ID, nil)
	expect(t, afterRerunRes, http.StatusOK)
	var afterRerun domain.AIConversationDetail
	if err := json.Unmarshal(afterRerunRes.Body.Bytes(), &afterRerun); err != nil {
		t.Fatal(err)
	}
	if len(afterRerun.Messages) != 2 || afterRerun.Messages[0].ContentText != "Edited general question" || afterRerun.Messages[1].ContentText != "Edited answer" {
		t.Fatalf("unexpected messages after atomic edit/rerun: %+v", afterRerun.Messages)
	}
}

func TestHTTPAPI_AIConversation_SelectedDirectScopeAndVisionAttachment(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "http-ai-slice1.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	fakeAI := &fakeAIProvider{}
	api := httpapi.WithSameOriginMutations(httpapi.New(httpapi.Dependencies{
		Library: st,
		Icons:   testIconSource{},
		AI:      fakeAI,
	}))

	doc, _ := json.Marshal(domain.DocV2{
		Type:    "doc",
		Version: domain.DocV2Version,
		Content: []domain.DocNode{
			{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b1"}, Content: []domain.DocNode{{Type: "text", Text: "WAL Mode"}}},
			{Type: "paragraph", Attrs: map[string]any{"blockId": "b2"}, Content: []domain.DocNode{{Type: "text", Text: "SQLite uses WAL with synchronous=FULL and busy_timeout=5000."}}},
		},
	})
	noteRes := call(t, api, http.MethodPost, "/api/notes", domain.CreateNoteRequest{Document: doc})
	expect(t, noteRes, http.StatusCreated)
	var note domain.Note
	_ = json.Unmarshal(noteRes.Body.Bytes(), &note)

	convRes := call(t, api, http.MethodPost, "/api/ai/conversations", domain.CreateAIConversationRequest{
		Scope:      domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{note.ID}},
		ProviderID: domain.ProviderCodex,
	})
	expect(t, convRes, http.StatusCreated)
	var conv domain.AIConversation
	_ = json.Unmarshal(convRes.Body.Bytes(), &conv)

	// 1. Holistic summary query on Selected scope must NOT falsely abstain (uses direct_scope).
	fakeAI.output = `{"status":"supported","claims":[{"text":"Catatan ini membahas SQLite WAL dengan synchronous=FULL.","evidence":["E1"],"quote":"SQLite uses WAL with synchronous=FULL"}],"missingInformation":[]}`
	sumRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/ask", domain.AskAIRequest{
		Question: "rangkum catatan ini",
		Scope:    domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{note.ID}},
	})
	expect(t, sumRes, http.StatusOK)
	var sumPayload domain.AIAskResponse
	_ = json.Unmarshal(sumRes.Body.Bytes(), &sumPayload)
	if sumPayload.AssistantMessage.Status != domain.AIStatusSupported || sumPayload.RetrievalStats.RetrievalStrategy != "direct_scope" {
		t.Fatalf("expected direct_scope supported answer, got status=%q strategy=%q", sumPayload.AssistantMessage.Status, sumPayload.RetrievalStats.RetrievalStrategy)
	}

	// 2. Multi-turn follow-up ("jelasin poin itu lebih detail") condenses prior WAL turn context instead of abstaining.
	fakeAI.output = `{"status":"supported","claims":[{"text":"WAL menggunakan busy_timeout=5000.","evidence":["E1"],"quote":"busy_timeout=5000"}],"missingInformation":[]}`
	followRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/ask", domain.AskAIRequest{
		Question: "jelasin poin itu lebih detail",
		Scope:    domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	expect(t, followRes, http.StatusOK)
	var followPayload domain.AIAskResponse
	_ = json.Unmarshal(followRes.Body.Bytes(), &followPayload)
	if followPayload.AssistantMessage.Status != domain.AIStatusSupported || followPayload.RetrievalStats.EffectiveQuery == "" {
		t.Fatalf("expected multi-turn follow-up to condense query and succeed, got status=%q stats=%+v", followPayload.AssistantMessage.Status, followPayload.RetrievalStats)
	}

	// 3. Strict library mode with PNG attachment and 0 text hits must NOT abstain; verifies IMG1 citation.
	minimalPNG := "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=="
	fakeAI.output = `{"status":"supported","claims":[{"text":"Diagram menunjukkan panah dari Browser ke Go Server.","evidence":["IMG1"]}],"missingInformation":[]}`
	visRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/ask", domain.AskAIRequest{
		Question: "Jelaskan alur diagram kubernetes ini",
		Scope:    domain.RetrievalScope{Mode: domain.ScopeLibrary},
		Attachments: []domain.AIAttachmentInput{
			{Label: "Architecture Diagram", MimeType: "image/png", DataBase64: minimalPNG},
		},
	})
	expect(t, visRes, http.StatusOK)
	var visPayload domain.AIAskResponse
	_ = json.Unmarshal(visRes.Body.Bytes(), &visPayload)
	if visPayload.AssistantMessage.Status != domain.AIStatusSupported || len(visPayload.AssistantMessage.Citations) != 1 || visPayload.AssistantMessage.Citations[0].EvidenceLabel != "IMG1" {
		t.Fatalf("expected verified IMG1 citation, got status=%q citations=%+v", visPayload.AssistantMessage.Status, visPayload.AssistantMessage.Citations)
	}
}

type scriptedAIProvider struct {
	fakeAIProvider
	outputs []string
}

func (s *scriptedAIProvider) Generate(ctx context.Context, req domain.AIGenerateRequest) (domain.AIGenerateResult, error) {
	idx := int(s.calls.Add(1)) - 1
	s.lastReq = req
	out := s.output
	if idx < len(s.outputs) {
		out = s.outputs[idx]
	}
	return domain.AIGenerateResult{RawOutput: out, Duration: 10 * time.Millisecond}, nil
}

func TestHTTPAPI_AIConversation_MultiHop_BilingualCRAG_AndHighAccuracyRepair(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "http-ai-crag.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	scriptedAI := &scriptedAIProvider{}
	api := httpapi.WithSameOriginMutations(httpapi.New(httpapi.Dependencies{
		Library: st,
		Icons:   testIconSource{},
		AI:      scriptedAI,
	}))

	// Seed two distinct cards for multi-hop comparison + bilingual CRAG tests.
	docSQLite, _ := json.Marshal(domain.DocV2{
		Type:    "doc",
		Version: domain.DocV2Version,
		Content: []domain.DocNode{
			{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "sq1"}, Content: []domain.DocNode{{Type: "text", Text: "SQLite Storage Architecture"}}},
			{Type: "paragraph", Attrs: map[string]any{"blockId": "sq2"}, Content: []domain.DocNode{{Type: "text", Text: "SQLite uses single-writer WAL storage with MaxOpenConns=1 for embedded concurrency."}}},
		},
	})
	docPostgres, _ := json.Marshal(domain.DocV2{
		Type:    "doc",
		Version: domain.DocV2Version,
		Content: []domain.DocNode{
			{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "pg1"}, Content: []domain.DocNode{{Type: "text", Text: "PostgreSQL Concurrency"}}},
			{Type: "paragraph", Attrs: map[string]any{"blockId": "pg2"}, Content: []domain.DocNode{{Type: "text", Text: "PostgreSQL supports multi-writer MVCC concurrency across network connections."}}},
		},
	})
	resSQLite := call(t, api, http.MethodPost, "/api/notes", domain.CreateNoteRequest{Document: docSQLite})
	expect(t, resSQLite, http.StatusCreated)
	var noteSQLite domain.Note
	_ = json.Unmarshal(resSQLite.Body.Bytes(), &noteSQLite)

	resPostgres := call(t, api, http.MethodPost, "/api/notes", domain.CreateNoteRequest{Document: docPostgres})
	expect(t, resPostgres, http.StatusCreated)
	var notePostgres domain.Note
	_ = json.Unmarshal(resPostgres.Body.Bytes(), &notePostgres)

	convRes := call(t, api, http.MethodPost, "/api/ai/conversations", domain.CreateAIConversationRequest{
		Scope:      domain.RetrievalScope{Mode: domain.ScopeLibrary},
		ProviderID: domain.ProviderCodex,
	})
	expect(t, convRes, http.StatusCreated)
	var conv domain.AIConversation
	_ = json.Unmarshal(convRes.Body.Bytes(), &conv)

	// 1. Multi-hop comparison query retrieves BOTH SQLite and PostgreSQL notes in one balanced turn.
	scriptedAI.outputs = []string{
		`{"status":"supported","claims":[
			{"text":"SQLite menggunakan single-writer WAL.","evidence":["E1"],"quote":"single-writer WAL"},
			{"text":"PostgreSQL mendukung multi-writer MVCC.","evidence":["E2"],"quote":"multi-writer MVCC"}
		],"missingInformation":[]}`,
	}
	cmpRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/ask", domain.AskAIRequest{
		Question: "Bandingkan SQLite dan PostgreSQL untuk concurrency",
		Scope:    domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	expect(t, cmpRes, http.StatusOK)
	var cmpPayload domain.AIAskResponse
	_ = json.Unmarshal(cmpRes.Body.Bytes(), &cmpPayload)
	seenNotes := map[string]bool{}
	for _, ev := range cmpPayload.Evidence {
		seenNotes[ev.NoteID] = true
	}
	if !seenNotes[noteSQLite.ID] || !seenNotes[notePostgres.ID] {
		t.Fatalf("expected multi-hop comparison to retrieve both SQLite and PostgreSQL notes, got evidence=%+v", cmpPayload.Evidence)
	}
	hasMultiHop := false
	for _, ch := range cmpPayload.RetrievalStats.ActiveChannels {
		if ch == "multi_hop" {
			hasMultiHop = true
		}
	}
	if !hasMultiHop {
		t.Fatalf("expected multi_hop active channel, got %v", cmpPayload.RetrievalStats.ActiveChannels)
	}

	// 2. Bilingual CRAG fallback: Indonesian query ("arsitektur penyimpanan") hits English "Storage Architecture" note.
	scriptedAI.calls.Store(0)
	scriptedAI.outputs = []string{
		`{"status":"supported","claims":[{"text":"SQLite menggunakan WAL storage dengan MaxOpenConns=1.","evidence":["E1"],"quote":"WAL storage with MaxOpenConns=1"}],"missingInformation":[]}`,
	}
	biRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/ask", domain.AskAIRequest{
		Question: "Jelaskan arsitektur penyimpanan embedded?",
		Scope:    domain.RetrievalScope{Mode: domain.ScopeLibrary},
	})
	expect(t, biRes, http.StatusOK)
	var biPayload domain.AIAskResponse
	_ = json.Unmarshal(biRes.Body.Bytes(), &biPayload)
	if biPayload.AssistantMessage.Status != domain.AIStatusSupported || len(biPayload.Evidence) == 0 {
		t.Fatalf("expected bilingual CRAG fallback to find English storage note, got status=%q stats=%+v", biPayload.AssistantMessage.Status, biPayload.RetrievalStats)
	}

	// 3. High Accuracy Mode: 1x grounded repair recovers from bad citation using deterministic verifier diagnostics.
	scriptedAI.calls.Store(0)
	scriptedAI.outputs = []string{
		// First draft hallucinates invalid ID [E99].
		`{"status":"supported","claims":[{"text":"SQLite uses WAL.","evidence":["E99"],"quote":"single-writer WAL"}],"missingInformation":[]}`,
		// Grounded repair pass fixes it to [E1].
		`{"status":"supported","claims":[{"text":"SQLite uses single-writer WAL storage.","evidence":["E1"],"quote":"single-writer WAL storage"}],"missingInformation":[]}`,
		// High-accuracy entailment critic approves claim 0.
		`{"verdicts":[{"index":0,"verdict":"ENTAILED"}]}`,
	}
	highRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/ask", domain.AskAIRequest{
		Question:     "Bagaimana SQLite WAL bekerja?",
		Scope:        domain.RetrievalScope{Mode: domain.ScopeLibrary},
		AccuracyMode: domain.AIAccuracyModeHigh,
	})
	expect(t, highRes, http.StatusOK)
	var highPayload domain.AIAskResponse
	_ = json.Unmarshal(highRes.Body.Bytes(), &highPayload)
	if highPayload.AssistantMessage.Status != domain.AIStatusSupported || len(highPayload.AssistantMessage.Citations) != 1 {
		t.Fatalf("expected high-accuracy grounded repair to recover valid E1 citation, got status=%q msg=%+v", highPayload.AssistantMessage.Status, highPayload.AssistantMessage)
	}
	if scriptedAI.calls.Load() != 3 {
		t.Fatalf("expected 3 calls (draft + 1x grounded repair + entailment critic), got %d", scriptedAI.calls.Load())
	}
}
