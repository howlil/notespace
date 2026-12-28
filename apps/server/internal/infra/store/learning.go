package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

func (s *Store) CreateLearningItem(ctx context.Context, rawReq domain.CreateLearningItemRequest) (domain.LearningItem, error) {
	req, err := domain.ValidateCreateLearningItemRequest(rawReq)
	if err != nil {
		return domain.LearningItem{}, err
	}
	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	id := newAIID("lrn_")
	keyPointsJSON, err := json.Marshal(nonNilStrings(req.ExpectedKeyPoints))
	if err != nil {
		return domain.LearningItem{}, err
	}

	var created domain.LearningItem
	err = s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		var docState string
		var deletedAt sql.NullString
		err := tx.QueryRowContext(ctx, `SELECT document_state, deleted_at FROM canvas_notes WHERE id=?`, req.NoteID).Scan(&docState, &deletedAt)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && deletedAt.Valid && deletedAt.String != "") {
			return domain.ErrNoteNotFound
		}
		if err != nil {
			return err
		}
		noteTitle := strings.TrimSpace(domain.SummarizeDocument(json.RawMessage(docState)).Label)

		wsID := req.WorkspaceID
		if wsID == "" {
			_ = tx.QueryRowContext(ctx, `SELECT workspace_id FROM canvas_note_instances WHERE note_id=? ORDER BY updated_at DESC LIMIT 1`, req.NoteID).Scan(&wsID)
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO learning_items(
				id, workspace_id, note_id, block_id, highlight_id,
				concept_title, prompt_text, expected_key_points_json, item_kind,
				state, stability, difficulty, elapsed_days, scheduled_days, reps, lapses,
				due_at, last_review_at, deadline_at, suspended, created_at, updated_at
			) VALUES (?,?,?,?,?,?,?,?,?,'new',0,5.0,0,0,0,0,?,'',?,0,?,?)`,
			id, wsID, req.NoteID, req.BlockID, req.HighlightID,
			req.ConceptTitle, req.PromptText, string(keyPointsJSON), req.ItemKind,
			nowStr, req.DeadlineAt, nowStr, nowStr,
		); err != nil {
			return err
		}

		created = domain.LearningItem{
			ID:                id,
			WorkspaceID:       wsID,
			NoteID:            req.NoteID,
			NoteTitle:         noteTitle,
			BlockID:           req.BlockID,
			HighlightID:       req.HighlightID,
			ConceptTitle:      req.ConceptTitle,
			PromptText:        req.PromptText,
			ExpectedKeyPoints: nonNilStrings(req.ExpectedKeyPoints),
			ItemKind:          req.ItemKind,
			State:             domain.LearningStateNew,
			Stability:         0,
			Difficulty:        5.0,
			DueAt:             nowStr,
			DeadlineAt:        req.DeadlineAt,
			CreatedAt:         nowStr,
			UpdatedAt:         nowStr,
			Retrievability:    0,
			IsDue:             true,
		}
		return nil
	})
	return created, err
}

func (s *Store) ListLearningItems(ctx context.Context, filter domain.ListLearningItemsFilter) ([]domain.LearningItem, domain.LearningOverviewStats, error) {
	limit := filter.Limit
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339Nano)

	clauses := []string{"n.deleted_at IS NULL"}
	args := []any{}
	if !filter.IncludeSuspended {
		clauses = append(clauses, "li.suspended = 0")
	}
	if wsID := strings.TrimSpace(filter.WorkspaceID); wsID != "" {
		clauses = append(clauses, "(li.workspace_id = ? OR EXISTS(SELECT 1 FROM canvas_note_instances i WHERE i.note_id = li.note_id AND i.workspace_id = ?))")
		args = append(args, wsID, wsID)
	}
	if noteID := strings.TrimSpace(filter.NoteID); noteID != "" {
		clauses = append(clauses, "li.note_id = ?")
		args = append(args, noteID)
	}

	items := []domain.LearningItem{}
	var stats domain.LearningOverviewStats

	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT li.id, li.workspace_id, li.note_id, n.document_state, li.block_id, li.highlight_id,
				li.concept_title, li.prompt_text, li.expected_key_points_json, li.item_kind,
				li.state, li.stability, li.difficulty, li.elapsed_days, li.scheduled_days,
				li.reps, li.lapses, li.due_at, li.last_review_at, li.deadline_at,
				li.suspended, li.created_at, li.updated_at
			FROM learning_items li
			INNER JOIN canvas_notes n ON n.id = li.note_id
			WHERE `+strings.Join(clauses, " AND ")+`
			ORDER BY li.due_at ASC, li.updated_at DESC, li.id ASC`, args...)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()

		for rows.Next() {
			item, err := scanLearningItemRow(rows, now)
			if err != nil {
				return err
			}
			stats.Total++
			if item.IsDue {
				stats.Due++
			}
			if item.State == domain.LearningStateRelearning || item.Lapses > 0 {
				stats.Lapsed++
			}
			if item.State == domain.LearningStateRelearning || (item.Reps > 0 && item.Retrievability < 0.75) {
				stats.Weak++
			} else if item.State == domain.LearningStateReview && item.Stability >= 14.0 && item.Retrievability >= 0.85 {
				stats.Mastered++
			}
			if filter.DueOnly && !item.IsDue && item.DueAt > nowStr {
				continue
			}
			if len(items) < limit {
				items = append(items, item)
			}
		}
		return rows.Err()
	})
	return items, stats, err
}

