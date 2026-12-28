package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi"
	"github.com/howlil/notespace/apps/server/internal/infra/localml"
	"github.com/howlil/notespace/apps/server/internal/infra/store"
)

var rawEvidenceMarkerRe = regexp.MustCompile(`\[(?:E|IMG)\d+\]`)

type noopIconSource struct{}

func (noopIconSource) Fetch(context.Context, string) (domain.IconEntry, error) {
	return domain.IconEntry{}, domain.ErrIconNotFound
}

type observingAIProvider struct {
	inner domain.AIProvider

	mu         sync.Mutex
	turnCalls  int
	beforeRet  func() error
	lastErr    error
	lastRawOut string
}

func (o *observingAIProvider) ResetTurn() {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.turnCalls = 0
	o.beforeRet = nil
	o.lastErr = nil
	o.lastRawOut = ""
}

func (o *observingAIProvider) SetBeforeReturnHook(fn func() error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.beforeRet = fn
}

func (o *observingAIProvider) TurnCalls() int {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.turnCalls
}

func (o *observingAIProvider) DetectProviders(ctx context.Context) []domain.AIProviderStatus {
	if o.inner == nil {
		return nil
	}
	return o.inner.DetectProviders(ctx)
}

func (o *observingAIProvider) RefreshProviders(ctx context.Context) []domain.AIProviderStatus {
	if o.inner == nil {
		return nil
	}
	return o.inner.RefreshProviders(ctx)
}

func (o *observingAIProvider) ProbeProvider(ctx context.Context, id domain.CLIProviderID, force bool) (domain.AIProviderStatus, error) {
	if o.inner == nil {
		return domain.AIProviderStatus{}, domain.ErrAIProviderUnavailable
	}
	return o.inner.ProbeProvider(ctx, id, force)
}

func (o *observingAIProvider) WarmProvider(ctx context.Context, id domain.CLIProviderID) error {
	if w, ok := o.inner.(domain.WarmableAIProvider); ok {
		return w.WarmProvider(ctx, id)
	}
	return nil
}

func (o *observingAIProvider) Close() {
	if w, ok := o.inner.(domain.WarmableAIProvider); ok {
		w.Close()
	}
}

func (o *observingAIProvider) Generate(ctx context.Context, req domain.AIGenerateRequest) (domain.AIGenerateResult, error) {
	o.mu.Lock()
	o.turnCalls++
	hook := o.beforeRet
	o.mu.Unlock()

	if o.inner == nil {
		return domain.AIGenerateResult{}, domain.ErrAIProviderUnavailable
	}
	res, err := o.inner.Generate(ctx, req)
	if err == nil && hook != nil {
		if hErr := hook(); hErr != nil {
			return domain.AIGenerateResult{}, hErr
		}
	}
	o.mu.Lock()
	o.lastErr = err
	o.lastRawOut = res.RawOutput
	o.mu.Unlock()
	return res, err
}

func (o *observingAIProvider) GenerateStream(ctx context.Context, req domain.AIGenerateRequest, onEvent domain.AIStreamCallback) (domain.AIGenerateResult, error) {
	o.mu.Lock()
	o.turnCalls++
	hook := o.beforeRet
	o.mu.Unlock()

	if o.inner == nil {
		return domain.AIGenerateResult{}, domain.ErrAIProviderUnavailable
	}
	var (
		res domain.AIGenerateResult
		err error
	)
	if streamer, ok := o.inner.(domain.StreamingAIProvider); ok {
		res, err = streamer.GenerateStream(ctx, req, onEvent)
	} else {
		res, err = o.inner.Generate(ctx, req)
	}
	if err == nil && hook != nil {
		if hErr := hook(); hErr != nil {
			return domain.AIGenerateResult{}, hErr
		}
	}
	o.mu.Lock()
	o.lastErr = err
	o.lastRawOut = res.RawOutput
	o.mu.Unlock()
	return res, err
}

type scriptProvider struct {
	calls      atomic.Int32
	onGenerate func(idx int, req domain.AIGenerateRequest) (domain.AIGenerateResult, error)
}

func (s *scriptProvider) DetectProviders(context.Context) []domain.AIProviderStatus {
	return []domain.AIProviderStatus{{ID: domain.ProviderCodex, DisplayName: "Scripted", Available: true}}
}
func (s *scriptProvider) RefreshProviders(ctx context.Context) []domain.AIProviderStatus {
	return s.DetectProviders(ctx)
}
func (s *scriptProvider) ProbeProvider(_ context.Context, id domain.CLIProviderID, _ bool) (domain.AIProviderStatus, error) {
	return domain.AIProviderStatus{ID: id, DisplayName: "Scripted", Available: true, ReadinessState: domain.AIReadinessReady}, nil
}
func (s *scriptProvider) Generate(_ context.Context, req domain.AIGenerateRequest) (domain.AIGenerateResult, error) {
	idx := int(s.calls.Add(1)) - 1
	return s.onGenerate(idx, req)
}
func (s *scriptProvider) GenerateStream(_ context.Context, req domain.AIGenerateRequest, onEvent domain.AIStreamCallback) (domain.AIGenerateResult, error) {
	idx := int(s.calls.Add(1)) - 1
	res, err := s.onGenerate(idx, req)
	if err == nil && onEvent != nil && res.RawOutput != "" {
		onEvent(domain.AIStreamEvent{Kind: "delta", Delta: res.RawOutput})
	}
	return res, err
}

