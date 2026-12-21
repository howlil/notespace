// Command rag-eval runs local retrieval and optional end-to-end grounded CLI evaluation
// against a temporary copy of a Notespace SQLite database. Never executed in CI.
//
// Usage:
//
//	go run ./cmd/rag-eval -db /path/to/notespace.db -questions questions.json -retrieval-only
//	go run ./cmd/rag-eval -db /path/to/notespace.db -questions questions.json -provider codex
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/aicli"
	"github.com/howlil/notespace/apps/server/internal/infra/store"
)

type evalQuestion struct {
	ID                 string                `json:"id"`
	Query              string                `json:"query"`
	Scope              domain.RetrievalScope `json:"scope"`
	ExpectedNoteIDs    []string              `json:"expectedNoteIds,omitempty"`
	ExpectedPage       int                   `json:"expectedPage,omitempty"`
	ExpectedSourceKind string                `json:"expectedSourceKind,omitempty"`
	ForbiddenNoteIDs   []string              `json:"forbiddenNoteIds,omitempty"`
	ExpectAbstain      bool                  `json:"expectAbstain,omitempty"`
}

type evalFile struct {
	Questions []evalQuestion `json:"questions"`
}

func main() {
	dbPath := flag.String("db", "", "Path to source Notespace SQLite database (copied to a temp dir before reading)")
	questionsPath := flag.String("questions", "", "Path to JSON file containing {\"questions\": [...]}")
	provider := flag.String("provider", "", "CLI provider ID (codex, claude, gemini, copilot); ignored when -retrieval-only is set")
	model := flag.String("model", "", "Optional model override for the CLI provider")
	limit := flag.Int("limit", 10, "Top-K retrieval limit (default 10 for Recall@10)")
	retrievalOnly := flag.Bool("retrieval-only", false, "Evaluate retrieval only without invoking a CLI provider")
	verbose := flag.Bool("v", false, "Print per-question diagnostics")
	flag.Parse()

	if strings.TrimSpace(*dbPath) == "" || strings.TrimSpace(*questionsPath) == "" {
		fmt.Fprintln(os.Stderr, "usage: rag-eval -db <notespace.db> -questions <questions.json> [-retrieval-only] [-provider codex] [-model <name>]")
		os.Exit(2)
	}

	rawQ, err := os.ReadFile(*questionsPath)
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

	// Copy DB (+ WAL/SHM if present) into a temporary directory so live user data is never touched.
	tmpDir, err := os.MkdirTemp("", "notespace-rageval-*")
	if err != nil {
		fatalf("create temp dir: %v", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	tmpDB := filepath.Join(tmpDir, "eval.db")
	if err := copyFile(*dbPath, tmpDB); err != nil {
		fatalf("copy db: %v", err)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if _, statErr := os.Stat(*dbPath + suffix); statErr == nil {
			_ = copyFile(*dbPath+suffix, tmpDB+suffix)
		}
	}

	ctx := context.Background()
	st, err := store.Open(ctx, tmpDB)
	if err != nil {
		fatalf("open temp db copy: %v", err)
	}
	defer func() { _ = st.Close() }()

	var runner *aicli.Runner
	var providerID domain.CLIProviderID
	if !*retrievalOnly {
		runner = aicli.NewRunner(aicli.Options{})
		providerID = domain.CLIProviderID(strings.TrimSpace(*provider))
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
		outOfScopeCount           int
		abstainTotal, abstainHits int
		groundedTotal, groundedOK int
		citationValid, citTotal   int
		retLatencies              []int64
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

		retRes, err := st.Retrieve(ctx, domain.RetrieveRequest{
			Query: q.Query,
			Scope: scope,
			Limit: *limit,
		})
		if err != nil {
			fmt.Fprintf(os.Stderr, "[%s] retrieve error: %v\n", qid, err)
			continue
		}
		retLatencies = append(retLatencies, retRes.Stats.LatencyMs)

		// Check forbidden / out-of-scope hits.
		forbidden := map[string]bool{}
		for _, id := range q.ForbiddenNoteIDs {
			forbidden[id] = true
		}
		for _, ev := range retRes.Evidence {
			if forbidden[ev.NoteID] {
				outOfScopeCount++
				if *verbose {
					fmt.Printf("[%s] OUT-OF-SCOPE: %s\n", qid, ev.NoteID)
				}
				break
			}
		}

		// Check Recall@K.
		if len(q.ExpectedNoteIDs) > 0 {
			recallTotal++
			want := map[string]bool{}
			for _, id := range q.ExpectedNoteIDs {
				want[id] = true
			}
			hit := false
			for _, ev := range retRes.Evidence {
				if !want[ev.NoteID] {
					continue
				}
				if q.ExpectedPage > 0 && ev.PageNumber != q.ExpectedPage {
					continue
				}
				if q.ExpectedSourceKind != "" && ev.SourceKind != q.ExpectedSourceKind {
					continue
				}
				hit = true
				break
			}
			if hit {
				recallHits++
			} else if *verbose {
				fmt.Printf("[%s] RECALL MISS: %q (got %d chunks)\n", qid, q.Query, len(retRes.Evidence))
			}
		}

		if *retrievalOnly {
			if q.ExpectAbstain {
				abstainTotal++
				if len(retRes.Evidence) == 0 || !retRes.HasSufficientSignal {
					abstainHits++
				} else if *verbose {
					fmt.Printf("[%s] ABSTAIN MISS (retrieval signal too high): top=%s score=%.2f\n", qid, retRes.Evidence[0].Title, retRes.Evidence[0].Score)
				}
			}
			continue
		}

		// End-to-end grounded generation + Layer 4 verification.
		var verified domain.VerifiedAIResult
		if (scope.Mode == domain.ScopeLibrary || scope.Mode == domain.ScopeWhiteboard || scope.Mode == domain.ScopeSelected) &&
			(len(retRes.Evidence) == 0 || !retRes.HasSufficientSignal) {
			verified = domain.BuildPreLLMAbstention(scope, retRes.Evidence)
		} else {
			prompt := domain.BuildGroundedPrompt(q.Query, scope, retRes.Evidence, nil)
			genRes, genErr := runner.Generate(ctx, domain.AIGenerateRequest{
				ProviderID: providerID,
				Model:      *model,
				Prompt:     prompt,
			})
			if genErr != nil {
				fmt.Fprintf(os.Stderr, "[%s] CLI error: %v\n", qid, genErr)
				continue
			}
			genLatencies = append(genLatencies, genRes.Duration.Milliseconds())
			freshness, _ := st.CheckEvidenceFreshness(ctx, retRes.Evidence)
			verified = domain.VerifyAIResponse(genRes.RawOutput, scope, retRes.Evidence, freshness)
		}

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

		if q.ExpectAbstain {
			abstainTotal++
			if verified.Status == domain.AIStatusInsufficient {
				abstainHits++
			} else if *verbose {
				fmt.Printf("[%s] ABSTAIN MISS: status=%s\n", qid, verified.Status)
			}
		} else if len(q.ExpectedNoteIDs) > 0 {
			groundedTotal++
			if (verified.Status == domain.AIStatusSupported || verified.Status == domain.AIStatusPartial) && len(verified.Citations) > 0 {
				groundedOK++
			} else if *verbose {
				fmt.Printf("[%s] GROUNDED MISS: status=%s cits=%d\n", qid, verified.Status, len(verified.Citations))
			}
		}
	}

	fmt.Println("=== Notespace Local RAG Evaluation Report ===")
	fmt.Printf("Questions evaluated: %d\n", len(ef.Questions))
	if recallTotal > 0 {
		fmt.Printf("Recall@%d:           %.1f%% (%d/%d)\n", *limit, pct(recallHits, recallTotal), recallHits, recallTotal)
	}
	fmt.Printf("Out-of-scope leaks:  %d\n", outOfScopeCount)
	if abstainTotal > 0 {
		fmt.Printf("Correct abstention:  %.1f%% (%d/%d)\n", pct(abstainHits, abstainTotal), abstainHits, abstainTotal)
	}
	if !*retrievalOnly {
		fmt.Printf("Provider:            %s\n", providerID)
		if citTotal > 0 {
			fmt.Printf("Citation validity:   %.1f%% (%d/%d)\n", pct(citationValid, citTotal), citationValid, citTotal)
		}
		if groundedTotal > 0 {
			fmt.Printf("Grounded answers:    %.1f%% (%d/%d)\n", pct(groundedOK, groundedTotal), groundedOK, groundedTotal)
		}
		if len(genLatencies) > 0 {
			fmt.Printf("CLI latency p50/p95: %dms / %dms\n", percentile(genLatencies, 50), percentile(genLatencies, 95))
		}
	}
	if len(retLatencies) > 0 {
		fmt.Printf("Retrieve p50/p95:    %dms / %dms\n", percentile(retLatencies, 50), percentile(retLatencies, 95))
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