func (s *Store) UpdateLearningItem(ctx context.Context, id string, rawReq domain.UpdateLearningItemRequest) (domain.LearningItem, error) {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxIDLength) {
		return domain.LearningItem{}, domain.ErrAIInvalid
	}
	req, err := domain.ValidateUpdateLearningItemRequest(rawReq)
	if err != nil {
		return domain.LearningItem{}, err
	}
	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	var updated domain.LearningItem

	err = s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		row := tx.QueryRowContext(ctx, `
			SELECT li.id, li.workspace_id, li.note_id, n.document_state, li.block_id, li.highlight_id,
				li.concept_title, li.prompt_text, li.expected_key_points_json, li.item_kind,
				li.state, li.stability, li.difficulty, li.elapsed_days, li.scheduled_days,
				li.reps, li.lapses, li.due_at, li.last_review_at, li.deadline_at,
				li.suspended, li.created_at, li.updated_at
			FROM learning_items li
			INNER JOIN canvas_notes n ON n.id = li.note_id
			WHERE li.id=? AND n.deleted_at IS NULL`, id)
		cur, err := scanLearningItemRow(row, now)
		if errors.Is(err, sql.ErrNoRows) {
			return domain.ErrAINotFound
		}
		if err != nil {
			return err
		}
		if req.ConceptTitle != nil {
			cur.ConceptTitle = *req.ConceptTitle
		}
		if req.PromptText != nil {
			cur.PromptText = *req.PromptText
		}
		if req.ExpectedKeyPoints != nil {
			cur.ExpectedKeyPoints = *req.ExpectedKeyPoints
		}
		if req.ItemKind != nil {
			cur.ItemKind = *req.ItemKind
		}
		if req.DeadlineAt != nil {
			cur.DeadlineAt = *req.DeadlineAt
		}
		if req.Suspended != nil {
			cur.Suspended = *req.Suspended
		}
		cur.UpdatedAt = nowStr

		kpJSON, err := json.Marshal(nonNilStrings(cur.ExpectedKeyPoints))
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE learning_items
			SET concept_title=?, prompt_text=?, expected_key_points_json=?, item_kind=?,
				deadline_at=?, suspended=?, updated_at=?
			WHERE id=?`,
			cur.ConceptTitle, cur.PromptText, string(kpJSON), cur.ItemKind,
			cur.DeadlineAt, sqlite.BoolInt(cur.Suspended), cur.UpdatedAt, cur.ID,
		); err != nil {
			return err
		}
		updated = cur
		return nil
	})
	return updated, err
}

func (s *Store) DeleteLearningItem(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxIDLength) {
		return domain.ErrAIInvalid
	}
	return s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `DELETE FROM learning_items WHERE id=?`, id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return domain.ErrAINotFound
		}
		return nil
	})
}

func (s *Store) ListLearningReviewLogs(ctx context.Context, itemID string, limit int) ([]domain.LearningReviewLog, error) {
	itemID = strings.TrimSpace(itemID)
	if !domain.ValidID(itemID, domain.MaxIDLength) {
		return nil, domain.ErrAIInvalid
	}
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	logs := []domain.LearningReviewLog{}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT id, item_id, rating, error_kind, learner_response, ai_feedback_summary,
				conversation_id, stability_before, stability_after, difficulty_after, reviewed_at
			FROM learning_review_logs
			WHERE item_id = ?
			ORDER BY reviewed_at DESC, id ASC
			LIMIT ?`, itemID, limit)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var lg domain.LearningReviewLog
			if err := rows.Scan(
				&lg.ID, &lg.ItemID, &lg.Rating, &lg.ErrorKind, &lg.LearnerResponse, &lg.AIFeedbackSummary,
				&lg.ConversationID, &lg.StabilityBefore, &lg.StabilityAfter, &lg.DifficultyAfter, &lg.ReviewedAt,
			); err != nil {
				return err
			}
			logs = append(logs, lg)
		}
		return rows.Err()
	})
	return logs, err
}

