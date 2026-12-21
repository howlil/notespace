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
	calls  atomic.Int32
	output string
}

func (f *fakeAIProvider) DetectProviders(context.Context) []domain.AIProviderStatus {
	return []domain.AIProviderStatus{
		{ID: domain.ProviderCodex, DisplayName: "Codex CLI", Available: true, Version: "test-1.0"},
	}
}

func (f *fakeAIProvider) Generate(_ context.Context, _ domain.AIGenerateRequest) (domain.AIGenerateResult, error) {
	f.calls.Add(1)
	return domain.AIGenerateResult{RawOutput: f.output, Duration: 12 * time.Millisecond}, nil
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

	// 1. Detect providers.
	provRes := call(t, api, http.MethodGet, "/api/ai/providers", nil)
	expect(t, provRes, http.StatusOK)
	if !strings.Contains(provRes.Body.String(), `"codex"`) {
		t.Fatalf("expected codex provider in %s", provRes.Body.String())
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
	for _, want := range []string{"event: stage", `"retrieving"`, "event: evidence", `"generating"`, `"verifying"`, "event: message", `"supported"`} {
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
}
