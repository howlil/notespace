package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
)

func (h *Handler) ListAIProviders(w http.ResponseWriter, r *http.Request) {
	if h.deps.AI == nil {
		transport.SendJSON(w, http.StatusOK, map[string]any{"providers": []domain.AIProviderStatus{}})
		return
	}
	var providers []domain.AIProviderStatus
	if r.URL.Query().Get("refresh") == "1" || strings.EqualFold(r.URL.Query().Get("refresh"), "true") {
		providers = h.deps.AI.RefreshProviders(r.Context())
	} else {
		providers = h.deps.AI.DetectProviders(r.Context())
	}
	transport.SendJSON(w, http.StatusOK, map[string]any{"providers": providers})
}

func (h *Handler) ProbeAIProvider(w http.ResponseWriter, r *http.Request) {
	if h.deps.AI == nil {
		transport.Fail(w, domain.ErrAIProviderUnavailable)
		return
	}
	id := domain.CLIProviderID(strings.TrimSpace(r.PathValue("id")))
	if !domain.ValidCLIProviderID(id) {
		transport.Fail(w, domain.ErrAIInvalid)
		return
	}
	force := r.URL.Query().Get("force") == "1" || strings.EqualFold(r.URL.Query().Get("force"), "true")
	status, err := h.deps.AI.ProbeProvider(r.Context(), id, force)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, status)
}

