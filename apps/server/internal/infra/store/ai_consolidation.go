package store

import (
	"context"
	"database/sql"
	"math"
	"strings"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

// RunMemoryConsolidation executes sleep-time / on-demand consolidation:
//   - Archives stale, low-access, unpinned episodic memories (status='retracted', valid_to=now, FTS cleanup)
//   - Compresses groups of >=3 archived episodic entries per scope into compact digest entries
//   - Returns human-in-the-loop procedural skill promotion proposals without auto-applying them.
func (s *Store) RunMemoryConsolidation(ctx context.Context, now time.Time) (domain.ConsolidationReport, error) {
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}
	nowStr := now.Format(time.RFC3339Nano)

	activeMemories, err := s.ListAIMemories(ctx, domain.ListAIMemoriesFilter{
		Status: domain.AIMemoryStatusActive,
		Limit:  200,
	})
	if err != nil {
		return domain.ConsolidationReport{}, err
	}

	plan := domain.EvaluateMemoryDecayAndArchive(activeMemories, now, domain.DefaultConsolidationOptions())

	archivedCount := 0
	if len(plan.ArchiveIDs) > 0 {
		err = s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
			for _, id := range plan.ArchiveIDs {
				res, execErr := tx.ExecContext(ctx, `
					UPDATE ai_memories
					SET status='retracted', valid_to=?, updated_at=?
					WHERE id=? AND status='active' AND pinned=0`,
					nowStr, nowStr, id,
				)
				if execErr != nil {
					return execErr
				}
				if n, _ := res.RowsAffected(); n > 0 {
					archivedCount += int(n)
				}
				if _, ftsErr := tx.ExecContext(ctx, `DELETE FROM ai_memories_fts WHERE memory_id=?`, id); ftsErr != nil {
					return ftsErr
				}
			}
			return nil
		})
		if err != nil {
			return domain.ConsolidationReport{}, err
		}
	}

	digestsCreated := 0
	for _, digestReq := range plan.Digests {
		if _, upErr := s.UpsertAIMemory(ctx, digestReq); upErr == nil {
			digestsCreated++
		}
	}

	// Recompute proposals over remaining active memories.
	remainingActive, err := s.ListAIMemories(ctx, domain.ListAIMemoriesFilter{
		Status: domain.AIMemoryStatusActive,
		Limit:  200,
	})
	if err != nil {
		return domain.ConsolidationReport{}, err
	}
	proposals := domain.DetectProceduralSkillProposals(remainingActive)
	if proposals == nil {
		proposals = []domain.ProceduralSkillProposal{}
	}

	return domain.ConsolidationReport{
		ArchivedCount:  archivedCount,
		DigestsCreated: digestsCreated,
		Proposals:      proposals,
		RanAt:          nowStr,
	}, nil
}

// ApproveProceduralProposal promotes a user-approved procedural skill proposal into
// an active procedural memory (human-in-the-loop skill evolution).
func (s *Store) ApproveProceduralProposal(ctx context.Context, req domain.ApproveProceduralProposalRequest) (domain.AIMemory, error) {
	scopeKind := strings.ToLower(strings.TrimSpace(req.ScopeKind))
	if scopeKind == "" {
		scopeKind = domain.AIMemoryScopeGlobal
	}
	return s.UpsertAIMemory(ctx, domain.CreateAIMemoryRequest{
		Tier:       domain.AIMemoryTierProcedural,
		ScopeKind:  scopeKind,
		ScopeID:    strings.TrimSpace(req.ScopeID),
		SubjectKey: strings.TrimSpace(req.SubjectKey),
		Content:    strings.TrimSpace(req.SuggestedRule),
		Confidence: 0.95,
		Importance: 0.88,
		Pinned:     req.Pinned,
	})
}

// GetAIDiagnostics returns a lightweight local-only observability snapshot covering RAG
// indexing coverage, multi-tier memory counts, FSRS mastery, and pending procedural proposals.
func (s *Store) GetAIDiagnostics(ctx context.Context) (domain.AIDiagnosticsSnapshot, error) {
	snap := domain.AIDiagnosticsSnapshot{
		MemoriesByTier: map[string]int{
			domain.AIMemoryTierEpisodic:   0,
			domain.AIMemoryTierSemantic:   0,
			domain.AIMemoryTierProcedural: 0,
		},
		PendingProposals: []domain.ProceduralSkillProposal{},
	}

	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		_ = tx.QueryRowContext(ctx, `SELECT COUNT(1) FROM knowledge_chunks`).Scan(&snap.TotalChunks)
		_ = tx.QueryRowContext(ctx, `SELECT COUNT(DISTINCT chunk_id) FROM chunk_embeddings`).Scan(&snap.EmbeddedChunks)
		_ = tx.QueryRowContext(ctx, `SELECT COUNT(1) FROM knowledge_note_sync_meta`).Scan(&snap.SyncedNotes)
		_ = tx.QueryRowContext(ctx, `SELECT COUNT(1) FROM knowledge_workspace_sync_meta`).Scan(&snap.SyncedWorkspaces)
		_ = tx.QueryRowContext(ctx, `SELECT COUNT(1) FROM ai_conversation_summaries`).Scan(&snap.CompactedConversations)
		_ = tx.QueryRowContext(ctx, `SELECT COUNT(1) FROM learning_review_logs`).Scan(&snap.TotalReviews)

		if snap.TotalChunks > 0 {
			pct := (float64(snap.EmbeddedChunks) * 100.0) / float64(snap.TotalChunks)
			snap.EmbeddedPercent = math.Round(pct*10) / 10
		}

		mRows, mErr := tx.QueryContext(ctx, `SELECT status, tier, pinned, COUNT(1) FROM ai_memories GROUP BY status, tier, pinned`)
		if mErr != nil {
			return mErr
		}
		for mRows.Next() {
			var status, tier string
			var pinned, count int
			if mRows.Scan(&status, &tier, &pinned, &count) == nil {
				switch status {
				case domain.AIMemoryStatusActive:
					snap.ActiveMemories += count
					snap.MemoriesByTier[tier] += count
					if pinned != 0 {
						snap.PinnedMemories += count
					}
				case domain.AIMemoryStatusSuperseded:
					snap.SupersededMemories += count
				case domain.AIMemoryStatusRetracted:
					snap.RetractedMemories += count
				}
			}
		}
		_ = mRows.Close()
		return nil
	})
	if err != nil {
		return domain.AIDiagnosticsSnapshot{}, err
	}

	_, learningStats, err := s.ListLearningItems(ctx, domain.ListLearningItemsFilter{Limit: 1})
	if err == nil {
		snap.LearningStats = learningStats
	}

	activeMems, err := s.ListAIMemories(ctx, domain.ListAIMemoriesFilter{
		Status: domain.AIMemoryStatusActive,
		Limit:  200,
	})
	if err == nil {
		if props := domain.DetectProceduralSkillProposals(activeMems); len(props) > 0 {
			snap.PendingProposals = props
		}
	}

	return snap, nil
}

// StartConsolidationWorker runs a gentle periodic idle consolidation loop (default every 6h)
// without contending with interactive SQLite writes.
func (s *Store) StartConsolidationWorker(ctx context.Context, interval time.Duration) <-chan struct{} {
	done := make(chan struct{})
	if interval <= 0 {
		interval = 6 * time.Hour
	}
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
				_, _ = s.RunMemoryConsolidation(runCtx, time.Now().UTC())
				cancel()
			}
		}
	}()
	return done
}

// Ensure sqlite import is used consistently if extended; helper timestamp check.
var _ = sqlite.NowUTC
