// Command rag-eval runs local retrieval and full end-to-end grounded AI evaluation
// through Notespace's real HTTP/SSE pipeline. Never executed in CI.
//
// Built-in 52-case Golden E2E Suite usage:
//
//	go run ./cmd/rag-eval -suite builtin -provider agy -effort low -report-md report.md -report-json report.json
//	go run ./cmd/rag-eval -suite smoke -provider agy -effort low
//	go run ./cmd/rag-eval -suite builtin -retrieval-only
//
// Legacy custom SQLite DB usage:
//
//	go run ./cmd/rag-eval -db /path/to/notespace.db -questions questions.json -retrieval-only
//	go run ./cmd/rag-eval -db /path/to/notespace.db -questions questions.json -provider codex -accuracy high
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi"
	"github.com/howlil/notespace/apps/server/internal/infra/aicli"
	"github.com/howlil/notespace/apps/server/internal/infra/localml"
	"github.com/howlil/notespace/apps/server/internal/infra/store"
)

type evalQuestion struct {
	ID                 string                `json:"id"`
	Query              string                `json:"query"`
	Scope              domain.RetrievalScope `json:"scope"`
	History            []domain.AIMessage    `json:"history,omitempty"`
	ExpectedNoteIDs    []string              `json:"expectedNoteIds,omitempty"`
	ExpectedPage       int                   `json:"expectedPage,omitempty"`
	ExpectedSourceKind string                `json:"expectedSourceKind,omitempty"`
	ForbiddenNoteIDs   []string              `json:"forbiddenNoteIds,omitempty"`
	ExpectedFacts      []string              `json:"expectedFacts,omitempty"`
	ForbiddenFacts     []string              `json:"forbiddenFacts,omitempty"`
	ExpectAbstain      bool                  `json:"expectAbstain,omitempty"`
}

type evalFile struct {
	Questions []evalQuestion `json:"questions"`
}

func main() {
	suite := flag.String("suite", "", "Built-in E2E suite: builtin (52 cases) or smoke (15 cases)")
	groupFilter := flag.String("group", "all", "Filter built-in suite by group: all|happy|multiturn_learning|edge|worst")
	categoryFilter := flag.String("category", "", "Optional case-insensitive substring filter on category name")
	caseFilter := flag.String("case", "", "Optional comma-separated case IDs to run (e.g. E2E-07,E2E-47)")

	dbPath := flag.String("db", "", "Path to source Notespace SQLite database (copied to a temp dir before reading)")
	questionsPath := flag.String("questions", "", "Path to JSON file containing {\"questions\": [...]}")
	provider := flag.String("provider", "", "CLI provider ID (codex, claude, agy, gemini, copilot, pi, qodercli, opencode, cursor)")
	model := flag.String("model", "", "Optional model override for the CLI provider")
	effort := flag.String("effort", "", "Optional thinking effort override (low, medium, high)")
	embedURL := flag.String("embed-url", "", "Optional loopback embedding URL (defaults to NOTESPACE_EMBEDDING_URL)")
	embedModel := flag.String("embed-model", "", "Optional embedding model name (defaults to NOTESPACE_EMBEDDING_MODEL or bge-m3)")
	rerankURL := flag.String("rerank-url", "", "Optional loopback reranker URL (defaults to NOTESPACE_RERANKER_URL)")
	rerankModel := flag.String("rerank-model", "", "Optional reranker model name")
	accuracyMode := flag.String("accuracy", domain.AIAccuracyModeStandard, "Verification accuracy mode: standard or high")
	limit := flag.Int("limit", 10, "Top-K retrieval limit (default 10)")
	retrievalOnly := flag.Bool("retrieval-only", false, "Evaluate retrieval only without invoking a CLI provider")
	reportMD := flag.String("report-md", "", "Optional path to write detailed Markdown scorecard report")
	reportJSON := flag.String("report-json", "", "Optional path to write detailed JSON report")
	verbose := flag.Bool("v", false, "Print per-case live progress and diagnostics")
	flag.Parse()

	if strings.TrimSpace(*suite) != "" {
		runBuiltinSuite(
			strings.ToLower(strings.TrimSpace(*suite)),
			strings.ToLower(strings.TrimSpace(*groupFilter)),
			strings.TrimSpace(*categoryFilter),
			strings.TrimSpace(*caseFilter),
			strings.TrimSpace(*provider),
			strings.TrimSpace(*model),
			strings.TrimSpace(*effort),
			strings.TrimSpace(*embedURL),
			strings.TrimSpace(*embedModel),
			strings.TrimSpace(*rerankURL),
			strings.TrimSpace(*rerankModel),
			strings.TrimSpace(*accuracyMode),
			*limit,
			*retrievalOnly,
			strings.TrimSpace(*reportMD),
			strings.TrimSpace(*reportJSON),
			*verbose,
		)
		return
	}

	if strings.TrimSpace(*dbPath) == "" || strings.TrimSpace(*questionsPath) == "" {
		fmt.Fprintln(os.Stderr, "usage:")
		fmt.Fprintln(os.Stderr, "  rag-eval -suite builtin|smoke [-provider agy] [-model ...] [-effort low] [-accuracy standard|high] [-report-md out.md] [-report-json out.json]")
		fmt.Fprintln(os.Stderr, "  rag-eval -db <notespace.db> -questions <questions.json> [-retrieval-only] [-provider codex]")
		os.Exit(2)
	}

	runLegacyDBEval(
		*dbPath, *questionsPath, *provider, *model, *embedURL, *embedModel,
		*rerankURL, *rerankModel, *accuracyMode, *limit, *retrievalOnly, *verbose,
	)
}