// SubmitLearningReview atomically updates a LearningItem via FSRS-5/6, records a review log,
// performs graph-aware urgency propagation to dependent items when rated Again, surfaces
// linked prerequisite cards, and asynchronously records conceptual gaps into episodic memory.
func (s *Store) SubmitLearningReview(
	ctx context.Context,
	itemID string,
	rawReq domain.SubmitLearningReviewRequest,
) (domain.SubmitLearningReviewResponse, error) {
	itemID = strings.TrimSpace(itemID)
	if !domain.ValidID(itemID, domain.MaxIDLength) {
		return domain.SubmitLearningReviewResponse{}, domain.ErrAIInvalid
	}
	req, err := domain.ValidateSubmitLearningReviewRequest(rawReq)
	if err != nil {
		return domain.SubmitLearningReviewResponse{}, err
	}

	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	logID := newAIID("rev_")

	var resp domain.SubmitLearningReviewResponse
	err = s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		row := tx.QueryRowContext(ctx, `
			SELECT li.id, li.workspace_id, li.note_id, n.document_state, li.block_id, li.highlight_id,
				li.concept_title, li.prompt_text, li.expected_key_points_json, li.item_kind,
				li.state, li.stability, li.difficulty, li.elapsed_days, li.scheduled_days,
				li.reps, li.lapses, li.due_at, li.last_review_at, li.deadline_at,
				li.suspended, li.created_at, li.updated_at
			FROM learning_items li
			INNER JOIN canvas_notes n ON n.id = li.note_id
			WHERE li.id=? AND n.deleted_at IS NULL`, itemID)
		cur, err := scanLearningItemRow(row, now)
		if errors.Is(err, sql.ErrNoRows) {
			return domain.ErrAINotFound
		}
		if err != nil {
			return err
		}

		stabBefore := cur.Stability
		sched := domain.ScheduleFSRS(cur, req.Rating, now)
		dueStr := sched.DueAt.Format(time.RFC3339Nano)

		if _, err := tx.ExecContext(ctx, `
			UPDATE learning_items
			SET state=?, stability=?, difficulty=?, elapsed_days=?, scheduled_days=?,
				reps=?, lapses=?, due_at=?, last_review_at=?, updated_at=?
			WHERE id=?`,
			sched.State, sched.Stability, sched.Difficulty, sched.ElapsedDays, sched.ScheduledDays,
			sched.Reps, sched.Lapses, dueStr, nowStr, nowStr, cur.ID,
		); err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO learning_review_logs(
				id, item_id, rating, error_kind, learner_response, ai_feedback_summary,
				conversation_id, stability_before, stability_after, difficulty_after, reviewed_at
			) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
			logID, cur.ID, req.Rating, req.ErrorKind, req.LearnerResponse, req.AIFeedbackSummary,
			req.ConversationID, stabBefore, sched.Stability, sched.Difficulty, nowStr,
		); err != nil {
			return err
		}

		cur.State = sched.State
		cur.Stability = sched.Stability
		cur.Difficulty = sched.Difficulty
		cur.ElapsedDays = sched.ElapsedDays
		cur.ScheduledDays = sched.ScheduledDays
		cur.Reps = sched.Reps
		cur.Lapses = sched.Lapses
		cur.DueAt = dueStr
		cur.LastReviewAt = nowStr
		cur.UpdatedAt = nowStr
		cur.Retrievability, cur.IsDue = domain.ComputeItemRetrievability(cur, now)

		var prereqs []domain.LearningPrerequisiteHint
		propagated := 0
		if req.Rating == domain.LearningRatingAgain {
			prereqs, _ = loadPrerequisiteHintsForNotesTx(ctx, tx, []string{cur.NoteID}, 4)

			// Graph-aware scheduling: if other cards reference cur.NoteID as a prerequisite
			// and are scheduled > 2 days out, gently pull them forward to <= 24h so dependent
			// concepts are refreshed after repairing the prerequisite.
			pullCutoff := now.Add(48 * time.Hour).Format(time.RFC3339Nano)
			pulledDue := now.Add(24 * time.Hour).Format(time.RFC3339Nano)
			if res, pErr := tx.ExecContext(ctx, `
				UPDATE learning_items
				SET due_at = ?, updated_at = ?
				WHERE suspended = 0
					AND id <> ?
					AND due_at > ?
					AND note_id IN (
						SELECT DISTINCT source_note_id FROM note_references WHERE target_note_id = ?
					)`, pulledDue, nowStr, cur.ID, pullCutoff, cur.NoteID); pErr == nil {
				if n, _ := res.RowsAffected(); n > 0 {
					propagated = int(n)
				}
			}
		}

		resp = domain.SubmitLearningReviewResponse{
			Item: cur,
			Log: domain.LearningReviewLog{
				ID:                logID,
				ItemID:            cur.ID,
				Rating:            req.Rating,
				ErrorKind:         req.ErrorKind,
				LearnerResponse:   req.LearnerResponse,
				AIFeedbackSummary: req.AIFeedbackSummary,
				ConversationID:    req.ConversationID,
				StabilityBefore:   stabBefore,
				StabilityAfter:    sched.Stability,
				DifficultyAfter:   sched.Difficulty,
				ReviewedAt:        nowStr,
			},
			RecommendedPrereqs:   prereqs,
			PropagatedDependents: propagated,
		}
		return nil
	})
	if err != nil {
		return domain.SubmitLearningReviewResponse{}, err
	}

	// Bridge lapses / conceptual gaps into episodic memory asynchronously (off the SQLite tx).
	if req.Rating == domain.LearningRatingAgain || req.ErrorKind == domain.LearningErrorConceptualGap {
		scopeKind := domain.AIMemoryScopeGlobal
		scopeID := ""
		if resp.Item.WorkspaceID != "" {
			scopeKind = domain.AIMemoryScopeWorkspace
			scopeID = resp.Item.WorkspaceID
		} else if resp.Item.NoteID != "" {
			scopeKind = domain.AIMemoryScopeNote
			scopeID = resp.Item.NoteID
		}
		errLabel := req.ErrorKind
		if errLabel == "" {
			errLabel = "recall_lapse"
		}
		detail := fmt.Sprintf("Learning lapse on %q (%s)", resp.Item.ConceptTitle, errLabel)
		if req.AIFeedbackSummary != "" {
			detail += ": " + domain.TruncateRunes(req.AIFeedbackSummary, 220)
		}
		s.EnqueueAIMemoryExtraction([]domain.CreateAIMemoryRequest{{
			Tier:                 domain.AIMemoryTierEpisodic,
			ScopeKind:            scopeKind,
			ScopeID:              scopeID,
			SubjectKey:           domain.NormalizeMemorySubjectKey("learning_gap_" + resp.Item.ConceptTitle),
			Content:              domain.TruncateRunes(detail, domain.MaxAIMemoryContentRunes),
			Confidence:           0.85,
			Importance:           0.72,
			SourceConversationID: req.ConversationID,
			SourceNoteID:         resp.Item.NoteID,
		}})
	}

	return resp, nil
}