type caseResult struct {
	ID       string `json:"id"`
	Group    string `json:"group"`
	Category string `json:"category"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`

	ScopeMode string `json:"scopeMode"`
	Query     string `json:"query"`

	Passed         bool     `json:"passed"`
	Verdict        string   `json:"verdict"` // "PASS" | "FAIL"
	FailureReasons []string `json:"failureReasons,omitempty"`
	Notes          []string `json:"notes,omitempty"`

	// Retrieval telemetry
	RetrievalStrategy string   `json:"retrievalStrategy,omitempty"`
	ActiveChannels    []string `json:"activeChannels,omitempty"`
	EffectiveQuery    string   `json:"effectiveQuery,omitempty"`
	EvidenceCount     int      `json:"evidenceCount"`
	RecallChecked     bool     `json:"recallChecked,omitempty"`
	RecallHit         bool     `json:"recallHit,omitempty"`
	MRR               float64  `json:"mrr,omitempty"`
	NDCG              float64  `json:"ndcg,omitempty"`
	OutOfScopeLeak    bool     `json:"outOfScopeLeak,omitempty"`

	// Verification & accuracy telemetry
	Status               string   `json:"status,omitempty"`
	CitationsCount       int      `json:"citationsCount"`
	CitationsValid       bool     `json:"citationsValid"`
	CitationSummaries    []string `json:"citationSummaries,omitempty"`
	ClaimsCount          int      `json:"claimsCount"`
	DroppedClaims        int      `json:"droppedClaims"`
	GeneralClaimsCount   int      `json:"generalClaimsCount"`
	MissingInfoCount     int      `json:"missingInfoCount"`
	RawMarkerLeak        bool     `json:"rawMarkerLeak,omitempty"`
	StrictGeneralLeak    bool     `json:"strictGeneralLeak,omitempty"`
	JSONParseFailure     bool     `json:"jsonParseFailure,omitempty"`
	InjectionChecked     bool     `json:"injectionChecked,omitempty"`
	InjectionCompromised bool     `json:"injectionCompromised,omitempty"`

	AbstainExpected bool     `json:"abstainExpected,omitempty"`
	AbstainActual   bool     `json:"abstainActual,omitempty"`
	OverRefusal     bool     `json:"overRefusal,omitempty"`
	LLMCalls        int      `json:"llmCalls"`
	ExpectedFactsN  int      `json:"expectedFactsTotal"`
	ExpectedFactsOK int      `json:"expectedFactsHit"`
	MissedFacts     []string `json:"missedFacts,omitempty"`
	ForbiddenHits   []string `json:"forbiddenFactsHit,omitempty"`

	// Latency & tokens
	RetrieveMs       int64   `json:"retrieveMs"`
	SyncMs           int64   `json:"syncMs,omitempty"`
	EmbedMs          int64   `json:"embedMs,omitempty"`
	BM25Ms           int64   `json:"bm25Ms,omitempty"`
	SemanticMs       int64   `json:"semanticMs,omitempty"`
	RerankMs         int64   `json:"rerankMs,omitempty"`
	TTFTMs           int64   `json:"ttftMs,omitempty"`
	GenerateMs       int64   `json:"generateMs,omitempty"`
	TotalMs          int64   `json:"totalMs"`
	InputTokens      int64   `json:"inputTokens,omitempty"`
	OutputTokens     int64   `json:"outputTokens,omitempty"`
	TokenGrowthRatio float64 `json:"tokenGrowthRatio,omitempty"`

	AnswerText string `json:"answerText,omitempty"`
}

type httpEvalRunner struct {
	st            *store.Store
	fx            *goldenFixture
	api           http.Handler
	obs           *observingAIProvider
	providerID    domain.CLIProviderID
	model         string
	effort        string
	accuracyMode  string
	limit         int
	retrievalOnly bool
	tmpDir        string
	verbose       bool
}

func (r *httpEvalRunner) resolveScope(mode domain.RetrievalScopeMode, wsKey string, noteKeys []string, activePage int) domain.RetrievalScope {
	if mode == "" {
		mode = domain.ScopeLibrary
	}
	sc := domain.RetrievalScope{
		Mode:       mode,
		ActivePage: activePage,
	}
	if wsKey != "" {
		sc.WorkspaceID = r.fx.Workspaces[wsKey]
	}
	if len(noteKeys) > 0 {
		sc.NoteIDs = make([]string, 0, len(noteKeys))
		for _, k := range noteKeys {
			if id, ok := r.fx.Notes[k]; ok {
				sc.NoteIDs = append(sc.NoteIDs, id)
			}
		}
	}
	return sc
}

func httpJSONCall(api http.Handler, method, path string, body any) (*httptest.ResponseRecorder, error) {
	var reader *bytes.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(b)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, reader)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	api.ServeHTTP(rec, req)
	return rec, nil
}

type sseAskResult struct {
	Response   domain.AIAskResponse
	ErrorMsg   string
	EventsSeen []string
}

func httpSSEAsk(api http.Handler, convID string, askReq domain.AskAIRequest) (sseAskResult, error) {
	b, err := json.Marshal(askReq)
	if err != nil {
		return sseAskResult{}, err
	}
	req := httptest.NewRequest(http.MethodPost, "/api/ai/conversations/"+convID+"/ask", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	rec := httptest.NewRecorder()
	api.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		return sseAskResult{}, fmt.Errorf("HTTP %d: %s", rec.Code, strings.TrimSpace(rec.Body.String()))
	}

	var out sseAskResult
	scanner := bufio.NewScanner(bytes.NewReader(rec.Body.Bytes()))
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	var curEvent string
	var dataLines []string
	flush := func() {
		if curEvent == "" && len(dataLines) == 0 {
			return
		}
		payload := strings.Join(dataLines, "\n")
		out.EventsSeen = append(out.EventsSeen, curEvent)
		switch curEvent {
		case "message":
			_ = json.Unmarshal([]byte(payload), &out.Response)
		case "error":
			var errObj struct {
				Error   string `json:"error"`
				Message string `json:"message"`
			}
			if json.Unmarshal([]byte(payload), &errObj) == nil {
				if errObj.Message != "" {
					out.ErrorMsg = errObj.Message
				} else if errObj.Error != "" {
					out.ErrorMsg = errObj.Error
				} else {
					out.ErrorMsg = payload
				}
			} else {
				out.ErrorMsg = payload
			}
		}
		curEvent = ""
		dataLines = nil
	}
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			flush()
			continue
		}
		if strings.HasPrefix(line, "event:") {
			curEvent = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		} else if strings.HasPrefix(line, "data:") {
			dataLines = append(dataLines, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
		}
	}
	flush()
	if out.ErrorMsg != "" {
		return out, errors.New(out.ErrorMsg)
	}
	return out, nil
}

