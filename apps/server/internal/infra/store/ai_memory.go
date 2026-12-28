package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

type memoryJobKind int

const (
	memoryJobUpsert memoryJobKind = iota + 1
	memoryJobSaveSummary
	memoryJobTouchAccess
	memoryJobFlush
)

type memoryJob struct {
	kind       memoryJobKind
	candidates []domain.CreateAIMemoryRequest
	summary    *domain.AIConversationSummary
	touchIDs   []string
	flushCh    chan struct{}
}

func (s *Store) startMemoryWorker() {
	go func() {
		defer close(s.memDone)
		for job := range s.memQueue {
			s.runMemoryJob(job)
		}
	}()
}

func (s *Store) stopMemoryWorker() {
	s.memQueueMu.Lock()
	if s.memClosed {
		s.memQueueMu.Unlock()
		return
	}
	s.memClosed = true
	close(s.memQueue)
	s.memQueueMu.Unlock()
	<-s.memDone
}

func (s *Store) enqueueMemoryJob(job memoryJob) bool {
	s.memQueueMu.Lock()
	defer s.memQueueMu.Unlock()
	if s.memClosed {
		return false
	}
	select {
	case s.memQueue <- job:
		return true
	default:
		// Bounded queue drops non-critical background jobs rather than blocking user turns.
		return false
	}
}

// EnqueueAIMemoryExtraction schedules background memory candidate upserts so user-facing
// AI responses never block on memory extraction or SQLite writer contention.
func (s *Store) EnqueueAIMemoryExtraction(candidates []domain.CreateAIMemoryRequest) {
	if len(candidates) == 0 {
		return
	}
	cp := append([]domain.CreateAIMemoryRequest(nil), candidates...)
	s.enqueueMemoryJob(memoryJob{
		kind:       memoryJobUpsert,
		candidates: cp,
	})
}

// EnqueueAIConversationSummary schedules asynchronous persistence of a compacted conversation summary.
func (s *Store) EnqueueAIConversationSummary(summary domain.AIConversationSummary) {
	if strings.TrimSpace(summary.ConversationID) == "" || strings.TrimSpace(summary.CoveredUpToMessageID) == "" {
		return
	}
	cp := summary
	s.enqueueMemoryJob(memoryJob{
		kind:    memoryJobSaveSummary,
		summary: &cp,
	})
}

// FlushMemoryWorker waits until all previously enqueued background memory jobs have completed.
func (s *Store) FlushMemoryWorker(ctx context.Context) error {
	ch := make(chan struct{})
	s.memQueueMu.Lock()
	if s.memClosed {
		s.memQueueMu.Unlock()
		return nil
	}
	select {
	case s.memQueue <- memoryJob{kind: memoryJobFlush, flushCh: ch}:
	case <-ctx.Done():
		s.memQueueMu.Unlock()
		return ctx.Err()
	}
	s.memQueueMu.Unlock()

	select {
	case <-ch:
		return nil
	case <-s.memDone:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Store) runMemoryJob(job memoryJob) {
	bgCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	switch job.kind {
	case memoryJobUpsert:
		for _, cand := range job.candidates {
			_, _ = s.UpsertAIMemory(bgCtx, cand)
		}
	case memoryJobSaveSummary:
		if job.summary != nil {
			_ = s.UpsertAIConversationSummary(bgCtx, *job.summary)
		}
	case memoryJobTouchAccess:
		if len(job.touchIDs) > 0 {
			_ = s.touchAIMemoriesAccess(bgCtx, job.touchIDs)
		}
	case memoryJobFlush:
		if job.flushCh != nil {
			close(job.flushCh)
		}
	}
}

func (s *Store) GetAIConversationSummary(ctx context.Context, conversationID string) (*domain.AIConversationSummary, error) {
	conversationID = strings.TrimSpace(conversationID)
	if !domain.ValidID(conversationID, domain.MaxIDLength) {
		return nil, domain.ErrAIInvalid
	}
	var out *domain.AIConversationSummary
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		var rawJSON, coveredID, updatedAt string
		var tokenEst int
		err := tx.QueryRowContext(ctx, `
			SELECT summary_json, covered_up_to_message_id, token_estimate, updated_at
			FROM ai_conversation_summaries
			WHERE conversation_id = ?`, conversationID,
		).Scan(&rawJSON, &coveredID, &tokenEst, &updatedAt)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		var payload domain.AIConversationSummaryPayload
		_ = json.Unmarshal([]byte(rawJSON), &payload)
		out = &domain.AIConversationSummary{
			ConversationID:       conversationID,
			Payload:              payload,
			CoveredUpToMessageID: coveredID,
			TokenEstimate:        tokenEst,
			UpdatedAt:            updatedAt,
		}
		return nil
	})
	return out, err
}

