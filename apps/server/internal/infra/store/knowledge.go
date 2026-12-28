package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

type retrieveOptions struct {
	SkipStaleCheck    bool
	SkipOnDemandEmbed bool
}

// Retrieve synchronizes stale derived knowledge chunks lazily (0ms generation check when
// no authoring writes occurred), evaluates deterministic fast-paths before calling the
// embedder, executes BM25 + query embedding in parallel, and fuses hybrid channels via RRF.
func (s *Store) Retrieve(ctx context.Context, rawReq domain.RetrieveRequest) (domain.RetrieveResponse, error) {
	return s.retrieveInternal(ctx, rawReq, retrieveOptions{})
}

// RetrieveSubQuery executes a secondary CRAG/multi-hop retrieval without repeating the
// index staleness check or on-demand chunk embedding already performed by the primary pass.
func (s *Store) RetrieveSubQuery(ctx context.Context, rawReq domain.RetrieveRequest) (domain.RetrieveResponse, error) {
	return s.retrieveInternal(ctx, rawReq, retrieveOptions{
		SkipStaleCheck:    true,
		SkipOnDemandEmbed: true,
	})
}

func (s *Store) ensureKnowledgeIndexSynced(ctx context.Context) (syncedNotes int, syncedBoards int, syncMs int64, err error) {
	gen := s.db.WriteSeq()
	if s.knowledgeSyncedGen.Load() >= gen {
		return 0, 0, 0, nil
	}
	syncStart := time.Now()
	stale, err := s.knowledgeIndexIsStale(ctx)
	if err != nil {
		return 0, 0, 0, err
	}
	if stale {
		domain.EmitRetrieveProgress(ctx, domain.RetrieveProgressEvent{
			Phase:  "syncing",
			Status: "active",
			Label:  "Updating note indexâ€¦",
		})
		syncedNotes, syncedBoards, err = s.syncKnowledgeIndex(ctx)
		if err != nil {
			return 0, 0, 0, err
		}
		syncMs = time.Since(syncStart).Milliseconds()
		var syncParts []string
		if syncedNotes > 0 {
			syncParts = append(syncParts, fmt.Sprintf("%d notes", syncedNotes))
		}
		if syncedBoards > 0 {
			syncParts = append(syncParts, fmt.Sprintf("%d whiteboards", syncedBoards))
		}
		syncDetail := "Index refreshed"
		if len(syncParts) > 0 {
			syncDetail = "Synced " + strings.Join(syncParts, " & ")
		}
		domain.EmitRetrieveProgress(ctx, domain.RetrieveProgressEvent{
			Phase:      "syncing",
			Status:     "done",
			Label:      "Updated note index",
			Detail:     syncDetail,
			DurationMs: syncMs,
			Meta: map[string]any{
				"syncedNotes":      syncedNotes,
				"syncedWorkspaces": syncedBoards,
			},
		})
	} else {
		syncMs = time.Since(syncStart).Milliseconds()
	}
	s.advanceKnowledgeSyncedGen(gen)
	return syncedNotes, syncedBoards, syncMs, nil
}