// BuildLearningContextForScope builds a compact learner mastery + recent misconception +
// linked prerequisite snapshot strictly scoped to the active RetrievalScope.
func (s *Store) BuildLearningContextForScope(ctx context.Context, scope domain.RetrievalScope) (*domain.LearningContextForPrompt, error) {
	now := time.Now().UTC()
	clauses := []string{"n.deleted_at IS NULL", "li.suspended = 0"}
	args := []any{}

	switch scope.Mode {
	case domain.ScopeSelected:
		if len(scope.NoteIDs) > 0 {
			placeholders := strings.Repeat("?,", len(scope.NoteIDs)-1) + "?"
			clauses = append(clauses, "li.note_id IN ("+placeholders+")")
			for _, id := range scope.NoteIDs {
				args = append(args, id)
			}
		}
	case domain.ScopeWhiteboard:
		if scope.WorkspaceID != "" {
			clauses = append(clauses, "(li.workspace_id = ? OR EXISTS(SELECT 1 FROM canvas_note_instances i WHERE i.note_id = li.note_id AND i.workspace_id = ?))")
			args = append(args, scope.WorkspaceID, scope.WorkspaceID)
		}
	case domain.ScopeHybrid:
		if len(scope.NoteIDs) > 0 {
			placeholders := strings.Repeat("?,", len(scope.NoteIDs)-1) + "?"
			clauses = append(clauses, "li.note_id IN ("+placeholders+")")
			for _, id := range scope.NoteIDs {
				args = append(args, id)
			}
		} else if scope.WorkspaceID != "" {
			clauses = append(clauses, "(li.workspace_id = ? OR EXISTS(SELECT 1 FROM canvas_note_instances i WHERE i.note_id = li.note_id AND i.workspace_id = ?))")
			args = append(args, scope.WorkspaceID, scope.WorkspaceID)
		}
	}

	lc := &domain.LearningContextForPrompt{}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT li.id, li.workspace_id, li.note_id, n.document_state, li.block_id, li.highlight_id,
				li.concept_title, li.prompt_text, li.expected_key_points_json, li.item_kind,
				li.state, li.stability, li.difficulty, li.elapsed_days, li.scheduled_days,
				li.reps, li.lapses, li.due_at, li.last_review_at, li.deadline_at,
				li.suspended, li.created_at, li.updated_at
			FROM learning_items li
			INNER JOIN canvas_notes n ON n.id = li.note_id
			WHERE `+strings.Join(clauses, " AND ")+`
			ORDER BY li.due_at ASC, li.lapses DESC
			LIMIT 80`, args...)
		if err != nil {
			return err
		}
		var itemIDs []string
		var weakNoteIDs []string
		seenWeakNote := map[string]bool{}
		for rows.Next() {
			item, scanErr := scanLearningItemRow(rows, now)
			if scanErr != nil {
				_ = rows.Close()
				return scanErr
			}
			itemIDs = append(itemIDs, item.ID)
			lc.Stats.Total++
			if item.IsDue {
				lc.Stats.Due++
				if len(lc.DueConcepts) < 6 {
					lc.DueConcepts = append(lc.DueConcepts, item.ConceptTitle)
				}
			}
			isWeak := item.State == domain.LearningStateRelearning || item.Lapses > 0 || (item.Reps > 0 && item.Retrievability < 0.75)
			if isWeak {
				lc.Stats.Weak++
				if len(lc.WeakConcepts) < 6 {
					lc.WeakConcepts = append(lc.WeakConcepts, fmt.Sprintf("%s (lapses=%d)", item.ConceptTitle, item.Lapses))
				}
				if !seenWeakNote[item.NoteID] {
					seenWeakNote[item.NoteID] = true
					weakNoteIDs = append(weakNoteIDs, item.NoteID)
				}
			} else if item.State == domain.LearningStateReview && item.Stability >= 14.0 && item.Retrievability >= 0.85 {
				lc.Stats.Mastered++
				if len(lc.MasteredConcepts) < 6 {
					lc.MasteredConcepts = append(lc.MasteredConcepts, item.ConceptTitle)
				}
			}
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		_ = rows.Close()

		if len(itemIDs) == 0 {
			return nil
		}

		// Recent review errors / lapses for scoped items.
		placeholders := strings.Repeat("?,", len(itemIDs)-1) + "?"
		errArgs := make([]any, len(itemIDs))
		for i, id := range itemIDs {
			errArgs[i] = id
		}
		eRows, eErr := tx.QueryContext(ctx, `
			SELECT li.concept_title, l.rating, l.error_kind, l.ai_feedback_summary
			FROM learning_review_logs l
			INNER JOIN learning_items li ON li.id = l.item_id
			WHERE l.item_id IN (`+placeholders+`) AND (l.rating <= 2 OR l.error_kind <> '')
			ORDER BY l.reviewed_at DESC
			LIMIT 5`, errArgs...)
		if eErr == nil {
			for eRows.Next() {
				var title, errKind, fb string
				var rating int
				if eRows.Scan(&title, &rating, &errKind, &fb) == nil {
					label := errKind
					if label == "" {
						label = "struggled"
					}
					entry := fmt.Sprintf("%s [%s]", title, label)
					if fb != "" {
						entry += ": " + domain.TruncateRunes(fb, 120)
					}
					lc.RecentErrors = append(lc.RecentErrors, entry)
				}
			}
			_ = eRows.Close()
		}

		// Traverse note_references for weak/lapsed concepts to supply prerequisite hints.
		if len(weakNoteIDs) > 0 {
			lc.PrerequisiteHints, _ = loadPrerequisiteHintsForNotesTx(ctx, tx, weakNoteIDs, 5)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if lc.Stats.Total == 0 {
		return nil, nil
	}
	return lc, nil
}

func loadPrerequisiteHintsForNotesTx(ctx context.Context, tx sqlite.DBTX, seedNoteIDs []string, limit int) ([]domain.LearningPrerequisiteHint, error) {
	if len(seedNoteIDs) == 0 || limit <= 0 {
		return nil, nil
	}
	placeholders := strings.Repeat("?,", len(seedNoteIDs)-1) + "?"
	args := make([]any, 0, len(seedNoteIDs)+1)
	for _, id := range seedNoteIDs {
		args = append(args, id)
	}
	args = append(args, limit)

	rows, err := tx.QueryContext(ctx, `
		SELECT DISTINCT n.id, n.document_state
		FROM note_references nr
		INNER JOIN canvas_notes n ON n.id = nr.target_note_id
		WHERE nr.source_note_id IN (`+placeholders+`)
			AND nr.target_note_id <> nr.source_note_id
			AND n.deleted_at IS NULL
		ORDER BY nr.occurrence_index ASC
		LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := []domain.LearningPrerequisiteHint{}
	for rows.Next() {
		var nid, docStr string
		if rows.Scan(&nid, &docStr) == nil {
			title := strings.TrimSpace(domain.SummarizeDocument(json.RawMessage(docStr)).Label)
			if title == "" {
				title = nid
			}
			out = append(out, domain.LearningPrerequisiteHint{NoteID: nid, Title: title})
		}
	}
	return out, rows.Err()
}

func scanLearningItemRow(row memoryScanner, now time.Time) (domain.LearningItem, error) {
	var item domain.LearningItem
	var docState, kpJSON string
	var suspendedInt int
	if err := row.Scan(
		&item.ID, &item.WorkspaceID, &item.NoteID, &docState, &item.BlockID, &item.HighlightID,
		&item.ConceptTitle, &item.PromptText, &kpJSON, &item.ItemKind,
		&item.State, &item.Stability, &item.Difficulty, &item.ElapsedDays, &item.ScheduledDays,
		&item.Reps, &item.Lapses, &item.DueAt, &item.LastReviewAt, &item.DeadlineAt,
		&suspendedInt, &item.CreatedAt, &item.UpdatedAt,
	); err != nil {
		return domain.LearningItem{}, err
	}
	item.NoteTitle = strings.TrimSpace(domain.SummarizeDocument(json.RawMessage(docState)).Label)
	item.Suspended = suspendedInt != 0
	_ = json.Unmarshal([]byte(kpJSON), &item.ExpectedKeyPoints)
	if item.ExpectedKeyPoints == nil {
		item.ExpectedKeyPoints = []string{}
	}
	item.Retrievability, item.IsDue = domain.ComputeItemRetrievability(item, now)
	return item, nil
}