func (s *Store) UpsertAIConversationSummary(ctx context.Context, summary domain.AIConversationSummary) error {
	if !domain.ValidID(strings.TrimSpace(summary.ConversationID), domain.MaxIDLength) {
		return domain.ErrAIInvalid
	}
	rawJSON, err := json.Marshal(summary.Payload)
	if err != nil {
		return err
	}
	now := sqlite.NowUTC()
	return s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		var exists int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(1) FROM ai_conversations WHERE id=?`, summary.ConversationID).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			return nil
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO ai_conversation_summaries(conversation_id, summary_json, covered_up_to_message_id, token_estimate, updated_at)
			VALUES (?,?,?,?,?)
			ON CONFLICT(conversation_id) DO UPDATE SET
				summary_json = excluded.summary_json,
				covered_up_to_message_id = excluded.covered_up_to_message_id,
				token_estimate = excluded.token_estimate,
				updated_at = excluded.updated_at`,
			summary.ConversationID, string(rawJSON), summary.CoveredUpToMessageID, summary.TokenEstimate, now,
		)
		return err
	})
}

// UpsertAIMemory persists a memory entry with deterministic bi-temporal contradiction handling:
//   - Matching active (scope_kind, scope_id, tier, subject_key) with identical content reinforces stability & access count.
//   - Matching active (scope_kind, scope_id, tier, subject_key) with new content invalidates the prior row
//     (status='superseded', valid_to=now, superseded_by=newID) instead of silently overwriting or stacking conflicts.
func (s *Store) UpsertAIMemory(ctx context.Context, rawReq domain.CreateAIMemoryRequest) (domain.AIMemory, error) {
	req, err := domain.ValidateCreateAIMemoryRequest(rawReq)
	if err != nil {
		return domain.AIMemory{}, err
	}
	now := sqlite.NowUTC()
	var result domain.AIMemory
	var insertedNew bool

	err = s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		// Look up active memories sharing the exact same scope, tier, and normalized subject_key.
		rows, err := tx.QueryContext(ctx, `
			SELECT id, content, confidence, importance, stability, pinned, valid_from,
				source_conversation_id, source_message_id, source_note_id, access_count, last_accessed_at, created_at
			FROM ai_memories
			WHERE scope_kind=? AND scope_id=? AND tier=? AND subject_key=? AND status='active'
			ORDER BY updated_at DESC, id ASC`,
			req.ScopeKind, req.ScopeID, req.Tier, req.SubjectKey,
		)
		if err != nil {
			return err
		}
		type activeRow struct {
			id, content, validFrom, srcConv, srcMsg, srcNote, lastAcc, createdAt string
			confidence, importance, stability                                    float64
			pinned, accessCount                                                  int
		}
		var existing []activeRow
		for rows.Next() {
			var r activeRow
			if err := rows.Scan(
				&r.id, &r.content, &r.confidence, &r.importance, &r.stability, &r.pinned, &r.validFrom,
				&r.srcConv, &r.srcMsg, &r.srcNote, &r.accessCount, &r.lastAcc, &r.createdAt,
			); err != nil {
				_ = rows.Close()
				return err
			}
			existing = append(existing, r)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		_ = rows.Close()

		normNew := strings.ToLower(strings.TrimSpace(req.Content))
		for _, r := range existing {
			if strings.ToLower(strings.TrimSpace(r.content)) == normNew {
				nextStability := min(10.0, r.stability+0.25)
				nextImportance := max(r.importance, req.Importance)
				nextConfidence := max(r.confidence, req.Confidence)
				nextPinned := r.pinned == 1 || req.Pinned
				nextAccess := r.accessCount + 1
				if _, err := tx.ExecContext(ctx, `
					UPDATE ai_memories
					SET confidence=?, importance=?, stability=?, pinned=?, access_count=?, last_accessed_at=?, updated_at=?
					WHERE id=?`,
					nextConfidence, nextImportance, nextStability, sqlite.BoolInt(nextPinned), nextAccess, now, now, r.id,
				); err != nil {
					return err
				}
				result = domain.AIMemory{
					ID:                   r.id,
					Tier:                 req.Tier,
					ScopeKind:            req.ScopeKind,
					ScopeID:              req.ScopeID,
					SubjectKey:           req.SubjectKey,
					Content:              r.content,
					Confidence:           nextConfidence,
					Importance:           nextImportance,
					Stability:            nextStability,
					Pinned:               nextPinned,
					Status:               domain.AIMemoryStatusActive,
					ValidFrom:            r.validFrom,
					SourceConversationID: r.srcConv,
					SourceMessageID:      r.srcMsg,
					SourceNoteID:         r.srcNote,
					AccessCount:          nextAccess,
					LastAccessedAt:       now,
					CreatedAt:            r.createdAt,
					UpdatedAt:            now,
				}
				return nil
			}
		}

		newID := newAIID("mem_")
		// Bi-temporal invalidation of superseded active memories on the same subject_key.
		for _, r := range existing {
			if _, err := tx.ExecContext(ctx, `
				UPDATE ai_memories
				SET status='superseded', valid_to=?, superseded_by=?, updated_at=?
				WHERE id=?`,
				now, newID, now, r.id,
			); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM ai_memories_fts WHERE memory_id=?`, r.id); err != nil {
				return err
			}
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ai_memories(
				id, tier, scope_kind, scope_id, subject_key, content,
				confidence, importance, stability, pinned, status, superseded_by,
				valid_from, valid_to, source_conversation_id, source_message_id, source_note_id,
				access_count, last_accessed_at, created_at, updated_at
			) VALUES (?,?,?,?,?,?,?,?,?,?,'active','',?,'',?,?,?,0,'',?,?)`,
			newID, req.Tier, req.ScopeKind, req.ScopeID, req.SubjectKey, req.Content,
			req.Confidence, req.Importance, 1.0, sqlite.BoolInt(req.Pinned),
			now, req.SourceConversationID, req.SourceMessageID, req.SourceNoteID,
			now, now,
		); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ai_memories_fts(memory_id, subject_key, content) VALUES (?,?,?)`,
			newID, req.SubjectKey, req.Content,
		); err != nil {
			return err
		}

		result = domain.AIMemory{
			ID:                   newID,
			Tier:                 req.Tier,
			ScopeKind:            req.ScopeKind,
			ScopeID:              req.ScopeID,
			SubjectKey:           req.SubjectKey,
			Content:              req.Content,
			Confidence:           req.Confidence,
			Importance:           req.Importance,
			Stability:            1.0,
			Pinned:               req.Pinned,
			Status:               domain.AIMemoryStatusActive,
			ValidFrom:            now,
			SourceConversationID: req.SourceConversationID,
			SourceMessageID:      req.SourceMessageID,
			SourceNoteID:         req.SourceNoteID,
			AccessCount:          0,
			CreatedAt:            now,
			UpdatedAt:            now,
		}
		insertedNew = true
		return nil
	})
	if err != nil {
		return domain.AIMemory{}, err
	}

	// Best-effort embedding strictly outside the write tx when local embedder is ready.
	if insertedNew {
		s.tryEmbedAIMemory(ctx, result)
	}
	return result, nil
}

func (s *Store) tryEmbedAIMemory(ctx context.Context, mem domain.AIMemory) {
	emb := s.currentEmbedder()
	if emb == nil || !emb.Available(ctx) {
		return
	}
	embedCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	modelID := emb.ModelID()
	profile := domain.EmbeddingProfileForModel(modelID)
	text := profile.DocumentPrefix + strings.TrimSpace(mem.SubjectKey+" "+mem.Content)
	vecs, err := emb.EmbedBatch(embedCtx, []string{text})
	if err != nil || len(vecs) != 1 || len(vecs[0]) == 0 {
		return
	}
	norm := domain.NormalizeL2(vecs[0])
	now := sqlite.NowUTC()
	_ = s.db.WithTxQuiet(embedCtx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(embedCtx, `
			INSERT INTO ai_memory_embeddings(memory_id, model, dimensions, vector, created_at)
			VALUES (?,?,?,?,?)
			ON CONFLICT(memory_id, model) DO UPDATE SET
				dimensions=excluded.dimensions,
				vector=excluded.vector,
				created_at=excluded.created_at`,
			mem.ID, modelID, len(norm), domain.EncodeVectorLE(norm), now,
		)
		return err
	})
}

func (s *Store) ListAIMemories(ctx context.Context, filter domain.ListAIMemoriesFilter) ([]domain.AIMemory, error) {
	status := strings.ToLower(strings.TrimSpace(filter.Status))
	if status == "" {
		status = domain.AIMemoryStatusActive
	}
	if status != "all" && !domain.ValidAIMemoryStatus(status) {
		return nil, domain.ErrAIInvalid
	}
	tier := strings.ToLower(strings.TrimSpace(filter.Tier))
	if tier != "" && !domain.ValidAIMemoryTier(tier) {
		return nil, domain.ErrAIInvalid
	}
	scopeKind := strings.ToLower(strings.TrimSpace(filter.ScopeKind))
	if scopeKind != "" && !domain.ValidAIMemoryScopeKind(scopeKind) {
		return nil, domain.ErrAIInvalid
	}
	limit := filter.Limit
	if limit <= 0 || limit > 200 {
		limit = 100
	}

	clauses := []string{"1=1"}
	args := []any{}
	if status != "all" {
		clauses = append(clauses, "m.status = ?")
		args = append(args, status)
	}
	if tier != "" {
		clauses = append(clauses, "m.tier = ?")
		args = append(args, tier)
	}
	if scopeKind != "" {
		clauses = append(clauses, "m.scope_kind = ?")
		args = append(args, scopeKind)
	}
	if sid := strings.TrimSpace(filter.ScopeID); sid != "" {
		if scopeKind == "" {
			// Include global + matching workspace/note scope when caller asks for a workspace view.
			clauses = append(clauses, "(m.scope_kind = 'global' OR m.scope_id = ?)")
			args = append(args, sid)
		} else {
			clauses = append(clauses, "m.scope_id = ?")
			args = append(args, sid)
		}
	}
	if q := strings.TrimSpace(filter.Query); q != "" {
		like := "%" + strings.ToLower(q) + "%"
		clauses = append(clauses, "(lower(m.content) LIKE ? OR lower(m.subject_key) LIKE ?)")
		args = append(args, like, like)
	}
	args = append(args, limit)

	items := []domain.AIMemory{}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT m.id, m.tier, m.scope_kind, m.scope_id, m.subject_key, m.content,
				m.confidence, m.importance, m.stability, m.pinned, m.status, m.superseded_by,
				m.valid_from, m.valid_to, m.source_conversation_id, m.source_message_id, m.source_note_id,
				m.access_count, m.last_accessed_at, m.created_at, m.updated_at
			FROM ai_memories m
			WHERE `+strings.Join(clauses, " AND ")+`
			ORDER BY m.pinned DESC, m.updated_at DESC, m.id ASC
			LIMIT ?`, args...)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			mem, err := scanAIMemoryRow(rows)
			if err != nil {
				return err
			}
			items = append(items, mem)
		}
		return rows.Err()
	})
	return items, err
}

