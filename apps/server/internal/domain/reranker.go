package domain

import (
	"context"
	"sort"
	"strings"
	"unicode/utf8"
)

// Reranker abstracts an optional Stage-2 cross-encoder reranker (e.g. local TEI/vLLM/Cohere-compatible
// /rerank endpoint on loopback) that scores (query, candidate) pairs after first-stage retrieval.
type Reranker interface {
	ModelID() string
	Available(ctx context.Context) bool
	Rerank(ctx context.Context, query string, candidates []EvidenceChunk) ([]float64, error)
}

// ApplyPerNoteDiversityCap prevents a single large document (e.g. an 80-page PDF) from
// monopolizing all Top-K evidence slots by capping first-pass hits per owning note/workspace
// and backfilling any remaining slots from spillover candidates in score order.
func ApplyPerNoteDiversityCap(candidates []EvidenceChunk, maxPerNote int, limit int) []EvidenceChunk {
	if len(candidates) == 0 || limit <= 0 {
		return nil
	}
	if maxPerNote <= 0 || maxPerNote >= limit {
		if len(candidates) > limit {
			return append([]EvidenceChunk(nil), candidates[:limit]...)
		}
		return append([]EvidenceChunk(nil), candidates...)
	}

	counts := make(map[string]int, len(candidates))
	selected := make([]EvidenceChunk, 0, min(len(candidates), limit))
	spillover := make([]EvidenceChunk, 0, len(candidates))

	for _, c := range candidates {
		ownerKey := c.NoteID
		if ownerKey == "" {
			ownerKey = "ws:" + c.WorkspaceID + ":" + c.SourceKind
		}
		if counts[ownerKey] < maxPerNote {
			counts[ownerKey]++
			selected = append(selected, c)
			if len(selected) >= limit {
				return selected
			}
		} else {
			spillover = append(spillover, c)
		}
	}

	for _, c := range spillover {
		if len(selected) >= limit {
			break
		}
		selected = append(selected, c)
	}
	return selected
}

// HeuristicRerank performs zero-dependency Stage-2 reranking over fused retrieval candidates
// using exact phrase alignment, ordered term proximity, header match, multi-channel consensus,
// and stub-length penalties while preserving deterministic tie-breaking.
func HeuristicRerank(query string, candidates []EvidenceChunk) []EvidenceChunk {
	if len(candidates) <= 1 {
		return candidates
	}
	terms, _ := RetrievalQueryTerms(query)
	normQuery := normalizeCompareText(query)

	// Normalize base retrieval scores into [0, 1] so heterogeneous scales (BM25 vs RRF) combine cleanly.
	maxBase := 0.0
	for _, c := range candidates {
		if c.Score > maxBase {
			maxBase = c.Score
		}
	}
	if maxBase <= 0 {
		maxBase = 1.0
	}

	type scored struct {
		chunk    EvidenceChunk
		rerank   float64
		origRank int
	}
	items := make([]scored, len(candidates))
	for i, c := range candidates {
		baseNorm := c.Score / maxBase
		headingStr := strings.Join(c.HeadingPath, " ")
		overallCov, headerCov := ComputeTermCoverage(c.Title, headingStr, c.Content, terms)

		score := baseNorm*0.55 + overallCov*0.20 + headerCov*0.15

		// Multi-channel consensus bonus (e.g. found by both BM25 and Semantic or Graph).
		if len(c.Signals) >= 2 {
			score += 0.12
		}

		// Exact normalized phrase bonus when multi-word query appears verbatim in title/content.
		if len(terms) >= 2 && normQuery != "" {
			haystack := normalizeCompareText(c.Title + " " + headingStr + " " + c.Content)
			if strings.Contains(haystack, normQuery) {
				score += 0.18
			} else if orderedProximityMatch(terms, haystack) {
				score += 0.10
			}
		}

		// Mild penalty for very short stub chunks unless they match the header directly.
		if utf8.RuneCountInString(strings.TrimSpace(c.Content)) < 40 && headerCov < 0.5 {
			score -= 0.08
		}

		cCopy := c
		cCopy.Score = score
		items[i] = scored{chunk: cCopy, rerank: score, origRank: i}
	}

	sort.Slice(items, func(i, j int) bool {
		if items[i].rerank != items[j].rerank {
			return items[i].rerank > items[j].rerank
		}
		return items[i].origRank < items[j].origRank
	})

	out := make([]EvidenceChunk, len(items))
	for i := range items {
		out[i] = items[i].chunk
	}
	return out
}

// ApplyCrossEncoderScores combines normalized cross-encoder relevance scores with first-stage
// rankings and re-sorts candidates descending.
func ApplyCrossEncoderScores(candidates []EvidenceChunk, scores []float64) []EvidenceChunk {
	if len(candidates) <= 1 || len(scores) != len(candidates) {
		return candidates
	}
	type scored struct {
		chunk    EvidenceChunk
		score    float64
		origRank int
	}
	items := make([]scored, len(candidates))
	for i, c := range candidates {
		cCopy := c
		cCopy.Score = scores[i]
		hasRerankSig := false
		for _, s := range cCopy.Signals {
			if s == "rerank" {
				hasRerankSig = true
				break
			}
		}
		if !hasRerankSig {
			cCopy.Signals = append(append([]string(nil), cCopy.Signals...), "rerank")
		}
		items[i] = scored{chunk: cCopy, score: scores[i], origRank: i}
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].score != items[j].score {
			return items[i].score > items[j].score
		}
		return items[i].origRank < items[j].origRank
	})
	out := make([]EvidenceChunk, len(items))
	for i := range items {
		out[i] = items[i].chunk
	}
	return out
}

// orderedProximityMatch reports whether at least 2 distinct query terms appear in order
// within a tight token window (<= 16 tokens) inside the normalized haystack.
func orderedProximityMatch(terms []string, normHaystack string) bool {
	if len(terms) < 2 || normHaystack == "" {
		return false
	}
	tokens := strings.Fields(normHaystack)
	if len(tokens) < 2 {
		return false
	}
	firstPos := -1
	secondMatched := false
	targetA := terms[0]
	targetB := terms[1]
	for i, tok := range tokens {
		if firstPos < 0 {
			if tok == targetA || (utf8.RuneCountInString(targetA) >= 3 && strings.HasPrefix(tok, targetA)) {
				firstPos = i
			}
			continue
		}
		if i-firstPos > 16 {
			if tok == targetA || (utf8.RuneCountInString(targetA) >= 3 && strings.HasPrefix(tok, targetA)) {
				firstPos = i
			} else {
				firstPos = -1
			}
			continue
		}
		if tok == targetB || (utf8.RuneCountInString(targetB) >= 3 && strings.HasPrefix(tok, targetB)) {
			secondMatched = true
			break
		}
	}
	return secondMatched
}