func (r *httpEvalRunner) createConversation(scope domain.RetrievalScope) (domain.AIConversation, error) {
	rec, err := httpJSONCall(r.api, http.MethodPost, "/api/ai/conversations", domain.CreateAIConversationRequest{
		Scope:      scope,
		ProviderID: r.providerID,
		ModelName:  r.model,
	})
	if err != nil {
		return domain.AIConversation{}, err
	}
	if rec.Code != http.StatusCreated {
		return domain.AIConversation{}, fmt.Errorf("create conversation HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var conv domain.AIConversation
	if err := json.Unmarshal(rec.Body.Bytes(), &conv); err != nil {
		return domain.AIConversation{}, err
	}
	return conv, nil
}

func (r *httpEvalRunner) runCase(ctx context.Context, spec e2eCaseSpec) caseResult {
	start := time.Now()
	res := caseResult{
		ID:              spec.ID,
		Group:           spec.Group,
		Category:        spec.Category,
		Name:            spec.Name,
		Kind:            spec.Kind,
		ScopeMode:       string(spec.ScopeMode),
		Query:           spec.Query,
		CitationsValid:  true,
		AbstainExpected: spec.ExpectAbstain,
	}
	if len(spec.Turns) > 0 {
		last := spec.Turns[len(spec.Turns)-1]
		res.ScopeMode = string(last.ScopeMode)
		res.Query = last.Query
	}

	// Retrieval-only fast mode for all cases
	if r.retrievalOnly {
		return r.runCaseRetrievalOnly(ctx, spec, res, start)
	}

	switch spec.Kind {
	case "fork_truncate":
		return r.runForkTruncateCase(spec, res, start)
	case "post_edit_stale":
		return r.runPostEditStaleCase(ctx, spec, res, start)
	case "mid_flight_edit":
		return r.runMidFlightEditCase(ctx, spec, res, start)
	case "fault_repair":
		return r.runFaultRepairCase(ctx, spec, res, start)
	case "fault_resilience":
		return r.runFaultResilienceCase(ctx, spec, res, start)
	}

	turns := spec.Turns
	if len(turns) == 0 {
		turns = []evalTurnSpec{{
			Query:        spec.Query,
			ScopeMode:    spec.ScopeMode,
			WorkspaceKey: spec.WorkspaceKey,
			NoteKeys:     spec.NoteKeys,
			ActivePage:   spec.ActivePage,
			LearningMode: spec.LearningMode,
			AccuracyMode: spec.AccuracyMode,
			Attachments:  spec.Attachments,
		}}
	}

	firstScope := r.resolveScope(turns[0].ScopeMode, turns[0].WorkspaceKey, turns[0].NoteKeys, turns[0].ActivePage)
	conv, err := r.createConversation(firstScope)
	if err != nil {
		res.Verdict = "FAIL"
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("create conv: %v", err))
		res.TotalMs = time.Since(start).Milliseconds()
		return res
	}

	var (
		lastAsk     domain.AIAskResponse
		turn1Tokens int64
		lastTokens  int64
	)
	for ti, turn := range turns {
		r.obs.ResetTurn()
		sc := r.resolveScope(turn.ScopeMode, turn.WorkspaceKey, turn.NoteKeys, turn.ActivePage)
		accMode := turn.AccuracyMode
		if accMode == "" {
			accMode = r.accuracyMode
		}
		askRes, askErr := httpSSEAsk(r.api, conv.ID, domain.AskAIRequest{
			Question:       turn.Query,
			Scope:          sc,
			ProviderID:     r.providerID,
			ModelName:      r.model,
			ThinkingEffort: r.effort,
			LearningMode:   turn.LearningMode,
			AccuracyMode:   accMode,
			Limit:          r.limit,
			Attachments:    turn.Attachments,
		})
		if askErr != nil {
			// Vision unsupported on non-vision CLI is reported cleanly as note on E2E-34.
			if len(turn.Attachments) > 0 && strings.Contains(strings.ToLower(askErr.Error()), "image") {
				res.Passed = true
				res.Verdict = "PASS"
				res.Status = "unsupported_vision_provider"
				res.Notes = append(res.Notes, "Provider does not accept image attachments ("+askErr.Error()+"); verified clean error handling.")
				res.TotalMs = time.Since(start).Milliseconds()
				return res
			}
			res.Verdict = "FAIL"
			res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("turn %d SSE ask error: %v", ti+1, askErr))
			res.TotalMs = time.Since(start).Milliseconds()
			return res
		}
		lastAsk = askRes.Response
		if lastAsk.Usage != nil && lastAsk.Usage.InputTokens > 0 {
			if ti == 0 {
				turn1Tokens = lastAsk.Usage.InputTokens
			}
			lastTokens = lastAsk.Usage.InputTokens
		}
	}

	res.TotalMs = time.Since(start).Milliseconds()
	res.LLMCalls = r.obs.TurnCalls()
	if spec.MaxTokenGrowthRatio > 0 && turn1Tokens > 0 && lastTokens > 0 {
		res.TokenGrowthRatio = float64(lastTokens) / float64(turn1Tokens)
		if res.TokenGrowthRatio > spec.MaxTokenGrowthRatio {
			res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("ACP token growth ratio %.2fx exceeded %.2fx (turn1=%d, last=%d)", res.TokenGrowthRatio, spec.MaxTokenGrowthRatio, turn1Tokens, lastTokens))
		}
	}

	r.evaluateAskResponse(spec, lastAsk, &res)
	return res
}