func (s *Store) UpdateAIMemory(ctx context.Context, id string, rawReq domain.UpdateAIMemoryRequest) (domain.AIMemory, error) {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxIDLength) {
		return domain.AIMemory{}, domain.ErrAIInvalid
	}
	req, err := domain.ValidateUpdateAIMemoryRequest(rawReq)
	if err != nil {
		return domain.AIMemory{}, err
	}
	now := sqlite.NowUTC()
	var updated domain.AIMemory
	var contentChanged bool

	err = s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		row := tx.QueryRowContext(ctx, `
			SELECT id, tier, scope_kind, scope_id, subject_key, content,
				confidence, importance, stability, pinned, status, superseded_by,
				valid_from, valid_to, source_conversation_id, source_message_id, source_note_id,
				access_count, last_accessed_at, created_at, updated_at
			FROM ai_memories WHERE id=?`, id)
		cur, err := scanAIMemoryRow(row)
		if errors.Is(err, sql.ErrNoRows) {
			return domain.ErrAINotFound
		}
		if err != nil {
			return err
		}

		if req.Content != nil && *req.Content != cur.Content {
			cur.Content = *req.Content
			contentChanged = true
		}
		if req.SubjectKey != nil {
			cur.SubjectKey = *req.SubjectKey
		}
		if req.Tier != nil {
			cur.Tier = *req.Tier
		}
		if req.Pinned != nil {
			cur.Pinned = *req.Pinned
		}
		if req.Importance != nil {
			cur.Importance = *req.Importance
		}
		cur.UpdatedAt = now

		if _, err := tx.ExecContext(ctx, `
			UPDATE ai_memories
			SET tier=?, subject_key=?, content=?, importance=?, pinned=?, updated_at=?
			WHERE id=?`,
			cur.Tier, cur.SubjectKey, cur.Content, cur.Importance, sqlite.BoolInt(cur.Pinned), cur.UpdatedAt, cur.ID,
		); err != nil {
			return err
		}

		if cur.Status == domain.AIMemoryStatusActive {
			if _, err := tx.ExecContext(ctx, `DELETE FROM ai_memories_fts WHERE memory_id=?`, cur.ID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO ai_memories_fts(memory_id, subject_key, content) VALUES (?,?,?)`,
				cur.ID, cur.SubjectKey, cur.Content,
			); err != nil {
				return err
			}
		}
		if contentChanged {
			if _, err := tx.ExecContext(ctx, `DELETE FROM ai_memory_embeddings WHERE memory_id=?`, cur.ID); err != nil {
				return err
			}
		}
		updated = cur
		return nil
	})
	if err != nil {
		return domain.AIMemory{}, err
	}
	if contentChanged && updated.Status == domain.AIMemoryStatusActive {
		s.tryEmbedAIMemory(ctx, updated)
	}
	return updated, nil
}

func (s *Store) DeleteAIMemory(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxIDLength) {
		return domain.ErrAIInvalid
	}
	return s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM ai_memories_fts WHERE memory_id=?`, id); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `DELETE FROM ai_memories WHERE id=?`, id)
		if err != nil {
			return err
		}
		affected, _ := res.RowsAffected()
		if affected == 0 {
			return domain.ErrAINotFound
		}
		return nil
	})
}

