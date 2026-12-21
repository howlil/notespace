package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
)

func (h *Handler) ListAIProviders(w http.ResponseWriter, r *http.Request) {
	if h.deps.AI == nil {
		transport.SendJSON(w, http.StatusOK, map[string]any{"providers": []domain.AIProviderStatus{}})
		return
	}
	providers := h.deps.AI.DetectProviders(r.Context())
	transport.SendJSON(w, http.StatusOK, map[string]any{"providers": providers})
}

func (h *Handler) ListAIConversations(w http.ResponseWriter, r *http.Request) {
	items, err := h.deps.Library.ListAIConversations(r.Context())
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, map[string]any{"conversations": items})
}

func (h *Handler) CreateAIConversation(w http.ResponseWriter, r *http.Request) {
	var req domain.CreateAIConversationRequest
	if !transport.DecodeJSON(w, r, &req) {
		return
	}
	conv, err := h.deps.Library.CreateAIConversation(r.Context(), req)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusCreated, conv)
}

func (h *Handler) GetAIConversation(w http.ResponseWriter, r *http.Request) {
	detail, err := h.deps.Library.GetAIConversation(r.Context(), r.PathValue("id"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, detail)
}

func (h *Handler) DeleteAIConversation(w http.ResponseWriter, r *http.Request) {
	if err := h.deps.Library.DeleteAIConversation(r.Context(), r.PathValue("id")); err != nil {
		transport.Fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) AskAIConversation(w http.ResponseWriter, r *http.Request) {
	convID := strings.TrimSpace(r.PathValue("id"))
	var rawReq domain.AskAIRequest
	if !transport.DecodeJSON(w, r, &rawReq) {
		return
	}
	req, err := domain.ValidateAskAIRequest(rawReq)
	if err != nil {
		transport.Fail(w, err)
		return
	}

	detail, err := h.deps.Library.GetAIConversation(r.Context(), convID)
	if err != nil {
		transport.Fail(w, err)
		return
	}

	wantsSSE := strings.Contains(r.Header.Get("Accept"), "text/event-stream")
	var flusher http.Flusher
	sseStarted := false
	emitSSE := func(event string, payload any) {
		if !wantsSSE {
			return
		}
		if !sseStarted {
			w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("X-Accel-Buffering", "no")
			flusher, _ = w.(http.Flusher)
			sseStarted = true
		}
		data, err := json.Marshal(payload)
		if err != nil {
			return
		}
		_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data)
		if flusher != nil {
			flusher.Flush()
		}
	}
	failAsk := func(err error) {
		if sseStarted {
			emitSSE("error", map[string]string{"error": err.Error()})
			return
		}
		transport.Fail(w, err)
	}

	// Stage 1: Retrieve evidence strictly inside scope.
	emitSSE("stage", map[string]string{"stage": "retrieving"})
	var retrieval domain.RetrieveResponse
	if req.Scope.Mode != domain.ScopeGeneral {
		retrieval, err = h.deps.Library.Retrieve(r.Context(), domain.RetrieveRequest{
			Query: req.Question,
			Scope: req.Scope,
			Limit: req.Limit,
		})
		if err != nil {
			failAsk(err)
			return
		}
	} else {
		retrieval = domain.RetrieveResponse{
			Query:    req.Question,
			Scope:    req.Scope,
			Evidence: []domain.EvidenceChunk{},
		}
	}
	emitSSE("evidence", map[string]any{
		"evidence":            retrieval.Evidence,
		"hasSufficientSignal": retrieval.HasSufficientSignal,
		"stats":               retrieval.Stats,
	})

	// Resolve provider preference.
	providerID := req.ProviderID
	if providerID == "" {
		providerID = detail.Conversation.ProviderID
	}
	modelName := req.ModelName
	if modelName == "" {
		modelName = detail.Conversation.ModelName
	}

	// Layer 5a: Pre-LLM abstention gate for strict library scopes when retrieval found insufficient evidence.
	isStrictGrounded := req.Scope.Mode == domain.ScopeSelected ||
		req.Scope.Mode == domain.ScopeWhiteboard ||
		req.Scope.Mode == domain.ScopeLibrary
	if isStrictGrounded && (len(retrieval.Evidence) == 0 || !retrieval.HasSufficientSignal) {
		emitSSE("stage", map[string]string{"stage": "verifying"})
		abstained := domain.BuildPreLLMAbstention(req.Scope, retrieval.Evidence)
		conv, userMsg, asstMsg, saveErr := h.deps.Library.SaveAIExchange(
			r.Context(), convID, req.Scope, providerID, modelName, req.Question, abstained,
		)
		if saveErr != nil {
			failAsk(saveErr)
			return
		}
		resp := domain.AIAskResponse{
			Conversation:     conv,
			UserMessage:      userMsg,
			AssistantMessage: asstMsg,
			Evidence:         retrieval.Evidence,
			RetrievalStats:   retrieval.Stats,
		}
		if sseStarted {
			emitSSE("message", resp)
			return
		}
		transport.SendJSON(w, http.StatusOK, resp)
		return
	}

	if h.deps.AI == nil {
		failAsk(domain.ErrAIProviderUnavailable)
		return
	}
	if providerID == "" {
		for _, p := range h.deps.AI.DetectProviders(r.Context()) {
			if p.Available {
				providerID = p.ID
				break
			}
		}
	}
	if providerID == "" {
		failAsk(domain.ErrAIProviderUnavailable)
		return
	}

	// Stage 2: Invoke sandboxed CLI provider.
	emitSSE("stage", map[string]any{"stage": "generating", "providerId": providerID})
	prompt := domain.BuildGroundedPrompt(req.Question, req.Scope, retrieval.Evidence, detail.Messages)
	genResult, err := h.deps.AI.Generate(r.Context(), domain.AIGenerateRequest{
		ProviderID: providerID,
		Model:      modelName,
		Prompt:     prompt,
	})
	if err != nil {
		failAsk(err)
		return
	}

	// Stage 3: Layer 4 deterministic verification against live freshness state (fail-closed).
	emitSSE("stage", map[string]string{"stage": "verifying"})
	freshness, err := h.deps.Library.CheckEvidenceFreshness(r.Context(), retrieval.Evidence)
	if err != nil {
		failAsk(err)
		return
	}
	verified := domain.VerifyAIResponse(genResult.RawOutput, req.Scope, retrieval.Evidence, freshness)

	conv, userMsg, asstMsg, err := h.deps.Library.SaveAIExchange(
		r.Context(), convID, req.Scope, providerID, modelName, req.Question, verified,
	)
	if err != nil {
		failAsk(err)
		return
	}

	resp := domain.AIAskResponse{
		Conversation:     conv,
		UserMessage:      userMsg,
		AssistantMessage: asstMsg,
		Evidence:         retrieval.Evidence,
		RetrievalStats:   retrieval.Stats,
		GenerateMs:       genResult.Duration.Milliseconds(),
	}
	if sseStarted {
		emitSSE("message", resp)
		return
	}
	transport.SendJSON(w, http.StatusOK, resp)
}