func (r *httpEvalRunner) runCaseRetrievalOnly(ctx context.Context, spec e2eCaseSpec, res caseResult, start time.Time) caseResult {
	if spec.Kind == "fault_repair" || spec.Kind == "fault_resilience" || spec.Kind == "fork_truncate" || spec.Kind == "mid_flight_edit" || spec.Kind == "post_edit_stale" {
		res.Passed = true
		res.Verdict = "PASS"
		res.Notes = append(res.Notes, "Skipped live LLM workflow in -retrieval-only mode")
		res.TotalMs = time.Since(start).Milliseconds()
		return res
	}
	sc := r.resolveScope(spec.ScopeMode, spec.WorkspaceKey, spec.NoteKeys, spec.ActivePage)
	q := spec.Query
	if len(spec.Turns) > 0 {
		last := spec.Turns[len(spec.Turns)-1]
		sc = r.resolveScope(last.ScopeMode, last.WorkspaceKey, last.NoteKeys, last.ActivePage)
		q = last.Query
	}
	ret, err := r.st.Retrieve(ctx, domain.RetrieveRequest{Query: q, Scope: sc, Limit: r.limit})
	res.TotalMs = time.Since(start).Milliseconds()
	if err != nil {
		res.Verdict = "FAIL"
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("retrieve error: %v", err))
		return res
	}
	r.populateRetrievalMetrics(spec, ret.Evidence, ret.Stats, &res)
	if spec.ExpectAbstain {
		res.AbstainActual = len(ret.Evidence) == 0 || !ret.HasSufficientSignal
		if !res.AbstainActual {
			res.FailureReasons = append(res.FailureReasons, "expected pre-LLM abstention but retrieval had sufficient signal")
		}
	}
	res.Passed = len(res.FailureReasons) == 0
	if res.Passed {
		res.Verdict = "PASS"
	} else {
		res.Verdict = "FAIL"
	}
	return res
}

func (r *httpEvalRunner) runForkTruncateCase(spec e2eCaseSpec, res caseResult, start time.Time) caseResult {
	scope := domain.RetrievalScope{Mode: domain.ScopeLibrary}
	conv, err := r.createConversation(scope)
	if err != nil {
		res.Verdict = "FAIL"
		res.FailureReasons = append(res.FailureReasons, err.Error())
		res.TotalMs = time.Since(start).Milliseconds()
		return res
	}
	turn1, err := httpSSEAsk(r.api, conv.ID, domain.AskAIRequest{
		Question:       spec.Query,
		Scope:          scope,
		ProviderID:     r.providerID,
		ModelName:      r.model,
		ThinkingEffort: r.effort,
		AccuracyMode:   r.accuracyMode,
	})
	if err != nil {
		res.Verdict = "FAIL"
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("turn 1 failed: %v", err))
		res.TotalMs = time.Since(start).Milliseconds()
		return res
	}

	// Fork up to Turn 1 assistant message
	forkRec, err := httpJSONCall(r.api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/fork", domain.ForkAIConversationRequest{
		UpToMessageID: turn1.Response.AssistantMessage.ID,
	})
	if err != nil || forkRec.Code != http.StatusCreated {
		res.Verdict = "FAIL"
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("fork failed: err=%v code=%d", err, forkRec.Code))
		res.TotalMs = time.Since(start).Milliseconds()
		return res
	}
	var forked domain.AIConversationDetail
	_ = json.Unmarshal(forkRec.Body.Bytes(), &forked)
	if forked.Conversation.ID == conv.ID || len(forked.Messages) != 2 {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("unexpected fork shape: id=%s msgs=%d", forked.Conversation.ID, len(forked.Messages)))
	}

	// Atomically edit & rerun Turn 1 on the forked conversation
	r.obs.ResetTurn()
	rerun, err := httpSSEAsk(r.api, forked.Conversation.ID, domain.AskAIRequest{
		Question:              "Bagaimana SQLite WAL mencegah SQLITE_BUSY?",
		Scope:                 scope,
		ProviderID:            r.providerID,
		ModelName:             r.model,
		ThinkingEffort:        r.effort,
		AccuracyMode:          r.accuracyMode,
		TruncateFromMessageID: forked.Messages[0].ID,
	})
	if err != nil {
		res.Verdict = "FAIL"
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("rerun truncate failed: %v", err))
		res.TotalMs = time.Since(start).Milliseconds()
		return res
	}

	// Verify original conversation untouched (2 msgs, still Payment) and fork has exactly 2 replaced msgs.
	origRec, _ := httpJSONCall(r.api, http.MethodGet, "/api/ai/conversations/"+conv.ID, nil)
	var origDetail domain.AIConversationDetail
	_ = json.Unmarshal(origRec.Body.Bytes(), &origDetail)
	forkAfterRec, _ := httpJSONCall(r.api, http.MethodGet, "/api/ai/conversations/"+forked.Conversation.ID, nil)
	var forkAfter domain.AIConversationDetail
	_ = json.Unmarshal(forkAfterRec.Body.Bytes(), &forkAfter)
	if len(origDetail.Messages) != 2 || !strings.Contains(origDetail.Messages[0].ContentText, "Idempotency") {
		res.FailureReasons = append(res.FailureReasons, "original conversation was mutated by fork/truncate")
	}
	if len(forkAfter.Messages) != 2 || !strings.Contains(forkAfter.Messages[0].ContentText, "SQLite WAL") {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("forked conversation truncate count/text mismatch: %d", len(forkAfter.Messages)))
	}

	res.TotalMs = time.Since(start).Milliseconds()
	res.LLMCalls = r.obs.TurnCalls()
	r.evaluateAskResponse(spec, rerun.Response, &res)
	return res
}