// RetrieveRelevantMemories returns strictly scope-isolated active memories split into:
//   - pinned: stable core/procedural preferences (KV-cache friendly prefix)
//   - dynamic: top query-relevant memories scored with hybrid BM25 + optional vector + decay + importance.
func (s *Store) RetrieveRelevantMemories(
	ctx context.Context,
	scope domain.RetrievalScope,
	query string,
	maxDynamic int,
) (pinned []domain.AIMemory, dynamic []domain.AIMemory, err error) {
	if maxDynamic <= 0 {
		maxDynamic = 5
	}

	// Optional query vector strictly outside SQLite tx (reusing the 256-entry query embedding LRU).
	var queryVec []float32
	var embedModelID string
	if emb := s.currentEmbedder(); emb != nil && emb.Available(ctx) && strings.TrimSpace(query) != "" {
		embedModelID = emb.ModelID()
		profile := domain.EmbeddingProfileForModel(embedModelID)
		queryVec, _ = s.resolveQueryEmbedding(ctx, emb, profile, query)
	}

	scopeWhere, scopeArgs := buildMemoryScopeWhereClause(scope)
	var allActive []domain.AIMemory
	ftsScoreByID := map[string]float64{}
	vecScoreByID := map[string]float64{}

	err = s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT m.id, m.tier, m.scope_kind, m.scope_id, m.subject_key, m.content,
				m.confidence, m.importance, m.stability, m.pinned, m.status, m.superseded_by,
				m.valid_from, m.valid_to, m.source_conversation_id, m.source_message_id, m.source_note_id,
				m.access_count, m.last_accessed_at, m.created_at, m.updated_at
			FROM ai_memories m
			WHERE m.status = 'active' AND `+scopeWhere+`
			ORDER BY m.pinned DESC, m.importance DESC, m.updated_at DESC
			LIMIT 200`, scopeArgs...)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			mem, scanErr := scanAIMemoryRow(rows)
			if scanErr != nil {
				return scanErr
			}
			allActive = append(allActive, mem)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		if len(allActive) == 0 {
			return nil
		}

		// Lexical FTS5 matching for active memories in scope.
		_, relaxedOR, _ := domain.BuildRetrievalFTSQueries(query)
		if relaxedOR != "" {
			ftsArgs := make([]any, 0, 1+len(scopeArgs))
			ftsArgs = append(ftsArgs, relaxedOR)
			ftsArgs = append(ftsArgs, scopeArgs...)
			fRows, fErr := tx.QueryContext(ctx, `
				SELECT f.memory_id, bm25(ai_memories_fts) AS rank
				FROM ai_memories_fts f
				INNER JOIN ai_memories m ON m.id = f.memory_id
				WHERE ai_memories_fts MATCH ? AND m.status = 'active' AND `+scopeWhere+`
				ORDER BY rank ASC
				LIMIT 30`, ftsArgs...)
			if fErr == nil {
				rankIdx := 0
				for fRows.Next() {
					var mid string
					var bm float64
					if fRows.Scan(&mid, &bm) == nil {
						rankIdx++
						ftsScoreByID[mid] = 1.0 / (1.0 + 0.15*float64(rankIdx-1))
					}
				}
				_ = fRows.Close()
			}
		}

		// Optional semantic vector scoring for active memories in scope.
		if len(queryVec) > 0 && embedModelID != "" {
			vArgs := make([]any, 0, 2+len(scopeArgs))
			vArgs = append(vArgs, embedModelID, len(queryVec))
			vArgs = append(vArgs, scopeArgs...)
			vRows, vErr := tx.QueryContext(ctx, `
				SELECT e.memory_id, e.vector
				FROM ai_memory_embeddings e
				INNER JOIN ai_memories m ON m.id = e.memory_id
				WHERE e.model = ? AND e.dimensions = ? AND m.status = 'active' AND `+scopeWhere, vArgs...)
			if vErr == nil {
				for vRows.Next() {
					var mid string
					var raw []byte
					if vRows.Scan(&mid, &raw) == nil {
						if v := domain.DecodeVectorLE(raw); len(v) == len(queryVec) {
							if sim := domain.DotProduct(queryVec, v); sim >= 0.30 {
								vecScoreByID[mid] = sim
							}
						}
					}
				}
				_ = vRows.Close()
			}
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}

	now := time.Now().UTC()
	terms, _ := domain.RetrievalQueryTerms(query)
	type scoredMem struct {
		mem   domain.AIMemory
		score float64
	}
	var candidates []scoredMem

	for _, mem := range allActive {
		if mem.Pinned {
			if len(pinned) < 6 {
				pinned = append(pinned, mem)
			}
			continue
		}
		lexRel := ftsScoreByID[mem.ID]
		if len(terms) > 0 {
			cov, _ := domain.ComputeTermCoverage(mem.SubjectKey, "", mem.Content, terms)
			if cov > lexRel {
				lexRel = cov
			}
		}
		vecRel := vecScoreByID[mem.ID]
		rel := max(lexRel, vecRel)
		// Always consider high-importance procedural preferences lightly; otherwise require lexical/semantic signal.
		if rel < 0.20 && !(mem.Tier == domain.AIMemoryTierProcedural && mem.Importance >= 0.75) {
			continue
		}
		candidates = append(candidates, scoredMem{
			mem:   mem,
			score: domain.ScoreAIMemory(rel, mem, now),
		})
	}

	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].score != candidates[j].score {
			return candidates[i].score > candidates[j].score
		}
		return candidates[i].mem.UpdatedAt > candidates[j].mem.UpdatedAt
	})

	if len(candidates) > maxDynamic {
		candidates = candidates[:maxDynamic]
	}
	dynamic = make([]domain.AIMemory, len(candidates))
	touchIDs := make([]string, 0, len(candidates)+len(pinned))
	for _, p := range pinned {
		touchIDs = append(touchIDs, p.ID)
	}
	for i, c := range candidates {
		dynamic[i] = c.mem
		touchIDs = append(touchIDs, c.mem.ID)
	}
	if len(touchIDs) > 0 {
		s.enqueueMemoryJob(memoryJob{
			kind:     memoryJobTouchAccess,
			touchIDs: touchIDs,
		})
	}

	return pinned, dynamic, nil
}

func (s *Store) touchAIMemoriesAccess(ctx context.Context, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	now := sqlite.NowUTC()
	return s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		for _, id := range ids {
			if _, err := tx.ExecContext(ctx, `
				UPDATE ai_memories
				SET access_count = access_count + 1,
					stability = MIN(10.0, stability + 0.05),
					last_accessed_at = ?
				WHERE id = ? AND status = 'active'`,
				now, id,
			); err != nil {
				return err
			}
		}
		return nil
	})
}

func buildMemoryScopeWhereClause(scope domain.RetrievalScope) (string, []any) {
	parts := []string{"m.scope_kind = 'global'"}
	args := []any{}
	if wsID := strings.TrimSpace(scope.WorkspaceID); wsID != "" {
		parts = append(parts, "(m.scope_kind = 'workspace' AND m.scope_id = ?)")
		args = append(args, wsID)
	}
	if len(scope.NoteIDs) > 0 {
		placeholders := strings.Repeat("?,", len(scope.NoteIDs)-1) + "?"
		parts = append(parts, "(m.scope_kind = 'note' AND m.scope_id IN ("+placeholders+"))")
		for _, id := range scope.NoteIDs {
			args = append(args, id)
		}
	}
	return "(" + strings.Join(parts, " OR ") + ")", args
}

type memoryScanner interface {
	Scan(dest ...any) error
}

func scanAIMemoryRow(row memoryScanner) (domain.AIMemory, error) {
	var m domain.AIMemory
	var pinnedInt int
	if err := row.Scan(
		&m.ID, &m.Tier, &m.ScopeKind, &m.ScopeID, &m.SubjectKey, &m.Content,
		&m.Confidence, &m.Importance, &m.Stability, &pinnedInt, &m.Status, &m.SupersededBy,
		&m.ValidFrom, &m.ValidTo, &m.SourceConversationID, &m.SourceMessageID, &m.SourceNoteID,
		&m.AccessCount, &m.LastAccessedAt, &m.CreatedAt, &m.UpdatedAt,
	); err != nil {
		return domain.AIMemory{}, err
	}
	m.Pinned = pinnedInt != 0
	return m, nil
}