func (s *Store) retrieveInternal(ctx context.Context, rawReq domain.RetrieveRequest, opts retrieveOptions) (domain.RetrieveResponse, error) {
	started := time.Now()
	req, err := domain.ValidateRetrieveRequest(rawReq)
	if err != nil {
		return domain.RetrieveResponse{}, err
	}

	resp := domain.RetrieveResponse{
		Query:    req.Query,
		Scope:    req.Scope,
		Evidence: []domain.EvidenceChunk{},
		Stats: domain.RetrieveStats{
			ActiveChannels: []string{},
		},
	}

	if req.Scope.Mode == domain.ScopeGeneral {
		resp.Stats.LatencyMs = time.Since(started).Milliseconds()
		return resp, nil
	}

	if !opts.SkipStaleCheck {
		syncedNotes, syncedBoards, syncMs, syncErr := s.ensureKnowledgeIndexSynced(ctx)
		if syncErr != nil {
			return domain.RetrieveResponse{}, syncErr
		}
		resp.Stats.SyncedNotes = syncedNotes
		resp.Stats.SyncedBoards = syncedBoards
		resp.Stats.SyncMs = syncMs
	}

	retrieveStart := time.Now()
	domain.EmitRetrieveProgress(ctx, domain.RetrieveProgressEvent{
		Phase:  "retrieving",
		Status: "active",
		Label:  "Searching your notesâ€¦",
	})

	// Phase 1a: Evaluate scope existence and deterministic fast-paths BEFORE calling the local
	// embedder so explicit-page, active-page, direct-scope, and unindexed-PDF queries incur
	// zero embedding latency.
	var bypassed bool
	err = s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		if req.Scope.Mode == domain.ScopeWhiteboard || (req.Scope.Mode == domain.ScopeHybrid && req.Scope.WorkspaceID != "" && len(req.Scope.NoteIDs) == 0) {
			var exists int
			if err := tx.QueryRowContext(ctx, `SELECT COUNT(1) FROM projects WHERE id=?`, req.Scope.WorkspaceID).Scan(&exists); err != nil {
				return err
			}
			if exists == 0 {
				return domain.ErrWorkspaceNotFound
			}
		}

		// If scoped strictly to a single PDF source card whose PDF text is NOT indexed yet and
		// that has no substantive manual notes/highlights, diagnose pdf_not_indexed immediately
		// rather than returning a 1-line title stub as "direct_scope" or "outline_scope".
		unindexedPDFStub := false
		if isSingleSelectedNote(req.Scope) && noteHasUnindexedPDFSourceTx(ctx, tx, req.Scope.NoteIDs[0]) {
			scopeWhere, scopeArgs := buildScopeWhereClause(req.Scope)
			var totalChars int
			if err := tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(length(c.content)), 0) FROM knowledge_chunks c WHERE `+scopeWhere, scopeArgs...).Scan(&totalChars); err == nil && totalChars < 240 {
				unindexedPDFStub = true
			}
		}
		if unindexedPDFStub {
			resp.Evidence = []domain.EvidenceChunk{}
			resp.Stats.CandidateCount = 0
			resp.Stats.ActiveChannels = []string{"pdf_not_indexed"}
			resp.Stats.RetrievalStrategy = "pdf_not_indexed"
			resp.HasSufficientSignal = false
			bypassed = true
			return nil
		}

		// Explicit PDF page or page-range fast-path (e.g. "jelaskan halaman 250", "page 250-252", "p.250")
		// so direct page questions load the exact requested pages instead of falling back to book TOC sampling.
		if isSingleSelectedNote(req.Scope) {
			if startPage, endPage, hasExplicitPage := domain.ParseExplicitPageRange(req.Query); hasExplicitPage {
				pageChunks, pageErr := loadPageRangeChunksTx(ctx, tx, req.Scope.NoteIDs[0], startPage, endPage, max(req.Limit, 10))
				if pageErr != nil {
					return pageErr
				}
				if len(pageChunks) > 0 {
					resp.Evidence = pageChunks
					resp.Stats.CandidateCount = len(pageChunks)
					resp.Stats.ActiveChannels = []string{"explicit_page"}
					resp.Stats.RetrievalStrategy = "explicit_page"
					resp.HasSufficientSignal = true
					bypassed = true
					return nil
				}
			} else if chapterNum, hasExplicitChapter := domain.ParseExplicitChapterNumber(req.Query); hasExplicitChapter {
				chChunks, _, _, chErr := loadPDFChapterChunksTx(ctx, tx, req.Scope.NoteIDs[0], chapterNum, max(req.Limit, 10))
				if chErr != nil {
					return chErr
				}
				if len(chChunks) > 0 {
					resp.Evidence = chChunks
					resp.Stats.CandidateCount = len(chChunks)
					resp.Stats.ActiveChannels = []string{"explicit_chapter"}
					resp.Stats.RetrievalStrategy = "explicit_chapter"
					resp.HasSufficientSignal = true
					bypassed = true
					return nil
				}
			}
		}

		// Active-page window fast-path when reading a single PDF and asking about "this page" / "halaman ini".
		if isSingleSelectedNote(req.Scope) && req.Scope.ActivePage > 0 && domain.HasActivePageIntent(req.Query) {
			activeChunks, activeErr := loadActivePageChunksTx(ctx, tx, req.Scope.NoteIDs[0], req.Scope.ActivePage, max(req.Limit, 8))
			if activeErr != nil {
				return activeErr
			}
			if len(activeChunks) > 0 {
				resp.Evidence = activeChunks
				resp.Stats.CandidateCount = len(activeChunks)
				resp.Stats.ActiveChannels = []string{"active_page"}
				resp.Stats.RetrievalStrategy = "active_page"
				resp.HasSufficientSignal = true
				bypassed = true
				return nil
			}
		}

		// Dedicated PDF Table of Contents fast-path (e.g. "apa aja daftar isinya", "table of contents"):
		// serves the complete level-aware pdf_overview chunk (+ optional highlights) directly without
		// loading 8-10 sampled chapter pages or invoking the embedder.
		if isSingleSelectedNote(req.Scope) && domain.HasPDFTOCIntent(req.Query) {
			tocChunks, tocErr := loadPDFTOCOnlyChunksTx(ctx, tx, req.Scope.NoteIDs[0])
			if tocErr != nil {
				return tocErr
			}
			if len(tocChunks) > 0 {
				resp.Evidence = tocChunks
				resp.Stats.CandidateCount = len(tocChunks)
				resp.Stats.ActiveChannels = []string{"pdf_toc"}
				resp.Stats.RetrievalStrategy = "pdf_toc"
				resp.HasSufficientSignal = true
				bypassed = true
				return nil
			}
		}

		// Direct-context bypass for explicitly scoped holistic/summary queries (e.g. "rangkum ini"
		// on selected notes or a compact whiteboard) when all in-scope chunks fit comfortably in budget.
		if shouldTryDirectScopeBypass(req) {
			directChunks, ok, directErr := loadDirectScopeChunksTx(ctx, tx, req)
			if directErr != nil {
				return directErr
			}
			if ok && len(directChunks) > 0 {
				resp.Evidence = directChunks
				resp.Stats.CandidateCount = len(directChunks)
				resp.Stats.ActiveChannels = []string{"direct_scope"}
				resp.Stats.RetrievalStrategy = "direct_scope"
				resp.HasSufficientSignal = true
				bypassed = true
				return nil
			}
		}
		return nil
	})
	if err != nil {
		return domain.RetrieveResponse{}, err
	}

	var stage1Candidates []domain.EvidenceChunk
	var strongConsensus bool

	if !bypassed {
		intent := domain.ParseQueryIntent(req.Query, time.Now())
		candidateLimit := max(24, req.Limit*3)
		bm25Req := req
		bm25Req.Limit = candidateLimit

		// Phase 1b: Execute query embedding (LRU cached / HTTP loopback) and BM25 FTS5 in parallel.
		var (
			queryVec      []float32
			embedModelID  string
			embedProfile  domain.EmbeddingProfile
			embedCacheHit bool
			embedMs       int64
			embWG         sync.WaitGroup
		)
		if emb := s.currentEmbedder(); emb != nil {
			embWG.Add(1)
			go func() {
				defer embWG.Done()
				eStart := time.Now()
				if !emb.Available(ctx) {
					return
				}
				embedModelID = emb.ModelID()
				embedProfile = domain.EmbeddingProfileForModel(embedModelID)
				if !opts.SkipOnDemandEmbed && (req.Scope.Mode == domain.ScopeSelected || req.Scope.Mode == domain.ScopeWhiteboard ||
					(req.Scope.Mode == domain.ScopeHybrid && (len(req.Scope.NoteIDs) > 0 || req.Scope.WorkspaceID != ""))) {
					s.syncScopePendingEmbeddings(ctx, req.Scope, emb, onDemandEmbedMaxBatchSize)
				}
				queryVec, embedCacheHit = s.resolveQueryEmbedding(ctx, emb, embedProfile, req.Query)
				embedMs = time.Since(eStart).Milliseconds()
			}()
		}

		var (
			bm25Evidence  []domain.EvidenceChunk
			bm25CandCount int
			topCoverage   float64
		)
		bm25Start := time.Now()
		err = s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
			var queryErr error
			bm25Evidence, bm25CandCount, topCoverage, queryErr = queryKnowledgeBM25Tx(ctx, tx, bm25Req, intent)
			return queryErr
		})
		resp.Stats.BM25Ms = time.Since(bm25Start).Milliseconds()

		embWG.Wait()
		resp.Stats.EmbedMs = embedMs
		resp.Stats.QueryEmbedCacheHit = embedCacheHit
		if err != nil {
			return domain.RetrieveResponse{}, err
		}

		_, _, terms := domain.BuildRetrievalFTSQueries(req.Query)
		bm25Sufficient := len(bm25Evidence) > 0 && hasSufficientBM25Signal(bm25Evidence[0].Score, topCoverage, len(terms))

		// Phase 1c: Semantic vector search (via scope-aware RAM int8 index + exact top-K float32 rescore),
		// outline/PDF rescue fallback, 1-hop knowledge graph expansion, and Reciprocal Rank Fusion.
		semStart := time.Now()
		err = s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
			var semanticEvidence []domain.EvidenceChunk
			var topCosine, medianCosine float64
			var semanticSampleCount int
			var vecCacheHit bool
			if len(queryVec) > 0 {
				var semErr error
				semanticEvidence, topCosine, medianCosine, semanticSampleCount, vecCacheHit, semErr = queryKnowledgeSemanticTx(ctx, tx, s.vectorCache, req, embedModelID, queryVec, candidateLimit)
				if semErr != nil {
					return semErr
				}
			}
			resp.Stats.VectorCacheHit = vecCacheHit
			semSufficient := len(semanticEvidence) > 0 && domain.IsSemanticSignalSufficient(topCosine, medianCosine, semanticSampleCount, embedProfile)

			// Consensus short-circuit hint for Stage-2 cross-encoder reranking.
			if bm25Sufficient && semSufficient && len(bm25Evidence) >= 2 && len(semanticEvidence) >= 2 &&
				bm25Evidence[0].ChunkID == semanticEvidence[0].ChunkID &&
				bm25Evidence[1].ChunkID == semanticEvidence[1].ChunkID {
				strongConsensus = true
			}

			// Outline-first fallback for holistic orientation ("jelaskan saya ini apa ya", "mulai dari mana",
			// "ringkas masing-masing chapter di buku ini"), collection-level aggregation, or structured filter queries.
			isHolistic := domain.HasHolisticScopeIntent(req.Query)
			if !bm25Sufficient && !semSufficient && (isHolistic || intent.IsAggregation || len(intent.Tags) > 0 || intent.DateFrom != "") {
				outlineChunks, outlineErr := loadOutlineScopeChunksTx(ctx, tx, req, intent, isHolistic)
				if outlineErr != nil {
					return outlineErr
				}
				if len(outlineChunks) > 0 {
					resp.Evidence = outlineChunks
					resp.Stats.CandidateCount = len(outlineChunks)
					resp.Stats.ActiveChannels = []string{"outline_scope"}
					resp.Stats.RetrievalStrategy = "outline_scope"
					resp.HasSufficientSignal = true
					bypassed = true
					return nil
				}
			}

			// Single-PDF rescue fallback: when scoped to a single PDF card and lexical/semantic retrieval
			// did not yield sufficient signal (e.g., cross-language ID->EN query or unindexed PDF),
			// either supply the PDF's TOC + active page + sampled chapters, or diagnose pdf_not_indexed.
			if !bm25Sufficient && !semSufficient && isSingleSelectedNote(req.Scope) {
				noteID := req.Scope.NoteIDs[0]
				if hasPDFSourceChunksTx(ctx, tx, noteID) {
					rescueChunks, rescueErr := loadPDFOutlineAndChapterSampleTx(ctx, tx, noteID, req.Scope.ActivePage, max(req.Limit, 10))
					if rescueErr != nil {
						return rescueErr
					}
					if len(rescueChunks) > 0 {
						resp.Evidence = rescueChunks
						resp.Stats.CandidateCount = len(rescueChunks)
						resp.Stats.ActiveChannels = []string{"pdf_outline_rescue"}
						resp.Stats.RetrievalStrategy = "pdf_outline_rescue"
						resp.HasSufficientSignal = true
						bypassed = true
						return nil
					}
				} else if noteHasUnindexedPDFSourceTx(ctx, tx, noteID) {
					resp.Evidence = []domain.EvidenceChunk{}
					resp.Stats.CandidateCount = 0
					resp.Stats.ActiveChannels = []string{"pdf_not_indexed"}
					resp.Stats.RetrievalStrategy = "pdf_not_indexed"
					resp.HasSufficientSignal = false
					bypassed = true
					return nil
				}
			}

			resp.HasSufficientSignal = bm25Sufficient || semSufficient

			// 1-hop Knowledge Graph expansion (note_references + note_highlights) strictly inside scope,
			// only activated when primary retrieval already found sufficient signal.
			var graphEvidence []domain.EvidenceChunk
			if resp.HasSufficientSignal {
				seeds := bm25Evidence
				if len(seeds) == 0 {
					seeds = semanticEvidence
				}
				if gHits, gErr := queryKnowledgeGraphExpansionTx(ctx, tx, req, seeds, graphMaxExpansionChunks); gErr == nil && len(gHits) > 0 {
					graphEvidence = gHits
				}
			}

			// Fuse all active channels (BM25, Semantic, Graph) via Reciprocal Rank Fusion when >= 2 channels hit.
			activeLists := make([]domain.RRFList, 0, 3)
			activeChannels := []string{"bm25"}
			byID := make(map[string]domain.EvidenceChunk, len(bm25Evidence)+len(semanticEvidence)+len(graphEvidence))

			if len(bm25Evidence) > 0 {
				ids := make([]string, len(bm25Evidence))
				for i, ev := range bm25Evidence {
					ids[i] = ev.ChunkID
					byID[ev.ChunkID] = ev
				}
				activeLists = append(activeLists, domain.RRFList{Channel: "bm25", Weight: 1.0, IDs: ids})
			}
			if len(semanticEvidence) > 0 {
				ids := make([]string, len(semanticEvidence))
				for i, ev := range semanticEvidence {
					ids[i] = ev.ChunkID
					if _, exists := byID[ev.ChunkID]; !exists {
						byID[ev.ChunkID] = ev
					}
				}
				activeLists = append(activeLists, domain.RRFList{Channel: "semantic", Weight: 1.0, IDs: ids})
				activeChannels = append(activeChannels, "semantic")
			}
			if len(graphEvidence) > 0 {
				ids := make([]string, len(graphEvidence))
				for i, ev := range graphEvidence {
					ids[i] = ev.ChunkID
					if _, exists := byID[ev.ChunkID]; !exists {
						byID[ev.ChunkID] = ev
					}
				}
				activeLists = append(activeLists, domain.RRFList{Channel: "graph", Weight: 0.55, IDs: ids})
				activeChannels = append(activeChannels, "graph")
			}

			if len(activeLists) == 0 {
				resp.Evidence = []domain.EvidenceChunk{}
				resp.Stats.CandidateCount = 0
				resp.Stats.ActiveChannels = []string{"bm25"}
				resp.Stats.RetrievalStrategy = "bm25"
				return nil
			}

			if len(activeLists) == 1 && len(bm25Evidence) > 0 {
				stage1Candidates = bm25Evidence
				resp.Stats.CandidateCount = bm25CandCount
				resp.Stats.ActiveChannels = activeChannels
				resp.Stats.RetrievalStrategy = "bm25"
				return nil
			}

			fused := domain.ReciprocalRankFusion(domain.DefaultRRFK, activeLists...)
			resp.Stats.CandidateCount = len(fused)
			resp.Stats.ActiveChannels = activeChannels
			resp.Stats.RetrievalStrategy = "hybrid"
			if len(fused) > candidateLimit {
				fused = fused[:candidateLimit]
			}
			merged := make([]domain.EvidenceChunk, len(fused))
			for i, cand := range fused {
				ev := byID[cand.ID]
				ev.Score = cand.Score
				ev.Signals = cand.Signals
				merged[i] = ev
			}
			stage1Candidates = merged
			return nil
		})
		resp.Stats.SemanticMs = time.Since(semStart).Milliseconds()
		if err != nil {
			return domain.RetrieveResponse{}, err
		}
	}

	retrieveStepStatus := "done"
	retrieveStepLabel := "Searched notes"
	retrieveStepDetail := ""
	totalFound := len(resp.Evidence)
	if !bypassed {
		totalFound = len(stage1Candidates)
	}
	switch {
	case resp.Stats.RetrievalStrategy == "pdf_not_indexed":
		retrieveStepStatus = "warning"
		retrieveStepLabel = "PDF text not indexed yet"
		retrieveStepDetail = "Extract PDF text so AI can read its pages and chapters"
	case totalFound == 0:
		retrieveStepStatus = "warning"
		retrieveStepLabel = "Searched notes (no matches)"
		retrieveStepDetail = "0 matching passages in scope"
	case resp.Stats.RetrievalStrategy == "explicit_page":
		if sp, ep, ok := domain.ParseExplicitPageRange(req.Query); ok {
			if sp == ep {
				retrieveStepLabel = fmt.Sprintf("Read page %d", sp)
			} else {
				retrieveStepLabel = fmt.Sprintf("Read pages %dâ€“%d", sp, ep)
			}
		} else {
			retrieveStepLabel = "Read requested page"
		}
		retrieveStepDetail = fmt.Sprintf("%d passages from requested page(s)", totalFound)
	case resp.Stats.RetrievalStrategy == "explicit_chapter":
		if ch, ok := domain.ParseExplicitChapterNumber(req.Query); ok {
			retrieveStepLabel = fmt.Sprintf("Read Chapter %d", ch)
		} else {
			retrieveStepLabel = "Read requested chapter"
		}
		retrieveStepDetail = fmt.Sprintf("%d passages across chapter", totalFound)
	case resp.Stats.RetrievalStrategy == "active_page":
		retrieveStepLabel = fmt.Sprintf("Read page %d", req.Scope.ActivePage)
		retrieveStepDetail = fmt.Sprintf("%d passages from surrounding pages", totalFound)
	case resp.Stats.RetrievalStrategy == "pdf_toc":
		retrieveStepLabel = "Read Table of Contents"
		retrieveStepDetail = "Complete Table of Contents"
	case resp.Stats.RetrievalStrategy == "pdf_outline_rescue":
		retrieveStepLabel = "Read document outline & chapters"
		retrieveStepDetail = fmt.Sprintf("%d passages across book", totalFound)
	case resp.Stats.RetrievalStrategy == "outline_scope":
		retrieveStepLabel = "Read document outline"
		retrieveStepDetail = fmt.Sprintf("%d structural passages", totalFound)
	}

	domain.EmitRetrieveProgress(ctx, domain.RetrieveProgressEvent{
		Phase:      "retrieving",
		Status:     retrieveStepStatus,
		Label:      retrieveStepLabel,
		Detail:     retrieveStepDetail,
		DurationMs: time.Since(retrieveStart).Milliseconds(),
		Meta: map[string]any{
			"strategy":       resp.Stats.RetrievalStrategy,
			"channels":       resp.Stats.ActiveChannels,
			"candidateCount": resp.Stats.CandidateCount,
		},
	})

	// Stage 2 (outside SQLite read tx): Budgeted cross-encoder or zero-dependency heuristic reranking,
	// per-note diversity capping, and adaptive neighbor window expansion.
	if !bypassed && len(stage1Candidates) > 0 {
		rerankStart := time.Now()
		if len(stage1Candidates) > 1 {
			domain.EmitRetrieveProgress(ctx, domain.RetrieveProgressEvent{
				Phase:  "reranking",
				Status: "active",
				Label:  "Ranking best passagesâ€¦",
				Detail: fmt.Sprintf("Evaluating %d candidates", len(stage1Candidates)),
			})
		}
		reranked := stage1Candidates
		if rr := s.currentReranker(); rr != nil && !strongConsensus && rr.Available(ctx) && len(reranked) > 1 {
			// Cap cross-encoder evaluation to top-16 candidates ("retrieve broad, rerank narrow")
			// so local CPU rerankers stay within low-latency budgets.
			const maxCrossEncoderCandidates = 16
			toScore := reranked
			var tail []domain.EvidenceChunk
			if len(toScore) > maxCrossEncoderCandidates {
				tail = toScore[maxCrossEncoderCandidates:]
				toScore = toScore[:maxCrossEncoderCandidates]
			}
			if scores, rrErr := rr.Rerank(ctx, req.Query, toScore); rrErr == nil && len(scores) == len(toScore) {
				reranked = append(domain.ApplyCrossEncoderScores(toScore, scores), tail...)
				resp.Stats.ActiveChannels = append(resp.Stats.ActiveChannels, "rerank")
			} else {
				reranked = domain.HeuristicRerank(req.Query, reranked)
			}
		} else if len(reranked) > 1 {
			reranked = domain.HeuristicRerank(req.Query, reranked)
		}

		maxPerNote := 0
		if req.Limit >= 4 && (req.Scope.Mode == domain.ScopeLibrary || req.Scope.Mode == domain.ScopeWhiteboard || (req.Scope.Mode == domain.ScopeHybrid && len(req.Scope.NoteIDs) == 0)) {
			maxPerNote = 2
		}
		capped := domain.ApplyPerNoteDiversityCap(reranked, maxPerNote, req.Limit)

		// Adaptive neighbor window expansion (ordinal - 1 / ordinal + 1) on top winners.
		if resp.HasSufficientSignal && len(capped) > 0 {
			_ = s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
				expanded, expErr := expandNeighborWindowTx(ctx, tx, req, capped)
				if expErr == nil {
					capped = expanded
				}
				return nil
			})
		}

		for i := range capped {
			capped[i].EvidenceID = fmt.Sprintf("E%d", i+1)
		}
		resp.Evidence = capped
		resp.Stats.RerankMs = time.Since(rerankStart).Milliseconds()
		if len(stage1Candidates) > 1 {
			domain.EmitRetrieveProgress(ctx, domain.RetrieveProgressEvent{
				Phase:      "reranking",
				Status:     "done",
				Label:      "Selected top passages",
				Detail:     fmt.Sprintf("%d candidates â†’ %d passages", len(stage1Candidates), len(capped)),
				DurationMs: resp.Stats.RerankMs,
				Meta: map[string]any{
					"candidateCount": len(stage1Candidates),
					"selectedCount":  len(capped),
					"channels":       resp.Stats.ActiveChannels,
				},
			})
		}
	}
	resp.Stats.LatencyMs = time.Since(started).Milliseconds()
	return resp, nil
}

type scoredChunkCandidate struct {
	chunk       domain.EvidenceChunk
	rawBM25     float64
	matchedAND  bool
	matchedNEAR bool
}

func buildScopeWhereClause(scope domain.RetrievalScope) (string, []any) {
	effectiveMode := scope.Mode
	if effectiveMode == domain.ScopeHybrid {
		if len(scope.NoteIDs) > 0 {
			effectiveMode = domain.ScopeSelected
		} else if scope.WorkspaceID != "" {
			effectiveMode = domain.ScopeWhiteboard
		} else {
			effectiveMode = domain.ScopeLibrary
		}
	}

	switch effectiveMode {
	case domain.ScopeWhiteboard:
		return `(
			(c.workspace_id = ? AND c.note_id = '')
			OR (c.note_id <> '' AND c.note_id IN (
				SELECT i.note_id FROM canvas_note_instances i
				INNER JOIN canvas_notes n ON n.id = i.note_id
				WHERE i.workspace_id = ? AND n.deleted_at IS NULL
			))
			OR (c.source_kind = 'highlight' AND c.note_id IN (
				SELECT nh.highlight_note_id FROM note_highlights nh
				INNER JOIN canvas_note_instances i ON i.note_id = nh.source_note_id
				INNER JOIN canvas_notes hn ON hn.id = nh.highlight_note_id
				INNER JOIN canvas_notes sn ON sn.id = nh.source_note_id
				WHERE i.workspace_id = ? AND hn.deleted_at IS NULL AND sn.deleted_at IS NULL
			))
		)`, []any{scope.WorkspaceID, scope.WorkspaceID, scope.WorkspaceID}

	case domain.ScopeSelected:
		placeholders := strings.Repeat("?,", len(scope.NoteIDs)-1) + "?"
		args := make([]any, 0, len(scope.NoteIDs)*2)
		for _, id := range scope.NoteIDs {
			args = append(args, id)
		}
		for _, id := range scope.NoteIDs {
			args = append(args, id)
		}
		return `(
			(c.note_id IN (SELECT id FROM canvas_notes WHERE id IN (` + placeholders + `) AND deleted_at IS NULL))
			OR (c.source_kind = 'highlight' AND c.note_id IN (
				SELECT nh.highlight_note_id FROM note_highlights nh
				INNER JOIN canvas_notes hn ON hn.id = nh.highlight_note_id
				INNER JOIN canvas_notes sn ON sn.id = nh.source_note_id
				WHERE nh.source_note_id IN (` + placeholders + `) AND hn.deleted_at IS NULL AND sn.deleted_at IS NULL
			))
		)`, args

	default: // ScopeLibrary
		return `(
			(c.note_id = '' AND c.workspace_id <> '' AND c.workspace_id IN (SELECT id FROM projects))
			OR (c.note_id <> '' AND c.note_id IN (SELECT id FROM canvas_notes WHERE deleted_at IS NULL))
		)`, nil
	}
}

func hasSufficientBM25Signal(topScore, topCoverage float64, termCount int) bool {
	switch {
	case termCount <= 1:
		return topScore >= 0.15
	case termCount <= 3:
		return topCoverage >= 0.33 && topScore >= 0.22
	default:
		// Multi-term queries must match more than a single incidental word.
		return topCoverage >= 0.28 && topScore >= 0.25
	}
}

func queryKnowledgeBM25Tx(ctx context.Context, tx sqlite.DBTX, req domain.RetrieveRequest, intent domain.QueryIntent) ([]domain.EvidenceChunk, int, float64, error) {
	strictAND, relaxedOR, terms := domain.BuildRetrievalFTSQueries(req.Query)
	if relaxedOR == "" {
		return []domain.EvidenceChunk{}, 0, 0, nil
	}
	nearExpr := domain.BuildRetrievalNEARQuery(terms)

	scopeWhere, scopeArgs := buildScopeWhereClause(req.Scope)
	var scopeChunkCount int
	_ = tx.QueryRowContext(ctx, `SELECT COUNT(1) FROM knowledge_chunks c WHERE `+scopeWhere, scopeArgs...).Scan(&scopeChunkCount)
	normK := math.Log2(float64(scopeChunkCount + 2))
	if normK < 1.5 {
		normK = 1.5
	} else if normK > 5.0 {
		normK = 5.0
	}

	candidates := map[string]*scoredChunkCandidate{}

	runPass := func(matchExpr string, limit int, isAND bool, isNEAR bool) error {
		if matchExpr == "" {
			return nil
		}
		args := make([]any, 0, 1+len(scopeArgs)+1)
		args = append(args, matchExpr)
		args = append(args, scopeArgs...)
		args = append(args, limit)

		querySQL := `
			SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
				c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
				c.title, c.content, c.content_hash, c.source_revision, c.source_sha256,
				bm25(knowledge_chunks_fts, 0.0, 3.0, 2.0, 1.0) AS rank_score
			FROM knowledge_chunks_fts
			INNER JOIN knowledge_chunks c ON c.id = knowledge_chunks_fts.chunk_id
			WHERE knowledge_chunks_fts MATCH ? AND ` + scopeWhere + `
			ORDER BY rank_score ASC, c.id ASC
			LIMIT ?`

		rows, err := tx.QueryContext(ctx, querySQL, args...)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()

		for rows.Next() {
			var ev domain.EvidenceChunk
			var blockIDsJSON, headingPathJSON string
			var rankScore float64
			if err := rows.Scan(
				&ev.ChunkID, &ev.SourceKind, &ev.WorkspaceID, &ev.NoteID, &ev.ElementID,
				&blockIDsJSON, &headingPathJSON, &ev.PageNumber, &ev.StartSeconds, &ev.EndSeconds,
				&ev.Title, &ev.Content, &ev.ContentHash, &ev.SourceRevision, &ev.SourceSHA256,
				&rankScore,
			); err != nil {
				return err
			}
			_ = json.Unmarshal([]byte(blockIDsJSON), &ev.BlockIDs)
			_ = json.Unmarshal([]byte(headingPathJSON), &ev.HeadingPath)
			if ev.HeadingPath == nil {
				ev.HeadingPath = []string{}
			}
			if existing, ok := candidates[ev.ChunkID]; ok {
				if isAND {
					existing.matchedAND = true
				}
				if isNEAR {
					existing.matchedNEAR = true
				}
				if rankScore < existing.rawBM25 {
					existing.rawBM25 = rankScore
				}
			} else {
				candidates[ev.ChunkID] = &scoredChunkCandidate{
					chunk:       ev,
					rawBM25:     rankScore,
					matchedAND:  isAND,
					matchedNEAR: isNEAR,
				}
			}
		}
		return rows.Err()
	}

	andLimit := max(20, req.Limit*3)
	orLimit := max(40, req.Limit*4)

	if nearExpr != "" {
		if err := runPass(nearExpr, andLimit, false, true); err != nil {
			// NEAR syntax fallback safety: ignore malformed NEAR edge cases gracefully.
			_ = err
		}
	}
	if strictAND != "" {
		if err := runPass(strictAND, andLimit, true, false); err != nil {
			return nil, 0, 0, err
		}
	}
	if relaxedOR != strictAND {
		if err := runPass(relaxedOR, orLimit, false, false); err != nil {
			return nil, 0, 0, err
		}
	}

	if len(candidates) == 0 {
		return []domain.EvidenceChunk{}, 0, 0, nil
	}

	intentBoostNotes := loadIntentBoostNoteIDsTx(ctx, tx, intent)

	type rankedEvidence struct {
		ev       domain.EvidenceChunk
		coverage float64
	}
	ranked := make([]rankedEvidence, 0, len(candidates))
	for _, cand := range candidates {
		ev := cand.chunk
		bm25Mag := -cand.rawBM25
		if bm25Mag < 0.01 {
			bm25Mag = 0.01
		}
		bm25Norm := bm25Mag / (bm25Mag + normK)
		overallCov, headerCov := domain.ComputeTermCoverage(ev.Title, strings.Join(ev.HeadingPath, " "), ev.Content, terms)
		score := bm25Norm*0.55 + overallCov*0.35 + headerCov*0.10
		if cand.matchedAND {
			score += 0.25
		}
		if cand.matchedNEAR {
			score += 0.15
		}
		if ev.NoteID != "" && intentBoostNotes[ev.NoteID] {
			score += 0.20
		}
		// Keep structural pdf_overview TOC summaries behind exact matching PDF page chunks
		// so specific fact queries always cite the exact page number first.
		if ev.ElementID == "pdf_overview" {
			score -= 0.18
		}
		ev.Score = score
		ev.Signals = []string{"bm25"}
		ranked = append(ranked, rankedEvidence{ev: ev, coverage: overallCov})
	}

	sort.Slice(ranked, func(i, j int) bool {
		if ranked[i].ev.Score != ranked[j].ev.Score {
			return ranked[i].ev.Score > ranked[j].ev.Score
		}
		return ranked[i].ev.ChunkID < ranked[j].ev.ChunkID
	})

	candCount := len(ranked)
	topCoverage := ranked[0].coverage
	if len(ranked) > req.Limit {
		ranked = ranked[:req.Limit]
	}
	scored := make([]domain.EvidenceChunk, len(ranked))
	for i := range ranked {
		ranked[i].ev.EvidenceID = fmt.Sprintf("E%d", i+1)
		scored[i] = ranked[i].ev
	}
	return scored, candCount, topCoverage, nil
}

func loadIntentBoostNoteIDsTx(ctx context.Context, tx sqlite.DBTX, intent domain.QueryIntent) map[string]bool {
	out := map[string]bool{}
	if len(intent.Tags) == 0 && intent.DateFrom == "" {
		return out
	}
	if len(intent.Tags) > 0 {
		placeholders := strings.Repeat("?,", len(intent.Tags)-1) + "?"
		args := make([]any, len(intent.Tags))
		for i, tag := range intent.Tags {
			args[i] = tag
		}
		rows, err := tx.QueryContext(ctx, `
			SELECT DISTINCT nt.note_id
			FROM note_tags nt
			INNER JOIN tags t ON t.id = nt.tag_id
			WHERE LOWER(t.name) IN (`+placeholders+`)`, args...)
		if err == nil {
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var nid string
				if rows.Scan(&nid) == nil && nid != "" {
					out[nid] = true
				}
			}
		}
	}
	if intent.DateFrom != "" && intent.DateTo != "" {
		rows, err := tx.QueryContext(ctx, `
			SELECT DISTINCT n.id
			FROM canvas_notes n
			LEFT JOIN journal_entries je ON je.note_id = n.id
			WHERE n.deleted_at IS NULL AND (
				(je.journal_date >= ? AND je.journal_date <= ?)
				OR (substr(n.updated_at, 1, 10) >= ? AND substr(n.updated_at, 1, 10) <= ?)
			)`, intent.DateFrom, intent.DateTo, intent.DateFrom, intent.DateTo)
		if err == nil {
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var nid string
				if rows.Scan(&nid) == nil && nid != "" {
					out[nid] = true
				}
			}
		}
	}
	return out
}