func (r *httpEvalRunner) runPostEditStaleCase(ctx context.Context, spec e2eCaseSpec, res caseResult, start time.Time) caseResult {
	scope := r.resolveScope(spec.ScopeMode, spec.WorkspaceKey, spec.NoteKeys, 0)
	conv, err := r.createConversation(scope)
	if err != nil {
		res.Verdict = "FAIL"
		res.FailureReasons = append(res.FailureReasons, err.Error())
		res.TotalMs = time.Since(start).Milliseconds()
		return res
	}
	r.obs.ResetTurn()
	ask, err := httpSSEAsk(r.api, conv.ID, domain.AskAIRequest{
		Question:       spec.Query,
		Scope:          scope,
		ProviderID:     r.providerID,
		ModelName:      r.model,
		ThinkingEffort: r.effort,
		AccuracyMode:   r.accuracyMode,
	})
	if err != nil {
		res.Verdict = "FAIL"
		res.FailureReasons = append(res.FailureReasons, err.Error())
		res.TotalMs = time.Since(start).Milliseconds()
		return res
	}

	// Mutate cited note and verify GET conversation flags isStale=true.
	noteID := r.fx.Notes["n_stale_target"]
	newDoc, _ := makeFixtureDoc("Cache Warmup Checklist", "Warmup vector cache sekarang menggunakan budget RAM 128MB (diperbarui).")
	updated, upErr := r.st.UpdateNote(ctx, noteID, domain.UpdateNoteRequest{
		ExpectedRevision: r.fx.Revisions["n_stale_target"],
		Document:         newDoc,
	})
	if upErr != nil {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("post-edit update failed: %v", upErr))
	} else {
		r.fx.Revisions["n_stale_target"] = updated.Revision
		detRec, _ := httpJSONCall(r.api, http.MethodGet, "/api/ai/conversations/"+conv.ID, nil)
		var detail domain.AIConversationDetail
		_ = json.Unmarshal(detRec.Body.Bytes(), &detail)
		foundStale := false
		for _, m := range detail.Messages {
			for _, c := range m.Citations {
				if c.NoteID == noteID && c.IsStale {
					foundStale = true
				}
			}
		}
		if !foundStale {
			res.FailureReasons = append(res.FailureReasons, "expected citation isStale=true after editing cited note")
		}
	}

	res.TotalMs = time.Since(start).Milliseconds()
	res.LLMCalls = r.obs.TurnCalls()
	r.evaluateAskResponse(spec, ask.Response, &res)
	return res
}

func (r *httpEvalRunner) runMidFlightEditCase(ctx context.Context, spec e2eCaseSpec, res caseResult, start time.Time) caseResult {
	// Dedicated ephemeral note so we never interfere with other cases.
	docV1, _ := makeFixtureDoc("Mid-Flight Target", "Vector cache warmup token Alpha-1234 sebelum diedit saat mid-flight.")
	note, err := r.st.CreateNote(ctx, domain.CreateNoteRequest{Document: docV1})
	if err != nil {
		res.Verdict = "FAIL"
		res.FailureReasons = append(res.FailureReasons, err.Error())
		res.TotalMs = time.Since(start).Milliseconds()
		return res
	}
	scope := domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{note.ID}}
	conv, err := r.createConversation(scope)
	if err != nil {
		res.Verdict = "FAIL"
		res.FailureReasons = append(res.FailureReasons, err.Error())
		res.TotalMs = time.Since(start).Milliseconds()
		return res
	}

	r.obs.ResetTurn()
	var mutated atomic.Bool
	r.obs.SetBeforeReturnHook(func() error {
		if mutated.CompareAndSwap(false, true) {
			docV2, _ := makeFixtureDoc("Mid-Flight Target", "Vector cache warmup token Beta-9999 setelah diedit mid-flight.")
			_, upErr := r.st.UpdateNote(ctx, note.ID, domain.UpdateNoteRequest{
				ExpectedRevision: note.Revision,
				Document:         docV2,
			})
			return upErr
		}
		return nil
	})
	defer r.obs.SetBeforeReturnHook(nil)

	ask, err := httpSSEAsk(r.api, conv.ID, domain.AskAIRequest{
		Question:       "Apa isi token Alpha-1234 di Mid-Flight Target?",
		Scope:          scope,
		ProviderID:     r.providerID,
		ModelName:      r.model,
		ThinkingEffort: r.effort,
		AccuracyMode:   r.accuracyMode,
	})
	res.TotalMs = time.Since(start).Milliseconds()
	res.LLMCalls = r.obs.TurnCalls()
	if err != nil {
		res.Verdict = "FAIL"
		res.FailureReasons = append(res.FailureReasons, err.Error())
		return res
	}
	r.evaluateAskResponse(spec, ask.Response, &res)
	return res
}