func (h *Handler) WarmAIProvider(w http.ResponseWriter, r *http.Request) {
	if h.deps.AI == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	id := domain.CLIProviderID(strings.TrimSpace(r.PathValue("id")))
	if !domain.ValidCLIProviderID(id) {
		transport.Fail(w, domain.ErrAIInvalid)
		return
	}
	if warmable, ok := h.deps.AI.(domain.WarmableAIProvider); ok {
		if err := warmable.WarmProvider(r.Context(), id); err != nil {
			transport.Fail(w, err)
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) GetAIProviderLimits(w http.ResponseWriter, r *http.Request) {
	if h.deps.AI == nil {
		transport.SendJSON(w, http.StatusOK, map[string]any{"limits": []domain.AIProviderRateLimit{}})
		return
	}
	id := domain.CLIProviderID(strings.TrimSpace(r.PathValue("id")))
	if !domain.ValidCLIProviderID(id) {
		transport.Fail(w, domain.ErrAIInvalid)
		return
	}
	if rl, ok := h.deps.AI.(domain.RateLimitAIProvider); ok {
		limits, err := rl.ProbeRateLimits(r.Context(), id)
		if err != nil {
			transport.Fail(w, err)
			return
		}
		if limits == nil {
			limits = []domain.AIProviderRateLimit{}
		}
		transport.SendJSON(w, http.StatusOK, map[string]any{"limits": limits})
		return
	}
	transport.SendJSON(w, http.StatusOK, map[string]any{"limits": []domain.AIProviderRateLimit{}})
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

func (h *Handler) ForkAIConversation(w http.ResponseWriter, r *http.Request) {
	convID := strings.TrimSpace(r.PathValue("id"))
	var req domain.ForkAIConversationRequest
	if r.ContentLength != 0 {
		if !transport.DecodeJSON(w, r, &req) {
			return
		}
	}
	detail, err := h.deps.Library.ForkAIConversation(r.Context(), convID, req.UpToMessageID)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusCreated, detail)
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

	historyMessages := detail.Messages
	if req.TruncateFromMessageID != "" {
		foundIdx := -1
		for i, m := range detail.Messages {
			if m.ID == req.TruncateFromMessageID {
				foundIdx = i
				break
			}
		}
		if foundIdx < 0 {
			transport.Fail(w, domain.ErrAINotFound)
			return
		}
		historyMessages = detail.Messages[:foundIdx]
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
	emitStep := func(ev domain.AIActivityStepEvent) {
		emitSSE("step", ev)
	}

	// Prefetch independent context engineering inputs (summary, long-term memory, learner mastery)
	// in parallel with retrieval so context assembly adds zero latency on top of Stage 1.
	var (
		existingSummary   *domain.AIConversationSummary
		pinnedMemories    []domain.AIMemory
		retrievedMemories []domain.AIMemory
		learningCtx       *domain.LearningContextForPrompt
		prefetchWG        sync.WaitGroup
	)
	prefetchWG.Add(1)
	go func() {
		defer prefetchWG.Done()
		if req.TruncateFromMessageID == "" {
			if loaded, sumErr := h.deps.Library.GetAIConversationSummary(r.Context(), convID); sumErr == nil {
				existingSummary = loaded
			}
		}
		pinnedMemories, retrievedMemories, _ = h.deps.Library.RetrieveRelevantMemories(r.Context(), req.Scope, req.Question, 5)
		switch req.LearningMode {
		case domain.AILearningModeMentor, domain.AILearningModeQuiz, domain.AILearningModeCheck, domain.AILearningModePath:
			if loadedLC, lcErr := h.deps.Library.BuildLearningContextForScope(r.Context(), req.Scope); lcErr == nil {
				learningCtx = loadedLC
			}
		}
	}()

	// Stage 1: Condense multi-turn follow-up queries and retrieve evidence strictly inside scope.
	emitSSE("stage", map[string]string{"stage": "retrieving"})
	prepStart := time.Now()
	scopeDesc := describeRetrievalScope(req.Scope, len(req.Attachments))
	emitStep(domain.AIActivityStepEvent{
		ID:     "preparing",
		Phase:  "preparing",
		Status: "active",
		Label:  "Understanding question…",
		Detail: scopeDesc,
	})
	var retrieval domain.RetrieveResponse
	isMultiHop := false
	if req.Scope.Mode != domain.ScopeGeneral {
		condensed := domain.CondenseFollowUpQuery(req.Question, historyMessages)
		prepDetail := scopeDesc
		prepMeta := map[string]any{}
		if condensed.Rewritten {
			prepDetail = fmt.Sprintf("%s · Query: %q", scopeDesc, condensed.EffectiveQuery)
			prepMeta["effectiveQuery"] = condensed.EffectiveQuery
		}
		emitStep(domain.AIActivityStepEvent{
			ID:         "preparing",
			Phase:      "preparing",
			Status:     "done",
			Label:      "Understood question",
			Detail:     prepDetail,
			DurationMs: time.Since(prepStart).Milliseconds(),
			Meta:       prepMeta,
		})

		retrieveCtx := domain.WithRetrieveProgress(r.Context(), func(ev domain.RetrieveProgressEvent) {
			emitStep(domain.AIActivityStepEvent{
				ID:         ev.Phase,
				Phase:      ev.Phase,
				Status:     ev.Status,
				Label:      ev.Label,
				Detail:     ev.Detail,
				DurationMs: ev.DurationMs,
				Meta:       ev.Meta,
			})
		})
		retrieval, err = h.deps.Library.Retrieve(retrieveCtx, domain.RetrieveRequest{
			Query: condensed.EffectiveQuery,
			Scope: req.Scope,
			Limit: req.Limit,
		})
		if err != nil {
			prefetchWG.Wait()
			failAsk(err)
			return
		}
		// Safety fallback: if a rewritten follow-up query lacked sufficient signal, retry the raw question
		// so multi-turn condensation can never degrade a query that succeeds on its own.
		if condensed.Rewritten && (!retrieval.HasSufficientSignal || len(retrieval.Evidence) == 0) {
			rawRet, rawErr := h.deps.Library.RetrieveSubQuery(retrieveCtx, domain.RetrieveRequest{
				Query: req.Question,
				Scope: req.Scope,
				Limit: req.Limit,
			})
			if rawErr == nil && (rawRet.HasSufficientSignal || len(rawRet.Evidence) > len(retrieval.Evidence)) {
				retrieval = rawRet
				condensed.Rewritten = false
			}
		}
		if condensed.Rewritten {
			retrieval.Stats.EffectiveQuery = condensed.EffectiveQuery
		}

		// Bounded Agentic CRAG Step 1: Parallel multi-hop decomposition for explicit comparison/dual-entity
		// questions (max 2 focused sub-queries, strictly inside the same scope, skipping redundant sync checks).
		activeQuery := condensed.EffectiveQuery
		if !condensed.Rewritten {
			activeQuery = req.Question
		}
		if subQueries := domain.DecomposeMultiHopQuery(activeQuery); len(subQueries) >= 2 {
			isMultiHop = true
			expandStart := time.Now()
			boundedSubs := subQueries[:min(len(subQueries), domain.MaxMultiHopSubQueries)]
			emitStep(domain.AIActivityStepEvent{
				ID:     "expanding_search",
				Phase:  "retrieving",
				Status: "active",
				Label:  "Comparing across multiple topics…",
				Detail: strings.Join(boundedSubs, " · "),
			})
			subLimit := max(4, (req.Limit+1)/2)
			type subResult struct {
				ev         []domain.EvidenceChunk
				sufficient bool
			}
			results := make([]subResult, len(boundedSubs))
			var subWG sync.WaitGroup
			for i, sq := range boundedSubs {
				subWG.Add(1)
				go func(idx int, query string) {
					defer subWG.Done()
					subRet, subErr := h.deps.Library.RetrieveSubQuery(r.Context(), domain.RetrieveRequest{
						Query: query,
						Scope: req.Scope,
						Limit: subLimit,
					})
					if subErr == nil && len(subRet.Evidence) > 0 {
						results[idx] = subResult{
							ev:         subRet.Evidence,
							sufficient: subRet.HasSufficientSignal,
						}
					}
				}(i, sq)
			}
			subWG.Wait()

			secondarySets := make([][]domain.EvidenceChunk, 0, len(boundedSubs))
			subSufficient := false
			for _, res := range results {
				if len(res.ev) > 0 {
					secondarySets = append(secondarySets, res.ev)
					if res.sufficient {
						subSufficient = true
					}
				}
			}
			if len(secondarySets) > 0 {
				retrieval.Evidence = domain.MergeMultiHopEvidence(retrieval.Evidence, secondarySets, req.Limit)
				if subSufficient {
					retrieval.HasSufficientSignal = true
				}
				retrieval.Stats.CandidateCount = max(retrieval.Stats.CandidateCount, len(retrieval.Evidence))
				retrieval.Stats.ActiveChannels = appendUniqueString(retrieval.Stats.ActiveChannels, "multi_hop")
			}
			emitStep(domain.AIActivityStepEvent{
				ID:         "expanding_search",
				Phase:      "retrieving",
				Status:     "done",
				Label:      "Combined multi-topic passages",
				Detail:     fmt.Sprintf("%d balanced passages across %d sub-queries", len(retrieval.Evidence), len(boundedSubs)),
				DurationMs: time.Since(expandStart).Milliseconds(),
				Meta: map[string]any{
					"subQueries":    boundedSubs,
					"evidenceCount": len(retrieval.Evidence),
				},
			})
		} else if (!retrieval.HasSufficientSignal || len(retrieval.Evidence) == 0) && retrieval.Stats.RetrievalStrategy != "pdf_not_indexed" {
			// Bounded Agentic CRAG Step 2: Single bilingual ID<->EN query rewrite fallback when
			// primary retrieval found insufficient signal (zero extra latency on normal hits).
			if bilingualQuery, changed := domain.ExpandBilingualQuery(activeQuery); changed {
				expandStart := time.Now()
				emitStep(domain.AIActivityStepEvent{
					ID:     "expanding_search",
					Phase:  "retrieving",
					Status: "active",
					Label:  "Retrying with cross-language terms…",
					Detail: bilingualQuery,
				})
				biRet, biErr := h.deps.Library.RetrieveSubQuery(r.Context(), domain.RetrieveRequest{
					Query: bilingualQuery,
					Scope: req.Scope,
					Limit: req.Limit,
				})
				status := "skipped"
				detail := "No stronger cross-language matches"
				if biErr == nil && biRet.HasSufficientSignal && len(biRet.Evidence) > 0 {
					retrieval = biRet
					retrieval.Stats.EffectiveQuery = bilingualQuery
					retrieval.Stats.ActiveChannels = appendUniqueString(retrieval.Stats.ActiveChannels, "crag_bilingual")
					status = "done"
					detail = fmt.Sprintf("Found %d matching passages", len(retrieval.Evidence))
				}
				emitStep(domain.AIActivityStepEvent{
					ID:         "expanding_search",
					Phase:      "retrieving",
					Status:     status,
					Label:      "Cross-language search",
					Detail:     detail,
					DurationMs: time.Since(expandStart).Milliseconds(),
					Meta: map[string]any{
						"effectiveQuery": bilingualQuery,
					},
				})
			}
		}
	} else {
		emitStep(domain.AIActivityStepEvent{
			ID:         "preparing",
			Phase:      "preparing",
			Status:     "done",
			Label:      "Ready (general knowledge)",
			Detail:     scopeDesc,
			DurationMs: time.Since(prepStart).Milliseconds(),
		})
		retrieval = domain.RetrieveResponse{
			Query:    req.Question,
			Scope:    req.Scope,
			Evidence: []domain.EvidenceChunk{},
		}
	}
	// Scoped direct-context rescue for interactive comprehension checks on a compact explicit
	// selection (<= 3 selected notes): user misconception statements intentionally contradict
	// the note's terms, which can depress lexical BM25 overlap even though the target note is pinned.
	if req.Scope.Mode == domain.ScopeSelected &&
		len(req.Scope.NoteIDs) > 0 && len(req.Scope.NoteIDs) <= 3 &&
		req.LearningMode == domain.AILearningModeCheck &&
		retrieval.Stats.RetrievalStrategy != "pdf_not_indexed" &&
		(!retrieval.HasSufficientSignal || len(retrieval.Evidence) == 0) {
		if directRet, directErr := h.deps.Library.RetrieveSubQuery(r.Context(), domain.RetrieveRequest{
			Query: "rangkum catatan ini",
			Scope: req.Scope,
			Limit: req.Limit,
		}); directErr == nil && directRet.HasSufficientSignal && len(directRet.Evidence) > 0 {
			retrieval = directRet
			retrieval.Stats.ActiveChannels = appendUniqueString(retrieval.Stats.ActiveChannels, "learning_check_scope")
		}
	}

	prefetchWG.Wait()
	emitSSE("evidence", map[string]any{
		"evidence":            retrieval.Evidence,
		"hasSufficientSignal": retrieval.HasSufficientSignal,
		"stats":               retrieval.Stats,
	})

	// Merge virtual evidence entries for ephemeral PNG attachments (IMG1..IMGn).
	attachmentEvidence := domain.AttachmentEvidenceChunks(req.Attachments)
	combinedEvidence := retrieval.Evidence
	if len(attachmentEvidence) > 0 {
		combinedEvidence = append(append([]domain.EvidenceChunk(nil), retrieval.Evidence...), attachmentEvidence...)
	}

	// Resolve provider preference.
	providerID := req.ProviderID
	if providerID == "" {
		providerID = detail.Conversation.ProviderID
	}
	modelName := req.ModelName
	if modelName == "" {
		modelName = detail.Conversation.ModelName
	}

	// Layer 5a: Pre-LLM abstention gate for strict library scopes when retrieval found insufficient evidence
	// and no visual attachments were provided for the turn.
	isStrictGrounded := req.Scope.Mode == domain.ScopeSelected ||
		req.Scope.Mode == domain.ScopeWhiteboard ||
		req.Scope.Mode == domain.ScopeLibrary
	if isStrictGrounded && len(req.Attachments) == 0 && (len(retrieval.Evidence) == 0 || !retrieval.HasSufficientSignal) {
		emitSSE("stage", map[string]string{"stage": "verifying"})
		abstainLabel := "No matching notes in scope"
		abstainDetail := "Skipped model call to avoid unsupported claims"
		if retrieval.Stats.RetrievalStrategy == "pdf_not_indexed" {
			abstainLabel = "PDF text is not indexed yet"
			abstainDetail = "Index this PDF first so AI can read its pages and chapters"
		}
		emitStep(domain.AIActivityStepEvent{
			ID:     "abstained_pre_llm",
			Phase:  "abstained_pre_llm",
			Status: "warning",
			Label:  abstainLabel,
			Detail: abstainDetail,
		})
		abstained := domain.BuildPreLLMAbstention(req.Scope, retrieval.Evidence)
		conv, userMsg, asstMsg, saveErr := h.deps.Library.SaveAIExchangeTruncating(
			r.Context(), convID, req.Scope, providerID, modelName, req.Question, abstained, req.TruncateFromMessageID,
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
	detectedProviders := h.deps.AI.DetectProviders(r.Context())
	if providerID == "" {
		for _, p := range detectedProviders {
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

	contextWindow := resolveModelContextWindow(detectedProviders, providerID, modelName)
	isHolistic := domain.HasHolisticScopeIntent(req.Question) ||
		retrieval.Stats.RetrievalStrategy == "direct_scope" ||
		retrieval.Stats.RetrievalStrategy == "outline_scope" ||
		retrieval.Stats.RetrievalStrategy == "pdf_outline_rescue"
	evidenceBudget := domain.ResolveAdaptiveEvidenceBudgetChars(contextWindow, isHolistic, isMultiHop, req.LearningMode)
	promptEvidence := domain.SelectEvidenceForPrompt(combinedEvidence, evidenceBudget)

	// Stage 2: Invoke sandboxed CLI provider (streaming deltas, thoughts, and step transitions over SSE).
	emitSSE("stage", map[string]any{"stage": "generating", "providerId": providerID})
	providerDisplay := resolveProviderDisplayName(detectedProviders, providerID)
	modelLabel := strings.TrimSpace(modelName)
	if modelLabel == "" {
		modelLabel = resolveProviderDefaultModel(detectedProviders, providerID)
	}
	connectDetail := providerDisplay
	if modelLabel != "" {
		connectDetail = fmt.Sprintf("%s · %s", providerDisplay, modelLabel)
	}
	if req.ThinkingEffort != "" {
		connectDetail = fmt.Sprintf("%s (%s)", connectDetail, req.ThinkingEffort)
	}
	connectStart := time.Now()
	emitStep(domain.AIActivityStepEvent{
		ID:     "connecting",
		Phase:  "connecting",
		Status: "active",
		Label:  fmt.Sprintf("Running %s…", providerDisplay),
		Detail: connectDetail,
		Meta: map[string]any{
			"providerId": providerID,
			"modelName":  modelLabel,
		},
	})

	// Context Engineering: assemble working-memory compaction summary from prefetched inputs.
	compactedSummary, recentHistory, summaryUpdated := domain.CompactConversationHistory(convID, existingSummary, historyMessages)
	var activeSummary *domain.AIConversationSummary
	if compactedSummary.CoveredUpToMessageID != "" {
		activeSummary = &compactedSummary
		if summaryUpdated {
			h.deps.Library.EnqueueAIConversationSummary(compactedSummary)
		}
	}

	prompt := domain.BuildGroundedPromptWithOptions(req.Question, req.Scope, promptEvidence, recentHistory, domain.GroundedPromptOptions{
		LearningMode:        req.LearningMode,
		BudgetChars:         evidenceBudget,
		PinnedMemories:      pinnedMemories,
		RetrievedMemories:   retrievedMemories,
		ConversationSummary: activeSummary,
		LearningContext:     learningCtx,
	})
	genReq := domain.AIGenerateRequest{
		ProviderID:     providerID,
		Model:          modelName,
		ThinkingEffort: req.ThinkingEffort,
		Prompt:         prompt,
		Attachments:    req.Attachments,
	}
	var genResult domain.AIGenerateResult
	if streamer, ok := h.deps.AI.(domain.StreamingAIProvider); ok && wantsSSE {
		var connectDone bool
		var reasoningStarted bool
		var reasoningStart time.Time
		var reasoningDone bool
		var draftingStarted bool
		var draftingStart time.Time
		var thoughtBuf strings.Builder
		var lastThoughtFlush time.Time

		flushThought := func(force bool) {
			if thoughtBuf.Len() == 0 {
				return
			}
			if !force && !lastThoughtFlush.IsZero() && time.Since(lastThoughtFlush) < 60*time.Millisecond {
				return
			}
			emitSSE("thought", map[string]string{"text": thoughtBuf.String()})
			thoughtBuf.Reset()
			lastThoughtFlush = time.Now()
		}
		completeConnect := func() {
			if connectDone {
				return
			}
			connectDone = true
			emitStep(domain.AIActivityStepEvent{
				ID:         "connecting",
				Phase:      "connecting",
				Status:     "done",
				Label:      fmt.Sprintf("Connected to %s", providerDisplay),
				Detail:     connectDetail,
				DurationMs: time.Since(connectStart).Milliseconds(),
				Meta: map[string]any{
					"providerId": providerID,
					"modelName":  modelLabel,
				},
			})
		}
		completeReasoning := func() {
			if !reasoningStarted || reasoningDone {
				return
			}
			flushThought(true)
			reasoningDone = true
			emitStep(domain.AIActivityStepEvent{
				ID:         "reasoning",
				Phase:      "reasoning",
				Status:     "done",
				Label:      "Reasoned through context",
				DurationMs: time.Since(reasoningStart).Milliseconds(),
			})
		}

		genResult, err = streamer.GenerateStream(r.Context(), genReq, func(ev domain.AIStreamEvent) {
			switch ev.Kind {
			case "thought":
				completeConnect()
				if !reasoningStarted {
					reasoningStarted = true
					reasoningStart = time.Now()
					emitStep(domain.AIActivityStepEvent{
						ID:     "reasoning",
						Phase:  "reasoning",
						Status: "active",
						Label:  "Reasoning…",
						Detail: modelLabel,
					})
				}
				if ev.Thought != "" {
					thoughtBuf.WriteString(ev.Thought)
					flushThought(false)
				}
			case "delta":
				if ev.Delta != "" {
					completeConnect()
					completeReasoning()
					if !draftingStarted {
						draftingStarted = true
						draftingStart = time.Now()
						draftLabel := "Writing grounded answer…"
						if req.Scope.Mode == domain.ScopeGeneral {
							draftLabel = "Writing response…"
						}
						emitStep(domain.AIActivityStepEvent{
							ID:     "drafting",
							Phase:  "drafting",
							Status: "active",
							Label:  draftLabel,
							Detail: modelLabel,
						})
					}
					emitSSE("delta", map[string]string{"text": ev.Delta})
				}
			case "activity":
				if ev.Activity != "" {
					completeConnect()
					lowerAct := strings.ToLower(ev.Activity)
					if !reasoningStarted && !draftingStarted && (strings.Contains(lowerAct, "reason") || strings.Contains(lowerAct, "think")) {
						reasoningStarted = true
						reasoningStart = time.Now()
						emitStep(domain.AIActivityStepEvent{
							ID:     "reasoning",
							Phase:  "reasoning",
							Status: "active",
							Label:  ev.Activity,
							Detail: modelLabel,
						})
					}
					emitSSE("activity", map[string]string{"label": ev.Activity})
				}
			case "usage":
				if ev.Usage != nil {
					emitSSE("usage", ev.Usage)
				}
			}
		})
		flushThought(true)
		if err == nil {
			completeConnect()
			completeReasoning()
			if draftingStarted {
				emitStep(domain.AIActivityStepEvent{
					ID:         "drafting",
					Phase:      "drafting",
					Status:     "done",
					Label:      "Drafted answer",
					DurationMs: time.Since(draftingStart).Milliseconds(),
				})
			}
		}
	} else {
		genResult, err = h.deps.AI.Generate(r.Context(), genReq)
		if err == nil {
			emitStep(domain.AIActivityStepEvent{
				ID:         "connecting",
				Phase:      "connecting",
				Status:     "done",
				Label:      fmt.Sprintf("Generated with %s", providerDisplay),
				Detail:     connectDetail,
				DurationMs: genResult.Duration.Milliseconds(),
			})
		}
	}
	if err != nil {
		failAsk(err)
		return
	}

	// Stage 3: Layer 4 deterministic verification against live freshness state (fail-closed).
	emitSSE("stage", map[string]string{"stage": "verifying"})
	verifyStart := time.Now()
	emitStep(domain.AIActivityStepEvent{
		ID:     "verifying",
		Phase:  "verifying",
		Status: "active",
		Label:  "Verifying citations & freshness…",
	})
	freshness, err := h.deps.Library.CheckEvidenceFreshness(r.Context(), promptEvidence)
	if err != nil {
		failAsk(err)
		return
	}
	memoryEvidence := domain.MemoryEvidenceChunks(pinnedMemories, retrievedMemories)
	verifyEvidence := promptEvidence
	if len(memoryEvidence) > 0 {
		verifyEvidence = append(append([]domain.EvidenceChunk(nil), promptEvidence...), memoryEvidence...)
	}
	verified := domain.VerifyAIResponse(genResult.RawOutput, req.Scope, verifyEvidence, freshness)

	// Single fast syntax-only JSON repair retry when the provider produced substantive content
	// with broken JSON syntax (never retried on hallucinated citations or empty output).
	if verified.Structured.VerificationFailure == "invalid_json" && strings.TrimSpace(genResult.RawOutput) != "" {
		repairStart := time.Now()
		emitSSE("activity", map[string]string{"label": "Repairing JSON syntax…"})
		emitStep(domain.AIActivityStepEvent{
			ID:     "repairing",
			Phase:  "repairing",
			Status: "active",
			Label:  "Fixing structured format…",
			Detail: "Repairing malformed JSON response",
		})
		repairRes, repairErr := h.deps.AI.Generate(r.Context(), domain.AIGenerateRequest{
			ProviderID: providerID,
			Model:      modelName,
			Prompt:     domain.BuildJSONRepairPrompt(genResult.RawOutput),
			Timeout:    25 * time.Second,
		})
		repairStatus := "warning"
		if repairErr == nil && strings.TrimSpace(repairRes.RawOutput) != "" {
			verified = domain.VerifyAIResponse(repairRes.RawOutput, req.Scope, verifyEvidence, freshness)
			if verified.Structured.VerificationFailure == "" {
				repairStatus = "done"
			}
		}
		emitStep(domain.AIActivityStepEvent{
			ID:         "repairing",
			Phase:      "repairing",
			Status:     repairStatus,
			Label:      "Repaired structured format",
			DurationMs: time.Since(repairStart).Milliseconds(),
		})
	}

	// Bounded 1x grounded repair pass (High Accuracy mode only): feeds exact deterministic
	// Layer-4 verifier errors back to the provider (never unconstrained self-critique) and
	// adopts the repaired output ONLY if verified grounded claims strictly improve.
	if domain.ShouldAttemptGroundedRepair(verified, req.Scope, verifyEvidence, req.AccuracyMode) {
		repairStart := time.Now()
		emitSSE("activity", map[string]string{"label": "Repairing unverified citations…"})
		emitStep(domain.AIActivityStepEvent{
			ID:     "grounded_repair",
			Phase:  "repairing",
			Status: "active",
			Label:  "Revising unverified claims…",
			Detail: fmt.Sprintf("Fixing %d dropped claim(s) from verifier diagnostics", verified.Structured.DroppedClaims),
		})
		repairRes, repairErr := h.deps.AI.Generate(r.Context(), domain.AIGenerateRequest{
			ProviderID: providerID,
			Model:      modelName,
			Prompt:     domain.BuildGroundedRepairPrompt(req.Question, req.Scope, verifyEvidence, genResult.RawOutput, verified.Diagnostics),
			Timeout:    30 * time.Second,
		})
		repairStatus := "warning"
		repairDetail := "Kept strict fail-closed verification result"
		if repairErr == nil && strings.TrimSpace(repairRes.RawOutput) != "" {
			repaired := domain.VerifyAIResponse(repairRes.RawOutput, req.Scope, verifyEvidence, freshness)
			if domain.PreferRepairedResult(verified, repaired) {
				verified = repaired
				repairStatus = "done"
				repairDetail = fmt.Sprintf("Recovered %d verified grounded claim(s)", len(verified.Structured.Claims))
			}
		}
		emitStep(domain.AIActivityStepEvent{
			ID:         "grounded_repair",
			Phase:      "repairing",
			Status:     repairStatus,
			Label:      "Revised grounded claims",
			Detail:     repairDetail,
			DurationMs: time.Since(repairStart).Milliseconds(),
		})
	}

	// Optional 2nd-pass entailment critic for high-accuracy mode.
	if req.AccuracyMode == domain.AIAccuracyModeHigh && len(verified.Structured.Claims) > 0 && req.Scope.Mode != domain.ScopeGeneral {
		criticStart := time.Now()
		emitSSE("activity", map[string]string{"label": "Checking factual entailment…"})
		emitStep(domain.AIActivityStepEvent{
			ID:     "critiquing",
			Phase:  "critiquing",
			Status: "active",
			Label:  "Double-checking factual support…",
			Detail: fmt.Sprintf("Checking %d grounded claims", len(verified.Structured.Claims)),
		})
		criticRes, criticErr := h.deps.AI.Generate(r.Context(), domain.AIGenerateRequest{
			ProviderID: providerID,
			Model:      modelName,
			Prompt:     domain.BuildEntailmentCriticPrompt(verified.Structured.Claims, verifyEvidence),
			Timeout:    30 * time.Second,
		})
		if criticErr == nil && strings.TrimSpace(criticRes.RawOutput) != "" {
			verified = domain.ApplyEntailmentVerdict(verified, criticRes.RawOutput, req.Scope, verifyEvidence)
		}
		emitStep(domain.AIActivityStepEvent{
			ID:         "critiquing",
			Phase:      "critiquing",
			Status:     "done",
			Label:      "Checked factual entailment",
			DurationMs: time.Since(criticStart).Milliseconds(),
		})
	}

	verifyStatus := "done"
	verifyDetail := formatVerificationDetail(verified.Structured, req.Scope)
	if verified.Structured.DroppedClaims > 0 || verified.Status == domain.AIStatusInsufficient {
		verifyStatus = "warning"
	}
	emitStep(domain.AIActivityStepEvent{
		ID:         "verifying",
		Phase:      "verifying",
		Status:     verifyStatus,
		Label:      "Verified citations",
		Detail:     verifyDetail,
		DurationMs: time.Since(verifyStart).Milliseconds(),
		Meta: map[string]any{
			"verifiedClaims": len(verified.Structured.Claims),
			"droppedClaims":  verified.Structured.DroppedClaims,
			"status":         verified.Status,
		},
	})

	conv, userMsg, asstMsg, err := h.deps.Library.SaveAIExchangeTruncating(
		r.Context(), convID, req.Scope, providerID, modelName, req.Question, verified, req.TruncateFromMessageID,
	)
	if err != nil {
		failAsk(err)
		return
	}

	// Asynchronous background memory extraction (strictly off the user response path, OWASP ASI06 safe).
	if !req.MemoryPaused {
		if candidates := domain.ExtractMemoryCandidatesFromExchange(req.Question, req.Scope, req.LearningMode, verified, convID, userMsg.ID); len(candidates) > 0 {
			h.deps.Library.EnqueueAIMemoryExtraction(candidates)
		}
	}

	resp := domain.AIAskResponse{
		Conversation:     conv,
		UserMessage:      userMsg,
		AssistantMessage: asstMsg,
		Evidence:         promptEvidence,
		RetrievalStats:   retrieval.Stats,
		GenerateMs:       genResult.Duration.Milliseconds(),
		TTFTMs:           genResult.TTFTMs,
		Usage:            genResult.Usage,
	}
	if sseStarted {
		emitSSE("message", resp)
		return
	}
	transport.SendJSON(w, http.StatusOK, resp)
}

func resolveModelContextWindow(providers []domain.AIProviderStatus, providerID domain.CLIProviderID, modelName string) int {
	for _, p := range providers {
		if p.ID != providerID {
			continue
		}
		target := strings.TrimSpace(modelName)
		if target == "" {
			target = strings.TrimSpace(p.DefaultModel)
		}
		for _, m := range p.Models {
			if m.ID == target && m.ContextWindow > 0 {
				return m.ContextWindow
			}
		}
		if len(p.Models) > 0 && p.Models[0].ContextWindow > 0 {
			return p.Models[0].ContextWindow
		}
	}
	return 0
}

func resolveProviderDisplayName(providers []domain.AIProviderStatus, providerID domain.CLIProviderID) string {
	for _, p := range providers {
		if p.ID == providerID && strings.TrimSpace(p.DisplayName) != "" {
			return p.DisplayName
		}
	}
	return string(providerID)
}

func resolveProviderDefaultModel(providers []domain.AIProviderStatus, providerID domain.CLIProviderID) string {
	for _, p := range providers {
		if p.ID == providerID {
			return strings.TrimSpace(p.DefaultModel)
		}
	}
	return ""
}

func describeRetrievalScope(scope domain.RetrievalScope, attachmentCount int) string {
	var base string
	switch scope.Mode {
	case domain.ScopeSelected:
		if len(scope.NoteIDs) == 1 {
			base = "Scope: 1 selected card"
		} else {
			base = fmt.Sprintf("Scope: %d selected cards", len(scope.NoteIDs))
		}
	case domain.ScopeWhiteboard:
		base = "Scope: Active whiteboard"
	case domain.ScopeHybrid:
		base = "Scope: Notes + general"
	case domain.ScopeGeneral:
		base = "Scope: General knowledge"
	default:
		base = "Scope: Full library"
	}
	if scope.ActivePage > 0 {
		base += fmt.Sprintf(" · p.%d", scope.ActivePage)
	}
	if attachmentCount == 1 {
		base += " · 1 image"
	} else if attachmentCount > 1 {
		base += fmt.Sprintf(" · %d images", attachmentCount)
	}
	return base
}

func appendUniqueString(items []string, value string) []string {
	for _, item := range items {
		if item == value {
			return items
		}
	}
	return append(items, value)
}

func formatVerificationDetail(structured domain.AIStructuredAnswer, scope domain.RetrievalScope) string {
	if scope.Mode == domain.ScopeGeneral {
		return "Formatted response"
	}
	claims := len(structured.Claims)
	dropped := structured.DroppedClaims
	if claims == 0 && dropped == 0 {
		if len(structured.GeneralClaims) > 0 {
			return fmt.Sprintf("No note claims · %d general points", len(structured.GeneralClaims))
		}
		return "Insufficient grounded evidence"
	}
	if dropped > 0 {
		return fmt.Sprintf("Verified %d claims · %d unsupported removed", claims, dropped)
	}
	return fmt.Sprintf("Verified %d grounded claims", claims)
}