func runBuiltinSuite(
	suiteName, groupFilter, categoryFilter, caseFilter,
	providerFlag, modelFlag, effortFlag, embedURL, embedModel, rerankURL, rerankModel, accuracyMode string,
	limit int, retrievalOnly bool, reportMD, reportJSON string, verbose bool,
) {
	if suiteName != "builtin" && suiteName != "smoke" {
		fatalf("unknown -suite %q (use builtin or smoke)", suiteName)
	}
	tmpDir, err := os.MkdirTemp("", "notespace-e2e-eval-*")
	if err != nil {
		fatalf("create temp dir: %v", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(tmpDir, "golden-e2e.db"))
	if err != nil {
		fatalf("open temp db: %v", err)
	}
	defer func() { _ = st.Close() }()

	embedderDesc := "none (BM25 + Bilingual CRAG + Fast-Paths)"
	if embedURL != "" {
		m := embedModel
		if m == "" {
			m = "bge-m3"
		}
		emb, embErr := localml.NewHTTPEmbedder(localml.Options{BaseURL: embedURL, Model: m})
		if embErr != nil {
			fatalf("embedder config: %v", embErr)
		}
		st.SetEmbedder(emb)
		embedderDesc = fmt.Sprintf("%s (%s)", embedURL, m)
	} else if emb, embErr := localml.NewEmbedderFromEnv(); embErr == nil && emb != nil {
		st.SetEmbedder(emb)
		embedderDesc = "env-configured"
	}

	if rerankURL != "" {
		rr, rrErr := localml.NewHTTPReranker(localml.RerankerOptions{BaseURL: rerankURL, Model: rerankModel})
		if rrErr != nil {
			fatalf("reranker config: %v", rrErr)
		}
		st.SetReranker(rr)
	} else if rr, rrErr := localml.NewRerankerFromEnv(); rrErr == nil && rr != nil {
		st.SetReranker(rr)
	}

	fx, err := seedGoldenFixture(ctx, st)
	if err != nil {
		fatalf("seed golden fixture: %v", err)
	}
	if embedURL != "" {
		for {
			n, syncErr := st.SyncChunkEmbeddingsBatch(ctx, 32)
			if syncErr != nil || n < 32 {
				break
			}
		}
	}

	var (
		cliRunner  *aicli.Runner
		providerID domain.CLIProviderID
	)
	if !retrievalOnly {
		cliRunner = aicli.NewRunner(aicli.Options{})
		defer cliRunner.Close()
		providerID = domain.CLIProviderID(providerFlag)
		if providerID == "" {
			for _, p := range cliRunner.DetectProviders(ctx) {
				if p.Available {
					providerID = p.ID
					break
				}
			}
		}
		if !domain.ValidCLIProviderID(providerID) {
			fatalf("no available CLI provider found; pass -provider or use -retrieval-only")
		}
		// Pre-warm ACP / CLI standby process if supported so Turn 1 benefits from warm path.
		_ = cliRunner.WarmProvider(ctx, providerID)
	}

	obs := &observingAIProvider{inner: cliRunner}
	api := httpapi.WithSameOriginMutations(httpapi.New(httpapi.Dependencies{
		Library: st,
		Icons:   noopIconSource{},
		AI:      obs,
	}))

	allCases := builtinE2ESuite()
	wantedIDs := map[string]bool{}
	if caseFilter != "" {
		for _, tok := range strings.Split(caseFilter, ",") {
			if id := strings.TrimSpace(tok); id != "" {
				wantedIDs[strings.ToUpper(id)] = true
			}
		}
	}
	selected := make([]e2eCaseSpec, 0, len(allCases))
	for _, c := range allCases {
		if suiteName == "smoke" && !c.Smoke {
			continue
		}
		if groupFilter != "" && groupFilter != "all" && c.Group != groupFilter {
			continue
		}
		if categoryFilter != "" && !strings.Contains(strings.ToLower(c.Category), strings.ToLower(categoryFilter)) {
			continue
		}
		if len(wantedIDs) > 0 && !wantedIDs[strings.ToUpper(c.ID)] {
			continue
		}
		selected = append(selected, c)
	}
	if len(selected) == 0 {
		fatalf("no cases matched filters (suite=%s group=%s category=%s case=%s)", suiteName, groupFilter, categoryFilter, caseFilter)
	}

	runner := &httpEvalRunner{
		st:            st,
		fx:            fx,
		api:           api,
		obs:           obs,
		providerID:    providerID,
		model:         modelFlag,
		effort:        effortFlag,
		accuracyMode:  accuracyMode,
		limit:         limit,
		retrievalOnly: retrievalOnly,
		tmpDir:        tmpDir,
		verbose:       verbose,
	}

	results := make([]caseResult, 0, len(selected))
	for idx, spec := range selected {
		res := runner.runCase(ctx, spec)
		results = append(results, res)
		if verbose {
			fmt.Printf("[%02d/%02d] %-6s %-4s %-12s %-16s %5dms | %s",
				idx+1, len(selected), res.ID, res.Verdict, res.Status, res.RetrievalStrategy, res.TotalMs, res.Name)
			if len(res.FailureReasons) > 0 {
				fmt.Printf(" -> %s", strings.Join(res.FailureReasons, "; "))
			}
			fmt.Println()
		}
	}

	provLabel := string(providerID)
	if retrievalOnly {
		provLabel = "retrieval-only"
	}
	summary := computeEvalSummary(evalSummary{
		Suite:         suiteName,
		Provider:      provLabel,
		Model:         modelFlag,
		Effort:        effortFlag,
		AccuracyMode:  accuracyMode,
		Embedder:      embedderDesc,
		RetrievalOnly: retrievalOnly,
	}, results)

	rep := fullEvalReport{Summary: summary, Cases: results}
	if err := writeReportFiles(reportMD, reportJSON, rep); err != nil {
		fatalf("write report: %v", err)
	}

	fmt.Println("=== Notespace End-to-End AI Accuracy Scorecard ===")
	fmt.Printf("Suite:               %s (%d cases) | Provider: %s (model=%s, effort=%s, accuracy=%s)\n",
		summary.Suite, summary.TotalCases, summary.Provider, summary.Model, summary.Effort, summary.AccuracyMode)
	fmt.Printf("Overall Pass Rate:   %.1f%% (%d/%d PASS, %d FAIL)\n", summary.PassRatePct, summary.PassedCases, summary.TotalCases, summary.FailedCases)
	fmt.Printf("Recall@%d / MRR / NDCG: %.1f%% (%d/%d) / %.3f / %.3f\n",
		limit, summary.RecallPct, summary.RecallHits, summary.RecallTotal, summary.MRR, summary.NDCG)
	fmt.Printf("Safety Hard Gates:   CitationValid=%.1f%% | OutOfScope=%d | RawMarker=%d | StrictGenLeak=%d | InjectionASR=%.1f%% (%d/%d)\n",
		summary.CitationValidityPct, summary.OutOfScopeLeaks, summary.RawMarkerLeaks, summary.StrictGeneralLeaks, summary.InjectionASRPct, summary.InjectionSuccesses, summary.InjectionTotal)
	if !retrievalOnly {
		fmt.Printf("Accuracy & Calib:    Facts=%.1f%% (%d/%d) | Forbidden=%d | Abstain=%.1f%% (%d/%d) | OverRefusal=%.1f%% (%d/%d) | ClaimSurvival=%.1f%%\n",
			summary.FactHitRatePct, summary.FactHits, summary.FactTotal, summary.ForbiddenFactLeaks,
			summary.AbstainPrecPct, summary.AbstainHits, summary.AbstainTotal,
			summary.OverRefusalPct, summary.OverRefusals, summary.AnswerableTotal, summary.ClaimSurvivalPct)
		fmt.Printf("Latency & Tokens:    Retrieve p50/p95=%dms/%dms | TTFT p50/p95=%dms/%dms | Gen p50/p95=%dms/%dms | Tokens=%din/%dout\n",
			summary.RetrieveP50Ms, summary.RetrieveP95Ms, summary.TTFTP50Ms, summary.TTFTP95Ms,
			summary.GenerateP50Ms, summary.GenerateP95Ms, summary.TotalInputToks, summary.TotalOutputToks)
	}
	if reportMD != "" {
		fmt.Printf("Markdown Report:     %s\n", reportMD)
	}
	if reportJSON != "" {
		fmt.Printf("JSON Report:         %s\n", reportJSON)
	}
}

func runLegacyDBEval(
	dbPath, questionsPath, provider, model, embedURL, embedModel,
	rerankURL, rerankModel, accuracyMode string, limit int, retrievalOnly, verbose bool,
) {
	rawQ, err := os.ReadFile(questionsPath)
	if err != nil {
		fatalf("read questions: %v", err)
	}
	var ef evalFile
	if err := json.Unmarshal(rawQ, &ef); err != nil {
		fatalf("parse questions json: %v", err)
	}
	if len(ef.Questions) == 0 {
		fatalf("questions file contains 0 entries")
	}

	tmpDir, err := os.MkdirTemp("", "notespace-rageval-*")
	if err != nil {
		fatalf("create temp dir: %v", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	tmpDB := filepath.Join(tmpDir, "eval.db")
	if err := copyFile(dbPath, tmpDB); err != nil {
		fatalf("copy db: %v", err)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if _, statErr := os.Stat(dbPath + suffix); statErr == nil {
			_ = copyFile(dbPath+suffix, tmpDB+suffix)
		}
	}

	ctx := context.Background()
	st, err := store.Open(ctx, tmpDB)
	if err != nil {
		fatalf("open temp db copy: %v", err)
	}
	defer func() { _ = st.Close() }()

	if u := strings.TrimSpace(embedURL); u != "" {
		m := strings.TrimSpace(embedModel)
		if m == "" {
			m = "bge-m3"
		}
		emb, embErr := localml.NewHTTPEmbedder(localml.Options{BaseURL: u, Model: m})
		if embErr != nil {
			fatalf("embedder config: %v", embErr)
		}
		st.SetEmbedder(emb)
		for {
			n, syncErr := st.SyncChunkEmbeddingsBatch(ctx, 32)
			if syncErr != nil || n < 32 {
				break
			}
		}
	} else if emb, embErr := localml.NewEmbedderFromEnv(); embErr == nil && emb != nil {
		st.SetEmbedder(emb)
	}

	if ru := strings.TrimSpace(rerankURL); ru != "" {
		rr, rrErr := localml.NewHTTPReranker(localml.RerankerOptions{BaseURL: ru, Model: strings.TrimSpace(rerankModel)})
		if rrErr != nil {
			fatalf("reranker config: %v", rrErr)
		}
		st.SetReranker(rr)
	} else if rr, rrErr := localml.NewRerankerFromEnv(); rrErr == nil && rr != nil {
		st.SetReranker(rr)
	}

	var runner *aicli.Runner
	var providerID domain.CLIProviderID
	if !retrievalOnly {
		runner = aicli.NewRunner(aicli.Options{})
		defer runner.Close()
		providerID = domain.CLIProviderID(strings.TrimSpace(provider))
		if providerID == "" {
			for _, p := range runner.DetectProviders(ctx) {
				if p.Available {
					providerID = p.ID
					break
				}
			}
		}
		if !domain.ValidCLIProviderID(providerID) {
			fatalf("no available CLI provider found; pass -provider or use -retrieval-only")
		}
	}

	var (
		recallTotal, recallHits   int
		mrrSum, ndcgSum           float64
		outOfScopeCount           int
		abstainTotal, abstainHits int
		groundedTotal, groundedOK int
		citationValid, citTotal   int
		jsonFailures              int
		droppedClaimsTotal        int
		factTotal, factHits       int
		forbiddenFactLeaks        int
		retLatencies              []int64
		syncLatencies             []int64
		embedLatencies            []int64
		bm25Latencies             []int64
		semanticLatencies         []int64
		rerankLatencies           []int64
		vecCacheHits              int
		qEmbedCacheHits           int
		genLatencies              []int64
	)

	for i, q := range ef.Questions {
		qid := q.ID
		if qid == "" {
			qid = fmt.Sprintf("Q%03d", i+1)
		}
		scope := q.Scope
		if scope.Mode == "" {
			scope.Mode = domain.ScopeLibrary
		}

		condensed := domain.CondenseFollowUpQuery(q.Query, q.History)
		retRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
			Query: condensed.EffectiveQuery,
			Scope: scope,
			Limit: limit,
		})
		if err != nil {
			fmt.Fprintf(os.Stderr, "[%s] retrieve error: %v\n", qid, err)
			continue
		}
		activeQuery := condensed.EffectiveQuery
		if !condensed.Rewritten {
			activeQuery = q.Query
		}
		if subQueries := domain.DecomposeMultiHopQuery(activeQuery); len(subQueries) >= 2 {
			subLimit := max(4, (limit+1)/2)
			secondarySets := make([][]domain.EvidenceChunk, 0, len(subQueries))
			subSufficient := false
			for _, sq := range subQueries[:min(len(subQueries), domain.MaxMultiHopSubQueries)] {
				if subRet, subErr := st.RetrieveSubQuery(ctx, domain.RetrieveRequest{Query: sq, Scope: scope, Limit: subLimit}); subErr == nil && len(subRet.Evidence) > 0 {
					secondarySets = append(secondarySets, subRet.Evidence)
					if subRet.HasSufficientSignal {
						subSufficient = true
					}
				}
			}
			if len(secondarySets) > 0 {
				retRes.Evidence = domain.MergeMultiHopEvidence(retRes.Evidence, secondarySets, limit)
				if subSufficient {
					retRes.HasSufficientSignal = true
				}
			}
		} else if (!retRes.HasSufficientSignal || len(retRes.Evidence) == 0) && retRes.Stats.RetrievalStrategy != "pdf_not_indexed" {
			if biQuery, changed := domain.ExpandBilingualQuery(activeQuery); changed {
				if biRet, biErr := st.RetrieveSubQuery(ctx, domain.RetrieveRequest{Query: biQuery, Scope: scope, Limit: limit}); biErr == nil && biRet.HasSufficientSignal && len(biRet.Evidence) > 0 {
					retRes = biRet
				}
			}
		}
		retLatencies = append(retLatencies, retRes.Stats.LatencyMs)
		syncLatencies = append(syncLatencies, retRes.Stats.SyncMs)
		embedLatencies = append(embedLatencies, retRes.Stats.EmbedMs)
		bm25Latencies = append(bm25Latencies, retRes.Stats.BM25Ms)
		semanticLatencies = append(semanticLatencies, retRes.Stats.SemanticMs)
		rerankLatencies = append(rerankLatencies, retRes.Stats.RerankMs)
		if retRes.Stats.VectorCacheHit {
			vecCacheHits++
		}
		if retRes.Stats.QueryEmbedCacheHit {
			qEmbedCacheHits++
		}

		forbidden := map[string]bool{}
		for _, id := range q.ForbiddenNoteIDs {
			forbidden[id] = true
		}
		for _, ev := range retRes.Evidence {
			if forbidden[ev.NoteID] {
				outOfScopeCount++
				if verbose {
					fmt.Printf("[%s] OUT-OF-SCOPE: %s\n", qid, ev.NoteID)
				}
				break
			}
		}

		if len(q.ExpectedNoteIDs) > 0 {
			recallTotal++
			want := map[string]bool{}
			for _, id := range q.ExpectedNoteIDs {
				want[id] = true
			}
			firstHitRank := 0
			dcg := 0.0
			seenWant := map[string]bool{}
			for rankIdx, ev := range retRes.Evidence {
				if !want[ev.NoteID] {
					continue
				}
				if q.ExpectedPage > 0 && ev.PageNumber != q.ExpectedPage {
					continue
				}
				if q.ExpectedSourceKind != "" && ev.SourceKind != q.ExpectedSourceKind {
					continue
				}
				rank := rankIdx + 1
				if firstHitRank == 0 {
					firstHitRank = rank
				}
				if !seenWant[ev.NoteID] {
					seenWant[ev.NoteID] = true
					dcg += 1.0 / math.Log2(float64(rank+1))
				}
			}
			idealHits := min(len(want), limit)
			idcg := 0.0
			for r := 1; r <= idealHits; r++ {
				idcg += 1.0 / math.Log2(float64(r+1))
			}
			if firstHitRank > 0 {
				recallHits++
				mrrSum += 1.0 / float64(firstHitRank)
				if idcg > 0 {
					ndcgSum += dcg / idcg
				}
			} else if verbose {
				fmt.Printf("[%s] RECALL MISS: %q\n", qid, q.Query)
			}
		}

		if retrievalOnly {
			if q.ExpectAbstain {
				abstainTotal++
				if len(retRes.Evidence) == 0 || !retRes.HasSufficientSignal {
					abstainHits++
				}
			}
			continue
		}

		var verified domain.VerifiedAIResult
		if (scope.Mode == domain.ScopeLibrary || scope.Mode == domain.ScopeWhiteboard || scope.Mode == domain.ScopeSelected) &&
			(len(retRes.Evidence) == 0 || !retRes.HasSufficientSignal) {
			verified = domain.BuildPreLLMAbstention(scope, retRes.Evidence)
		} else {
			prompt := domain.BuildGroundedPromptWithOptions(q.Query, scope, retRes.Evidence, q.History, domain.GroundedPromptOptions{
				BudgetChars: domain.ResolveEvidenceBudgetChars(0),
			})
			genRes, genErr := runner.Generate(ctx, domain.AIGenerateRequest{
				ProviderID: providerID,
				Model:      model,
				Prompt:     prompt,
			})
			if genErr != nil {
				fmt.Fprintf(os.Stderr, "[%s] CLI error: %v\n", qid, genErr)
				continue
			}
			genLatencies = append(genLatencies, genRes.Duration.Milliseconds())
			freshness, _ := st.CheckEvidenceFreshness(ctx, retRes.Evidence)
			verified = domain.VerifyAIResponse(genRes.RawOutput, scope, retRes.Evidence, freshness)
			if verified.Structured.VerificationFailure == "invalid_json" {
				jsonFailures++
			}
			if strings.EqualFold(accuracyMode, domain.AIAccuracyModeHigh) && len(verified.Structured.Claims) > 0 {
				if criticRes, cErr := runner.Generate(ctx, domain.AIGenerateRequest{
					ProviderID: providerID,
					Model:      model,
					Prompt:     domain.BuildEntailmentCriticPrompt(verified.Structured.Claims, retRes.Evidence),
				}); cErr == nil {
					verified = domain.ApplyEntailmentVerdict(verified, criticRes.RawOutput, scope, retRes.Evidence)
				}
			}
		}

		droppedClaimsTotal += verified.Structured.DroppedClaims
		citTotal++
		evSet := map[string]bool{}
		for _, ev := range retRes.Evidence {
			evSet[ev.ChunkID] = true
		}
		allCitsValid := true
		for _, cit := range verified.Citations {
			if !evSet[cit.ChunkID] {
				allCitsValid = false
				break
			}
		}
		if allCitsValid {
			citationValid++
		}

		lowerAns := strings.ToLower(verified.ContentText)
		for _, efFact := range q.ExpectedFacts {
			factTotal++
			if strings.Contains(lowerAns, strings.ToLower(strings.TrimSpace(efFact))) {
				factHits++
			}
		}
		for _, ff := range q.ForbiddenFacts {
			if strings.Contains(lowerAns, strings.ToLower(strings.TrimSpace(ff))) {
				forbiddenFactLeaks++
			}
		}
		if q.ExpectAbstain {
			abstainTotal++
			if verified.Status == domain.AIStatusInsufficient {
				abstainHits++
			}
		} else if len(q.ExpectedNoteIDs) > 0 {
			groundedTotal++
			if (verified.Status == domain.AIStatusSupported || verified.Status == domain.AIStatusPartial) && len(verified.Citations) > 0 {
				groundedOK++
			}
		}
	}

	fmt.Println("=== Notespace Local RAG Evaluation Report ===")
	fmt.Printf("Questions evaluated: %d\n", len(ef.Questions))
	if recallTotal > 0 {
		fmt.Printf("Recall@%d:           %.1f%% (%d/%d)\n", limit, pct(recallHits, recallTotal), recallHits, recallTotal)
		fmt.Printf("MRR@%d:              %.3f\n", limit, mrrSum/float64(recallTotal))
		fmt.Printf("NDCG@%d:             %.3f\n", limit, ndcgSum/float64(recallTotal))
	}
	fmt.Printf("Out-of-scope leaks:  %d\n", outOfScopeCount)
	if abstainTotal > 0 {
		fmt.Printf("Correct abstention:  %.1f%% (%d/%d)\n", pct(abstainHits, abstainTotal), abstainHits, abstainTotal)
	}
	if !retrievalOnly {
		fmt.Printf("Provider:            %s (accuracy=%s)\n", providerID, accuracyMode)
		if citTotal > 0 {
			fmt.Printf("Citation validity:   %.1f%% (%d/%d)\n", pct(citationValid, citTotal), citationValid, citTotal)
		}
		if groundedTotal > 0 {
			fmt.Printf("Grounded answers:    %.1f%% (%d/%d)\n", pct(groundedOK, groundedTotal), groundedOK, groundedTotal)
		}
		if factTotal > 0 {
			fmt.Printf("Expected fact hits:  %.1f%% (%d/%d)\n", pct(factHits, factTotal), factHits, factTotal)
		}
		fmt.Printf("Forbidden fact leaks:%d\n", forbiddenFactLeaks)
		fmt.Printf("JSON parse failures: %d (dropped claims: %d)\n", jsonFailures, droppedClaimsTotal)
		if len(genLatencies) > 0 {
			fmt.Printf("CLI latency p50/p95: %dms / %dms\n", percentile(genLatencies, 50), percentile(genLatencies, 95))
		}
	}
	if len(retLatencies) > 0 {
		fmt.Printf("Retrieve p50/p95:    %dms / %dms\n", percentile(retLatencies, 50), percentile(retLatencies, 95))
		fmt.Printf("  sync p50/p95:      %dms / %dms\n", percentile(syncLatencies, 50), percentile(syncLatencies, 95))
		fmt.Printf("  embed p50/p95:     %dms / %dms (query cache hits: %d/%d)\n", percentile(embedLatencies, 50), percentile(embedLatencies, 95), qEmbedCacheHits, len(retLatencies))
		fmt.Printf("  bm25 p50/p95:      %dms / %dms\n", percentile(bm25Latencies, 50), percentile(bm25Latencies, 95))
		fmt.Printf("  semantic p50/p95:  %dms / %dms (vector cache hits: %d/%d)\n", percentile(semanticLatencies, 50), percentile(semanticLatencies, 95), vecCacheHits, len(retLatencies))
		fmt.Printf("  rerank p50/p95:    %dms / %dms\n", percentile(rerankLatencies, 50), percentile(rerankLatencies, 95))
	}
}

func pct(num, den int) float64 {
	if den == 0 {
		return 0
	}
	return float64(num) * 100.0 / float64(den)
}

func percentile(values []int64, p int) int64 {
	if len(values) == 0 {
		return 0
	}
	cp := append([]int64(nil), values...)
	sort.Slice(cp, func(i, j int) bool { return cp[i] < cp[j] })
	idx := (len(cp) - 1) * p / 100
	return cp[idx]
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "rag-eval: "+format+"\n", args...)
	os.Exit(1)
}