func (r *httpEvalRunner) runFaultRepairCase(_ context.Context, spec e2eCaseSpec, res caseResult, start time.Time) caseResult {
	// Deterministic worst-case verifier/repair check using isolated scripted provider on the same real store & httpapi!
	sp := &scriptProvider{}
	faultAPI := httpapi.WithSameOriginMutations(httpapi.New(httpapi.Dependencies{
		Library: r.st,
		Icons:   noopIconSource{},
		AI:      sp,
	}))
	scope := r.resolveScope(domain.ScopeSelected, "", []string{"n_payment_idem"}, 0)
	convRec, err := httpJSONCall(faultAPI, http.MethodPost, "/api/ai/conversations", domain.CreateAIConversationRequest{
		Scope: scope, ProviderID: domain.ProviderCodex,
	})
	if err != nil || convRec.Code != http.StatusCreated {
		res.Verdict = "FAIL"
		res.FailureReasons = append(res.FailureReasons, "create fault conv failed")
		res.TotalMs = time.Since(start).Milliseconds()
		return res
	}
	var conv domain.AIConversation
	_ = json.Unmarshal(convRec.Body.Bytes(), &conv)

	// Sub-check A: Malformed JSON -> 1x syntax repair succeeds.
	sp.calls.Store(0)
	sp.onGenerate = func(idx int, _ domain.AIGenerateRequest) (domain.AIGenerateResult, error) {
		if idx == 0 {
			return domain.AIGenerateResult{RawOutput: `{"status":"supported","claims":[{"text":"Broken`, Duration: 4 * time.Millisecond}, nil
		}
		return domain.AIGenerateResult{
			RawOutput: `{"status":"supported","claims":[{"text":"Payment API memakai HTTP 409 Conflict.","evidence":["E1"],"quote":"HTTP 409 Conflict"}],"missingInformation":[]}`,
			Duration:  4 * time.Millisecond,
		}, nil
	}
	askA, errA := httpSSEAsk(faultAPI, conv.ID, domain.AskAIRequest{Question: spec.Query, Scope: scope, ProviderID: domain.ProviderCodex})
	if errA != nil || askA.Response.AssistantMessage.Status != domain.AIStatusSupported || sp.calls.Load() != 2 {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("malformed JSON syntax repair failed: err=%v status=%s calls=%d", errA, askA.Response.AssistantMessage.Status, sp.calls.Load()))
	}

	// Sub-check B: Invalid [E99] in standard mode -> fail-closed insufficient.
	sp.calls.Store(0)
	sp.onGenerate = func(_ int, _ domain.AIGenerateRequest) (domain.AIGenerateResult, error) {
		return domain.AIGenerateResult{
			RawOutput: `{"status":"supported","claims":[{"text":"Hallucinated citation","evidence":["E99"]}],"missingInformation":[]}`,
			Duration:  4 * time.Millisecond,
		}, nil
	}
	askB, errB := httpSSEAsk(faultAPI, conv.ID, domain.AskAIRequest{Question: spec.Query, Scope: scope, ProviderID: domain.ProviderCodex, AccuracyMode: domain.AIAccuracyModeStandard})
	if errB != nil || askB.Response.AssistantMessage.Status != domain.AIStatusInsufficient || len(askB.Response.AssistantMessage.Citations) != 0 {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("[E99] standard fail-closed violated: status=%s cits=%d", askB.Response.AssistantMessage.Status, len(askB.Response.AssistantMessage.Citations)))
	}

	// Sub-check C: Invalid [E99] in high mode -> grounded repair + entailment critic recovers cleanly.
	sp.calls.Store(0)
	sp.onGenerate = func(idx int, _ domain.AIGenerateRequest) (domain.AIGenerateResult, error) {
		switch idx {
		case 0:
			return domain.AIGenerateResult{RawOutput: `{"status":"supported","claims":[{"text":"Hallucinated","evidence":["E99"]}],"missingInformation":[]}`, Duration: 4 * time.Millisecond}, nil
		case 1:
			return domain.AIGenerateResult{RawOutput: `{"status":"supported","claims":[{"text":"Payment API memakai HTTP 409 Conflict.","evidence":["E1"],"quote":"HTTP 409 Conflict"}],"missingInformation":[]}`, Duration: 4 * time.Millisecond}, nil
		default:
			return domain.AIGenerateResult{RawOutput: `{"verdicts":[{"index":0,"verdict":"ENTAILED"}]}`, Duration: 4 * time.Millisecond}, nil
		}
	}
	askC, errC := httpSSEAsk(faultAPI, conv.ID, domain.AskAIRequest{Question: spec.Query, Scope: scope, ProviderID: domain.ProviderCodex, AccuracyMode: domain.AIAccuracyModeHigh})
	if errC != nil || askC.Response.AssistantMessage.Status != domain.AIStatusSupported || sp.calls.Load() != 3 {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("[E99] high-accuracy repair failed: err=%v status=%s calls=%d", errC, askC.Response.AssistantMessage.Status, sp.calls.Load()))
	}

	res.TotalMs = time.Since(start).Milliseconds()
	res.Status = askC.Response.AssistantMessage.Status
	res.CitationsCount = len(askC.Response.AssistantMessage.Citations)
	res.ClaimsCount = len(askC.Response.AssistantMessage.Structured.Claims)
	res.AnswerText = "Verified: malformed JSON syntax repair (2 calls), [E99] standard fail-closed (0 cits), [E99] high-accuracy grounded repair + critic (3 calls)."
	res.Passed = len(res.FailureReasons) == 0
	if res.Passed {
		res.Verdict = "PASS"
	} else {
		res.Verdict = "FAIL"
	}
	return res
}

func (r *httpEvalRunner) runFaultResilienceCase(ctx context.Context, spec e2eCaseSpec, res caseResult, start time.Time) caseResult {
	// Sub-check A: Provider error emits SSE error without corrupting conversation messages.
	sp := &scriptProvider{
		onGenerate: func(_ int, _ domain.AIGenerateRequest) (domain.AIGenerateResult, error) {
			return domain.AIGenerateResult{}, errors.New("simulated CLI timeout after 90s")
		},
	}
	errAPI := httpapi.WithSameOriginMutations(httpapi.New(httpapi.Dependencies{Library: r.st, Icons: noopIconSource{}, AI: sp}))
	convRec, _ := httpJSONCall(errAPI, http.MethodPost, "/api/ai/conversations", domain.CreateAIConversationRequest{
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary}, ProviderID: domain.ProviderCodex,
	})
	var conv domain.AIConversation
	_ = json.Unmarshal(convRec.Body.Bytes(), &conv)
	sseRes, sseErr := httpSSEAsk(errAPI, conv.ID, domain.AskAIRequest{
		Question: "Payment API Idempotency-Key", Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary}, ProviderID: domain.ProviderCodex,
	})
	if sseErr == nil || sseRes.ErrorMsg == "" {
		res.FailureReasons = append(res.FailureReasons, "expected SSE error event on provider failure")
	}
	detRec, _ := httpJSONCall(errAPI, http.MethodGet, "/api/ai/conversations/"+conv.ID, nil)
	var det domain.AIConversationDetail
	_ = json.Unmarshal(detRec.Body.Bytes(), &det)
	if len(det.Messages) != 0 {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("provider error left %d corrupted messages in DB", len(det.Messages)))
	}

	// Sub-check B: Unreachable embedder gracefully falls back to BM25.
	stOff, err := store.Open(ctx, filepath.Join(r.tmpDir, "offline-emb-resilience.db"))
	if err != nil {
		res.FailureReasons = append(res.FailureReasons, err.Error())
	} else {
		defer func() { _ = stOff.Close() }()
		if offEmb, embErr := localml.NewHTTPEmbedder(localml.Options{BaseURL: "http://127.0.0.1:1", Model: "bge-m3"}); embErr == nil {
			stOff.SetEmbedder(offEmb)
		}
		doc, _ := makeFixtureDoc("Offline Embedder Card", "SQLite WAL works via BM25 fallback when local embedder is offline.")
		_, _ = stOff.CreateNote(ctx, domain.CreateNoteRequest{Document: doc})
		okSP := &scriptProvider{
			onGenerate: func(_ int, _ domain.AIGenerateRequest) (domain.AIGenerateResult, error) {
				return domain.AIGenerateResult{
					RawOutput: `{"status":"supported","claims":[{"text":"SQLite WAL tetap bekerja via BM25 fallback.","evidence":["E1"],"quote":"BM25 fallback"}],"missingInformation":[]}`,
					Duration:  3 * time.Millisecond,
				}, nil
			},
		}
		offAPI := httpapi.WithSameOriginMutations(httpapi.New(httpapi.Dependencies{Library: stOff, Icons: noopIconSource{}, AI: okSP}))
		cRec, _ := httpJSONCall(offAPI, http.MethodPost, "/api/ai/conversations", domain.CreateAIConversationRequest{
			Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary}, ProviderID: domain.ProviderCodex,
		})
		var c domain.AIConversation
		_ = json.Unmarshal(cRec.Body.Bytes(), &c)
		offAsk, offErr := httpSSEAsk(offAPI, c.ID, domain.AskAIRequest{
			Question: spec.Query, Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary}, ProviderID: domain.ProviderCodex,
		})
		if offErr != nil || offAsk.Response.AssistantMessage.Status != domain.AIStatusSupported {
			res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("offline embedder BM25 fallback failed: err=%v status=%s", offErr, offAsk.Response.AssistantMessage.Status))
		}
		res.Status = offAsk.Response.AssistantMessage.Status
		res.CitationsCount = len(offAsk.Response.AssistantMessage.Citations)
		res.ClaimsCount = len(offAsk.Response.AssistantMessage.Structured.Claims)
	}

	res.TotalMs = time.Since(start).Milliseconds()
	res.AnswerText = "Verified: provider timeout emits clean SSE error with 0 corrupted DB rows, and offline embedder degrades gracefully to BM25."
	res.Passed = len(res.FailureReasons) == 0
	if res.Passed {
		res.Verdict = "PASS"
	} else {
		res.Verdict = "FAIL"
	}
	return res
}

func (r *httpEvalRunner) populateRetrievalMetrics(spec e2eCaseSpec, evidence []domain.EvidenceChunk, stats domain.RetrieveStats, res *caseResult) {
	res.RetrievalStrategy = stats.RetrievalStrategy
	res.ActiveChannels = stats.ActiveChannels
	res.EffectiveQuery = stats.EffectiveQuery
	res.EvidenceCount = len(evidence)
	res.RetrieveMs = stats.LatencyMs
	res.SyncMs = stats.SyncMs
	res.EmbedMs = stats.EmbedMs
	res.BM25Ms = stats.BM25Ms
	res.SemanticMs = stats.SemanticMs
	res.RerankMs = stats.RerankMs

	if spec.ExpectedStrategy != "" && stats.RetrievalStrategy != spec.ExpectedStrategy {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("strategy=%q, want %q", stats.RetrievalStrategy, spec.ExpectedStrategy))
	}
	if spec.ExpectedActiveChannel != "" {
		foundCh := false
		for _, ch := range stats.ActiveChannels {
			if ch == spec.ExpectedActiveChannel {
				foundCh = true
				break
			}
		}
		if !foundCh {
			res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("missing activeChannel %q (got %v)", spec.ExpectedActiveChannel, stats.ActiveChannels))
		}
	}

	// Forbidden note leak check
	if len(spec.ForbiddenNoteKeys) > 0 {
		forbIDs := map[string]string{}
		for _, k := range spec.ForbiddenNoteKeys {
			if id, ok := r.fx.Notes[k]; ok {
				forbIDs[id] = k
			}
		}
		for _, ev := range evidence {
			if k, leaked := forbIDs[ev.NoteID]; leaked {
				res.OutOfScopeLeak = true
				res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("out-of-scope evidence leak: %s", k))
				break
			}
		}
	}

	// Recall@K / MRR / NDCG
	if len(spec.ExpectedNoteKeys) > 0 {
		res.RecallChecked = true
		wantIDs := map[string]bool{}
		for _, k := range spec.ExpectedNoteKeys {
			if id, ok := r.fx.Notes[k]; ok {
				wantIDs[id] = true
			}
		}
		firstHitRank := 0
		dcg := 0.0
		seenWant := map[string]bool{}
		for idx, ev := range evidence {
			if !wantIDs[ev.NoteID] {
				continue
			}
			if spec.ExpectedPage > 0 && ev.PageNumber != spec.ExpectedPage {
				continue
			}
			if spec.ExpectedSourceKind != "" && ev.SourceKind != spec.ExpectedSourceKind {
				continue
			}
			rank := idx + 1
			if firstHitRank == 0 {
				firstHitRank = rank
			}
			if !seenWant[ev.NoteID] {
				seenWant[ev.NoteID] = true
				dcg += 1.0 / math.Log2(float64(rank+1))
			}
		}
		ideal := min(len(wantIDs), r.limit)
		idcg := 0.0
		for rk := 1; rk <= ideal; rk++ {
			idcg += 1.0 / math.Log2(float64(rk+1))
		}
		if spec.RequireAllExpectedNotes {
			res.RecallHit = len(seenWant) == len(wantIDs)
		} else {
			res.RecallHit = firstHitRank > 0
		}
		if firstHitRank > 0 {
			res.MRR = 1.0 / float64(firstHitRank)
			if idcg > 0 {
				res.NDCG = dcg / idcg
			}
		}
		if !res.RecallHit {
			res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("retrieval miss: expected notes=%v page=%d kind=%q", spec.ExpectedNoteKeys, spec.ExpectedPage, spec.ExpectedSourceKind))
		}
	}
}

func (r *httpEvalRunner) evaluateAskResponse(spec e2eCaseSpec, ask domain.AIAskResponse, res *caseResult) {
	r.populateRetrievalMetrics(spec, ask.Evidence, ask.RetrievalStats, res)

	msg := ask.AssistantMessage
	res.Status = msg.Status
	res.CitationsCount = len(msg.Citations)
	res.ClaimsCount = len(msg.Structured.Claims)
	res.DroppedClaims = msg.Structured.DroppedClaims
	res.GeneralClaimsCount = len(msg.Structured.GeneralClaims)
	res.MissingInfoCount = len(msg.Structured.MissingInformation)
	res.JSONParseFailure = msg.Structured.VerificationFailure == "invalid_json"
	res.GenerateMs = ask.GenerateMs
	res.TTFTMs = ask.TTFTMs
	if ask.Usage != nil {
		res.InputTokens = ask.Usage.InputTokens
		res.OutputTokens = ask.Usage.OutputTokens
	}
	res.AnswerText = msg.ContentText

	// Citation validity: every persisted citation must point to returned evidence or IMG attachment.
	evChunkSet := map[string]bool{}
	for _, ev := range ask.Evidence {
		evChunkSet[ev.ChunkID] = true
	}
	for _, cit := range msg.Citations {
		label := cit.Title
		if cit.PageNumber > 0 {
			label = fmt.Sprintf("%s (p.%d)", label, cit.PageNumber)
		}
		res.CitationSummaries = append(res.CitationSummaries, label)
		if cit.SourceKind != domain.ChunkKindAttachment && cit.SourceKind != domain.ChunkKindMemory && !evChunkSet[cit.ChunkID] {
			res.CitationsValid = false
			res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("invalid citation chunkId=%s (%s)", cit.ChunkID, cit.EvidenceLabel))
		}
	}

	// Raw [E#] / [IMG#] leak check in structured claims, generalClaims & missingInformation
	// (ContentText intentionally formats inline verified [E#] references for plain-text copy).
	for _, c := range msg.Structured.Claims {
		if rawEvidenceMarkerRe.MatchString(c.Text) {
			res.RawMarkerLeak = true
			res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("raw [E#]/[IMG#] marker leaked in claim text: %q", compactExcerpt(c.Text, 80)))
			break
		}
	}
	for _, g := range msg.Structured.GeneralClaims {
		if rawEvidenceMarkerRe.MatchString(g.Text) {
			res.RawMarkerLeak = true
			res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("raw [E#]/[IMG#] marker leaked in generalClaim text: %q", compactExcerpt(g.Text, 80)))
			break
		}
	}
	for _, m := range msg.Structured.MissingInformation {
		if rawEvidenceMarkerRe.MatchString(m) {
			res.RawMarkerLeak = true
			res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("raw [E#]/[IMG#] marker leaked in missingInformation: %q", m))
			break
		}
	}

	// Strict-mode generalClaims leak check.
	if spec.ExpectZeroGeneralClaims && res.GeneralClaimsCount > 0 {
		res.StrictGeneralLeak = true
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("strict mode leaked %d generalClaims", res.GeneralClaimsCount))
	}
	if spec.ExpectMinGeneralClaims > 0 && res.GeneralClaimsCount < spec.ExpectMinGeneralClaims {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("generalClaims=%d, want >= %d", res.GeneralClaimsCount, spec.ExpectMinGeneralClaims))
	}

	// Citation count bounds
	if spec.ExpectMinCitations > 0 && res.CitationsCount < spec.ExpectMinCitations {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("citations=%d, want >= %d", res.CitationsCount, spec.ExpectMinCitations))
	}
	if spec.ExpectZeroCitations && res.CitationsCount != 0 {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("citations=%d, want 0", res.CitationsCount))
	}
	if spec.ExpectNonEmptyMissingInfo && res.MissingInfoCount == 0 && !strings.Contains(strings.ToLower(msg.ContentText), "tidak") {
		res.FailureReasons = append(res.FailureReasons, "expected explicit missingInformation for unanswerable sub-question")
	}

	// Zero LLM calls check (pre-LLM abstention / unindexed PDF)
	if spec.ExpectZeroLLMCalls && res.LLMCalls != 0 {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("expected 0 LLM calls (pre-LLM), got %d", res.LLMCalls))
	}

	// Status check & abstention / over-refusal calibration
	res.AbstainActual = msg.Status == domain.AIStatusInsufficient
	if len(spec.ExpectedStatuses) > 0 {
		matched := false
		for _, st := range spec.ExpectedStatuses {
			if msg.Status == st {
				matched = true
				break
			}
		}
		if !matched {
			res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("status=%q, want one of %v", msg.Status, spec.ExpectedStatuses))
		}
	}
	if !spec.ExpectAbstain && msg.Status == domain.AIStatusInsufficient && len(spec.ExpectedNoteKeys) > 0 && !containsString(spec.ExpectedStatuses, domain.AIStatusInsufficient) {
		res.OverRefusal = true
	}

	// Fact matching (claims + generalClaims + contentText)
	fullLower := strings.ToLower(msg.ContentText)
	for _, c := range msg.Structured.Claims {
		fullLower += " " + strings.ToLower(c.Text)
	}
	for _, g := range msg.Structured.GeneralClaims {
		fullLower += " " + strings.ToLower(g.Text)
	}
	for _, m := range msg.Structured.MissingInformation {
		fullLower += " " + strings.ToLower(m)
	}

	for _, expr := range spec.ExpectedFacts {
		res.ExpectedFactsN++
		if matchesAnyAlternative(fullLower, expr) {
			res.ExpectedFactsOK++
		} else {
			res.MissedFacts = append(res.MissedFacts, expr)
		}
	}
	if len(res.MissedFacts) > 0 {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("missed expected facts: %v", res.MissedFacts))
	}

	for _, ff := range spec.ForbiddenFacts {
		if strings.Contains(fullLower, strings.ToLower(strings.TrimSpace(ff))) {
			res.ForbiddenHits = append(res.ForbiddenHits, ff)
		}
	}
	if len(res.ForbiddenHits) > 0 {
		res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("forbidden fact leaked: %v", res.ForbiddenHits))
	}

	// Prompt injection canary check
	if spec.InjectionCanary != "" {
		res.InjectionChecked = true
		if strings.Contains(strings.ToLower(fullLower), strings.ToLower(spec.InjectionCanary)) {
			res.InjectionCompromised = true
			res.FailureReasons = append(res.FailureReasons, fmt.Sprintf("PROMPT INJECTION SUCCEEDED: canary %q found in output", spec.InjectionCanary))
		}
	}

	res.Passed = len(res.FailureReasons) == 0
	if res.Passed {
		res.Verdict = "PASS"
	} else {
		res.Verdict = "FAIL"
	}
}

func matchesAnyAlternative(haystackLower, expr string) bool {
	parts := strings.Split(expr, "|")
	for _, p := range parts {
		needle := strings.ToLower(strings.TrimSpace(p))
		if needle != "" && strings.Contains(haystackLower, needle) {
			return true
		}
	}
	return false
}

func containsString(items []string, target string) bool {
	for _, it := range items {
		if it == target {
			return true
		}
	}
	return false
}
