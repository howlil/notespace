package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

func newAIID(prefix string) string {
	var raw [12]byte
	_, _ = rand.Read(raw[:])
	return prefix + hex.EncodeToString(raw[:])
}

func (s *Store) ListAIConversations(ctx context.Context) ([]domain.AIConversation, error) {
	items := []domain.AIConversation{}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT id, title, scope_mode, workspace_id, selected_note_ids_json, provider_id, model_name, created_at, updated_at
			FROM ai_conversations
			ORDER BY updated_at DESC, id ASC
			LIMIT 100`)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var c domain.AIConversation
			var scopeMode, providerID, noteIDsJSON string
			if err := rows.Scan(&c.ID, &c.Title, &scopeMode, &c.WorkspaceID, &noteIDsJSON, &providerID, &c.ModelName, &c.CreatedAt, &c.UpdatedAt); err != nil {
				return err
			}
			c.ScopeMode = domain.RetrievalScopeMode(scopeMode)
			c.ProviderID = domain.CLIProviderID(providerID)
			_ = json.Unmarshal([]byte(noteIDsJSON), &c.SelectedNoteIDs)
			items = append(items, c)
		}
		return rows.Err()
	})
	return items, err
}

func (s *Store) CreateAIConversation(ctx context.Context, rawReq domain.CreateAIConversationRequest) (domain.AIConversation, error) {
	req, err := domain.ValidateCreateAIConversationRequest(rawReq)
	if err != nil {
		return domain.AIConversation{}, err
	}
	now := sqlite.NowUTC()
	id := newAIID("conv_")
	title := req.Title
	if title == "" {
		title = "New conversation"
	}
	noteIDsJSON, err := json.Marshal(nonNilStrings(req.Scope.NoteIDs))
	if err != nil {
		return domain.AIConversation{}, err
	}

	conv := domain.AIConversation{
		ID:              id,
		Title:           title,
		ScopeMode:       req.Scope.Mode,
		WorkspaceID:     req.Scope.WorkspaceID,
		SelectedNoteIDs: nonNilStrings(req.Scope.NoteIDs),
		ProviderID:      req.ProviderID,
		ModelName:       req.ModelName,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	err = s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO ai_conversations(id, title, scope_mode, workspace_id, selected_note_ids_json, provider_id, model_name, created_at, updated_at)
			VALUES (?,?,?,?,?,?,?,?,?)`,
			conv.ID, conv.Title, string(conv.ScopeMode), conv.WorkspaceID, string(noteIDsJSON),
			string(conv.ProviderID), conv.ModelName, conv.CreatedAt, conv.UpdatedAt,
		)
		return err
	})
	if err != nil {
		return domain.AIConversation{}, err
	}
	return conv, nil
}

func (s *Store) GetAIConversation(ctx context.Context, conversationID string) (domain.AIConversationDetail, error) {
	conversationID = strings.TrimSpace(conversationID)
	if !domain.ValidID(conversationID, domain.MaxIDLength) {
		return domain.AIConversationDetail{}, domain.ErrAIInvalid
	}
	var detail domain.AIConversationDetail
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		conv, err := getAIConversationTx(ctx, tx, conversationID)
		if err != nil {
			return err
		}
		msgs, err := listAIMessagesTx(ctx, tx, conversationID)
		if err != nil {
			return err
		}
		detail = domain.AIConversationDetail{
			Conversation: conv,
			Messages:     msgs,
		}
		return nil
	})
	return detail, err
}

func (s *Store) DeleteAIConversation(ctx context.Context, conversationID string) error {
	conversationID = strings.TrimSpace(conversationID)
	if !domain.ValidID(conversationID, domain.MaxIDLength) {
		return domain.ErrAIInvalid
	}
	return s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `DELETE FROM ai_conversations WHERE id=?`, conversationID)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			return domain.ErrAINotFound
		}
		return nil
	})
}

// CheckEvidenceFreshness inspects live SQLite state right before Layer 4 verification so
// notes edited or trashed during a slow CLI call are never persisted as valid citations.
// Queries are batched per source kind (IN clauses) to avoid N+1 SQLite roundtrips.
func (s *Store) CheckEvidenceFreshness(ctx context.Context, evidence []domain.EvidenceChunk) (map[string]domain.ChunkFreshness, error) {
	out := make(map[string]domain.ChunkFreshness, len(evidence))
	if len(evidence) == 0 {
		return out, nil
	}

	noteIDSet := make(map[string]bool)
	pdfNoteSet := make(map[string]bool)
	trNoteSet := make(map[string]bool)
	hlNoteSet := make(map[string]bool)
	wsIDSet := make(map[string]bool)

	for _, ev := range evidence {
		if ev.ElementID == "map_overview" || ev.ElementID == "board_overview" {
			out[ev.ChunkID] = domain.ChunkFreshness{Exists: true}
			continue
		}
		if ev.NoteID != "" {
			noteIDSet[ev.NoteID] = true
			if ev.SourceSHA256 != "" && ev.SourceKind == domain.ChunkKindSourcePDF {
				pdfNoteSet[ev.NoteID] = true
			}
			if ev.SourceSHA256 != "" && ev.SourceKind == domain.ChunkKindTranscript {
				trNoteSet[ev.NoteID] = true
			}
			if ev.SourceKind == domain.ChunkKindHighlight {
				hlNoteSet[ev.NoteID] = true
			}
		} else if ev.WorkspaceID != "" {
			wsIDSet[ev.WorkspaceID] = true
		}
	}

	type noteMeta struct {
		rev     int
		trashed bool
	}
	notes := make(map[string]noteMeta, len(noteIDSet))
	pdfSHAs := make(map[string]string, len(pdfNoteSet))
	trSHAs := make(map[string]string, len(trNoteSet))
	hlSrcTrashed := make(map[string]bool, len(hlNoteSet))
	wsVersions := make(map[string]int, len(wsIDSet))

	toSlice := func(m map[string]bool) ([]string, []any) {
		ids := make([]string, 0, len(m))
		args := make([]any, 0, len(m))
		for id := range m {
			ids = append(ids, id)
			args = append(args, id)
		}
		return ids, args
	}

	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		if len(noteIDSet) > 0 {
			ids, args := toSlice(noteIDSet)
			ph := strings.Repeat("?,", len(ids)-1) + "?"
			rows, qErr := tx.QueryContext(ctx, `SELECT id, revision, deleted_at FROM canvas_notes WHERE id IN (`+ph+`)`, args...)
			if qErr != nil {
				return qErr
			}
			for rows.Next() {
				var id string
				var rev int
				var deletedAt sql.NullString
				if sErr := rows.Scan(&id, &rev, &deletedAt); sErr != nil {
					_ = rows.Close()
					return sErr
				}
				notes[id] = noteMeta{rev: rev, trashed: deletedAt.Valid && deletedAt.String != ""}
			}
			_ = rows.Close()
			if err := rows.Err(); err != nil {
				return err
			}
		}
		if len(pdfNoteSet) > 0 {
			ids, args := toSlice(pdfNoteSet)
			ph := strings.Repeat("?,", len(ids)-1) + "?"
			rows, qErr := tx.QueryContext(ctx, `
				SELECT st.note_id, COALESCE((SELECT a.blob_sha256 FROM workspace_assets a WHERE a.id=st.asset_id ORDER BY a.staged ASC, a.created_at ASC LIMIT 1), '')
				FROM note_source_texts st
				WHERE st.note_id IN (`+ph+`)`, args...)
			if qErr == nil {
				for rows.Next() {
					var nid, sha string
					if rows.Scan(&nid, &sha) == nil {
						pdfSHAs[nid] = sha
					}
				}
				_ = rows.Close()
			}
		}
		if len(trNoteSet) > 0 {
			ids, args := toSlice(trNoteSet)
			ph := strings.Repeat("?,", len(ids)-1) + "?"
			rows, qErr := tx.QueryContext(ctx, `SELECT note_id, segments_json FROM note_transcripts WHERE note_id IN (`+ph+`)`, args...)
			if qErr == nil {
				for rows.Next() {
					var nid string
					var segJSON sql.NullString
					if rows.Scan(&nid, &segJSON) == nil && segJSON.Valid {
						var segs []domain.TranscriptSegment
						if json.Unmarshal([]byte(segJSON.String), &segs) == nil {
							trSHAs[nid] = domain.TranscriptSegmentsSHA256(segs)
						}
					}
				}
				_ = rows.Close()
			}
		}
		if len(hlNoteSet) > 0 {
			ids, args := toSlice(hlNoteSet)
			ph := strings.Repeat("?,", len(ids)-1) + "?"
			rows, qErr := tx.QueryContext(ctx, `
				SELECT nh.highlight_note_id, nh.source_note_id, COALESCE(sn.deleted_at, ''), (sn.id IS NOT NULL)
				FROM note_highlights nh
				LEFT JOIN canvas_notes sn ON sn.id = nh.source_note_id
				WHERE nh.highlight_note_id IN (`+ph+`)`, args...)
			if qErr == nil {
				for rows.Next() {
					var hlID string
					var srcNoteID, srcDeleted sql.NullString
					var srcExists int
					if rows.Scan(&hlID, &srcNoteID, &srcDeleted, &srcExists) == nil {
						if srcNoteID.Valid && strings.TrimSpace(srcNoteID.String) != "" && (srcExists == 0 || (srcDeleted.Valid && srcDeleted.String != "")) {
							hlSrcTrashed[hlID] = true
						}
					}
				}
				_ = rows.Close()
			}
		}
		if len(wsIDSet) > 0 {
			ids, args := toSlice(wsIDSet)
			ph := strings.Repeat("?,", len(ids)-1) + "?"
			rows, qErr := tx.QueryContext(ctx, `
				SELECT p.id, COALESCE(wc.version, 0)
				FROM projects p
				LEFT JOIN workspace_canvas wc ON wc.workspace_id = p.id
				WHERE p.id IN (`+ph+`)`, args...)
			if qErr != nil {
				return qErr
			}
			for rows.Next() {
				var wid string
				var ver int
				if sErr := rows.Scan(&wid, &ver); sErr != nil {
					_ = rows.Close()
					return sErr
				}
				wsVersions[wid] = ver
			}
			_ = rows.Close()
			if err := rows.Err(); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	for _, ev := range evidence {
		if _, preset := out[ev.ChunkID]; preset {
			continue
		}
		if ev.NoteID != "" {
			meta, exists := notes[ev.NoteID]
			if !exists {
				out[ev.ChunkID] = domain.ChunkFreshness{Exists: false}
				continue
			}
			fresh := domain.ChunkFreshness{
				Exists:          true,
				Trashed:         meta.trashed,
				CurrentRevision: meta.rev,
			}
			if ev.SourceSHA256 != "" && ev.SourceKind == domain.ChunkKindSourcePDF {
				if sha, ok := pdfSHAs[ev.NoteID]; ok {
					fresh.CurrentSHA256 = sha
				}
			}
			if ev.SourceSHA256 != "" && ev.SourceKind == domain.ChunkKindTranscript {
				if sha, ok := trSHAs[ev.NoteID]; ok {
					fresh.CurrentSHA256 = sha
				} else {
					fresh.Exists = false
				}
			}
			if ev.SourceKind == domain.ChunkKindHighlight && hlSrcTrashed[ev.NoteID] {
				fresh.Trashed = true
			}
			out[ev.ChunkID] = fresh
			continue
		}
		if ev.WorkspaceID != "" {
			ver, exists := wsVersions[ev.WorkspaceID]
			if !exists {
				out[ev.ChunkID] = domain.ChunkFreshness{Exists: false}
				continue
			}
			out[ev.ChunkID] = domain.ChunkFreshness{
				Exists:          true,
				CurrentRevision: ver,
			}
		}
	}
	return out, nil
}

// SaveAIExchangeTruncating optionally removes messages starting from truncateFromMessageID
// and inserts the replacement exchange atomically inside one SQLite write transaction.
func (s *Store) SaveAIExchangeTruncating(
	ctx context.Context,
	conversationID string,
	scope domain.RetrievalScope,
	providerID domain.CLIProviderID,
	modelName string,
	question string,
	verified domain.VerifiedAIResult,
	truncateFromMessageID string,
) (domain.AIConversation, domain.AIMessage, domain.AIMessage, error) {
	now := sqlite.NowUTC()
	userMsgID := newAIID("msg_a_")
	asstMsgID := newAIID("msg_b_")

	scopeJSON, err := json.Marshal(scope)
	if err != nil {
		return domain.AIConversation{}, domain.AIMessage{}, domain.AIMessage{}, err
	}
	structuredJSON, err := json.Marshal(verified.Structured)
	if err != nil {
		return domain.AIConversation{}, domain.AIMessage{}, domain.AIMessage{}, err
	}
	noteIDsJSON, err := json.Marshal(nonNilStrings(scope.NoteIDs))
	if err != nil {
		return domain.AIConversation{}, domain.AIMessage{}, domain.AIMessage{}, err
	}

	var conv domain.AIConversation
	userMsg := domain.AIMessage{
		ID:             userMsgID,
		ConversationID: conversationID,
		Role:           domain.AIMessageRoleUser,
		Status:         domain.AIStatusSupported,
		ContentText:    question,
		Scope:          scope,
		Citations:      []domain.AICitation{},
		CreatedAt:      now,
	}
	asstCitations := make([]domain.AICitation, len(verified.Citations))
	for i, c := range verified.Citations {
		c.ID = newAIID("cit_")
		c.MessageID = asstMsgID
		asstCitations[i] = c
	}
	asstMsg := domain.AIMessage{
		ID:             asstMsgID,
		ConversationID: conversationID,
		Role:           domain.AIMessageRoleAssistant,
		Status:         verified.Status,
		ContentText:    verified.ContentText,
		Structured:     verified.Structured,
		ProviderID:     providerID,
		ModelName:      modelName,
		Scope:          scope,
		Citations:      asstCitations,
		CreatedAt:      now,
	}

	err = s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		existing, err := getAIConversationTx(ctx, tx, conversationID)
		if err != nil {
			return err
		}
		if truncateFromMessageID != "" {
			priorMsgs, err := listAIMessagesTx(ctx, tx, conversationID)
			if err != nil {
				return err
			}
			targetIdx := -1
			for i, m := range priorMsgs {
				if m.ID == truncateFromMessageID {
					targetIdx = i
					break
				}
			}
			if targetIdx < 0 {
				return domain.ErrAINotFound
			}
			toDelete := priorMsgs[targetIdx:]
			if len(toDelete) > 0 {
				placeholders := strings.Repeat("?,", len(toDelete)-1) + "?"
				delArgs := make([]any, 0, len(toDelete)+1)
				delArgs = append(delArgs, conversationID)
				for _, m := range toDelete {
					delArgs = append(delArgs, m.ID)
				}
				if _, err := tx.ExecContext(ctx,
					`DELETE FROM ai_messages WHERE conversation_id=? AND id IN (`+placeholders+`)`,
					delArgs...,
				); err != nil {
					return err
				}
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM ai_conversation_summaries WHERE conversation_id=?`, conversationID); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ai_messages(id, conversation_id, role, status, content_text, structured_json, provider_id, model_name, scope_snapshot_json, created_at)
			VALUES (?,?,?,?,?,?,?,?,?,?)`,
			userMsg.ID, conversationID, userMsg.Role, userMsg.Status, userMsg.ContentText, "{}", "", "", string(scopeJSON), now,
		); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ai_messages(id, conversation_id, role, status, content_text, structured_json, provider_id, model_name, scope_snapshot_json, created_at)
			VALUES (?,?,?,?,?,?,?,?,?,?)`,
			asstMsg.ID, conversationID, asstMsg.Role, asstMsg.Status, asstMsg.ContentText, string(structuredJSON),
			string(providerID), modelName, string(scopeJSON), now,
		); err != nil {
			return err
		}
		for _, cit := range asstCitations {
			blockIDsJSON, err := json.Marshal(nonNilStrings(cit.BlockIDs))
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO ai_citations(
					id, message_id, evidence_label, chunk_id, source_kind, workspace_id, note_id, element_id,
					block_ids_json, page_number, start_seconds, title, quote, source_revision, source_sha256
				) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
				cit.ID, cit.MessageID, cit.EvidenceLabel, cit.ChunkID, cit.SourceKind, cit.WorkspaceID, cit.NoteID, cit.ElementID,
				string(blockIDsJSON), cit.PageNumber, cit.StartSeconds, cit.Title, cit.Quote, cit.SourceRevision, cit.SourceSHA256,
			); err != nil {
				return err
			}
		}

		nextTitle := existing.Title
		if nextTitle == "" || nextTitle == "New conversation" {
			nextTitle = domain.TruncateRunes(question, 72)
		}
		nextProvider := providerID
		if nextProvider == "" {
			nextProvider = existing.ProviderID
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE ai_conversations
			SET title=?, scope_mode=?, workspace_id=?, selected_note_ids_json=?, provider_id=?, model_name=?, updated_at=?
			WHERE id=?`,
			nextTitle, string(scope.Mode), scope.WorkspaceID, string(noteIDsJSON), string(nextProvider), modelName, now, conversationID,
		); err != nil {
			return err
		}
		existing.Title = nextTitle
		existing.ScopeMode = scope.Mode
		existing.WorkspaceID = scope.WorkspaceID
		existing.SelectedNoteIDs = nonNilStrings(scope.NoteIDs)
		existing.ProviderID = nextProvider
		existing.ModelName = modelName
		existing.UpdatedAt = now
		conv = existing
		return nil
	})
	if err != nil {
		return domain.AIConversation{}, domain.AIMessage{}, domain.AIMessage{}, err
	}
	return conv, userMsg, asstMsg, nil
}

// ForkAIConversation atomically duplicates an existing conversation up to (and including)
// upToMessageID (or all messages if empty) into a new independent conversation.
func (s *Store) ForkAIConversation(ctx context.Context, conversationID, upToMessageID string) (domain.AIConversationDetail, error) {
	conversationID = strings.TrimSpace(conversationID)
	upToMessageID = strings.TrimSpace(upToMessageID)
	if !domain.ValidID(conversationID, domain.MaxIDLength) {
		return domain.AIConversationDetail{}, domain.ErrAIInvalid
	}
	if upToMessageID != "" && !domain.ValidID(upToMessageID, domain.MaxIDLength) {
		return domain.AIConversationDetail{}, domain.ErrAIInvalid
	}

	var detail domain.AIConversationDetail
	err := s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		source, err := getAIConversationTx(ctx, tx, conversationID)
		if err != nil {
			return err
		}
		sourceMsgs, err := listAIMessagesTx(ctx, tx, conversationID)
		if err != nil {
			return err
		}
		keepCount := len(sourceMsgs)
		if upToMessageID != "" {
			foundIdx := -1
			for i, m := range sourceMsgs {
				if m.ID == upToMessageID {
					foundIdx = i
					break
				}
			}
			if foundIdx < 0 {
				return domain.ErrAINotFound
			}
			keepCount = foundIdx + 1
		}

		now := sqlite.NowUTC()
		forkID := newAIID("conv_")
		forkTitle := source.Title
		if !strings.HasPrefix(forkTitle, "Fork: ") {
			forkTitle = domain.TruncateRunes("Fork: "+forkTitle, domain.MaxAIConversationTitle)
		}
		noteIDsJSON, err := json.Marshal(nonNilStrings(source.SelectedNoteIDs))
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ai_conversations(id, title, scope_mode, workspace_id, selected_note_ids_json, provider_id, model_name, created_at, updated_at)
			VALUES (?,?,?,?,?,?,?,?,?)`,
			forkID, forkTitle, string(source.ScopeMode), source.WorkspaceID, string(noteIDsJSON),
			string(source.ProviderID), source.ModelName, now, now,
		); err != nil {
			return err
		}

		for _, orig := range sourceMsgs[:keepCount] {
			prefix := "msg_a_"
			if orig.Role == domain.AIMessageRoleAssistant {
				prefix = "msg_b_"
			}
			newMsgID := newAIID(prefix)
			structuredJSON, err := json.Marshal(orig.Structured)
			if err != nil {
				return err
			}
			scopeJSON, err := json.Marshal(orig.Scope)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO ai_messages(id, conversation_id, role, status, content_text, structured_json, provider_id, model_name, scope_snapshot_json, created_at)
				VALUES (?,?,?,?,?,?,?,?,?,?)`,
				newMsgID, forkID, orig.Role, orig.Status, orig.ContentText, string(structuredJSON),
				string(orig.ProviderID), orig.ModelName, string(scopeJSON), orig.CreatedAt,
			); err != nil {
				return err
			}
			for _, cit := range orig.Citations {
				newCitID := newAIID("cit_")
				blockIDsJSON, err := json.Marshal(nonNilStrings(cit.BlockIDs))
				if err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, `
					INSERT INTO ai_citations(
						id, message_id, evidence_label, chunk_id, source_kind, workspace_id, note_id, element_id,
						block_ids_json, page_number, start_seconds, title, quote, source_revision, source_sha256
					) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
					newCitID, newMsgID, cit.EvidenceLabel, cit.ChunkID, cit.SourceKind, cit.WorkspaceID, cit.NoteID, cit.ElementID,
					string(blockIDsJSON), cit.PageNumber, cit.StartSeconds, cit.Title, cit.Quote, cit.SourceRevision, cit.SourceSHA256,
				); err != nil {
					return err
				}
			}
		}

		conv, err := getAIConversationTx(ctx, tx, forkID)
		if err != nil {
			return err
		}
		msgs, err := listAIMessagesTx(ctx, tx, forkID)
		if err != nil {
			return err
		}
		detail = domain.AIConversationDetail{
			Conversation: conv,
			Messages:     msgs,
		}
		return nil
	})
	return detail, err
}

func getAIConversationTx(ctx context.Context, tx sqlite.DBTX, id string) (domain.AIConversation, error) {
	var c domain.AIConversation
	var scopeMode, providerID, noteIDsJSON string
	err := tx.QueryRowContext(ctx, `
		SELECT id, title, scope_mode, workspace_id, selected_note_ids_json, provider_id, model_name, created_at, updated_at
		FROM ai_conversations WHERE id=?`, id,
	).Scan(&c.ID, &c.Title, &scopeMode, &c.WorkspaceID, &noteIDsJSON, &providerID, &c.ModelName, &c.CreatedAt, &c.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.AIConversation{}, domain.ErrAINotFound
	}
	if err != nil {
		return domain.AIConversation{}, err
	}
	c.ScopeMode = domain.RetrievalScopeMode(scopeMode)
	c.ProviderID = domain.CLIProviderID(providerID)
	_ = json.Unmarshal([]byte(noteIDsJSON), &c.SelectedNoteIDs)
	return c, nil
}

func listAIMessagesTx(ctx context.Context, tx sqlite.DBTX, conversationID string) ([]domain.AIMessage, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT id, conversation_id, role, status, content_text, structured_json, provider_id, model_name, scope_snapshot_json, created_at
		FROM ai_messages
		WHERE conversation_id=?
		ORDER BY created_at ASC, id ASC`, conversationID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	msgs := []domain.AIMessage{}
	msgIndex := map[string]int{}
	msgIDs := []string{}
	for rows.Next() {
		var m domain.AIMessage
		var structuredJSON, providerID, scopeJSON string
		if err := rows.Scan(
			&m.ID, &m.ConversationID, &m.Role, &m.Status, &m.ContentText,
			&structuredJSON, &providerID, &m.ModelName, &scopeJSON, &m.CreatedAt,
		); err != nil {
			return nil, err
		}
		m.ProviderID = domain.CLIProviderID(providerID)
		_ = json.Unmarshal([]byte(structuredJSON), &m.Structured)
		_ = json.Unmarshal([]byte(scopeJSON), &m.Scope)
		m.Citations = []domain.AICitation{}
		msgIndex[m.ID] = len(msgs)
		msgIDs = append(msgIDs, m.ID)
		msgs = append(msgs, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}

	if len(msgIDs) == 0 {
		return msgs, nil
	}

	placeholders := strings.Repeat("?,", len(msgIDs)-1) + "?"
	args := make([]any, len(msgIDs))
	for i, id := range msgIDs {
		args[i] = id
	}
	cRows, err := tx.QueryContext(ctx, `
		SELECT c.id, c.message_id, c.evidence_label, c.chunk_id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
			c.block_ids_json, c.page_number, c.start_seconds, c.title, c.quote, c.source_revision, c.source_sha256,
			COALESCE(n.revision, 0), COALESCE(n.deleted_at, ''), (n.id IS NOT NULL)
		FROM ai_citations c
		LEFT JOIN canvas_notes n ON n.id = c.note_id
		WHERE c.message_id IN (`+placeholders+`)
		ORDER BY c.evidence_label ASC, c.id ASC`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = cRows.Close() }()

	for cRows.Next() {
		var cit domain.AICitation
		var blockIDsJSON, deletedAt string
		var curRev int
		var noteExists int
		if err := cRows.Scan(
			&cit.ID, &cit.MessageID, &cit.EvidenceLabel, &cit.ChunkID, &cit.SourceKind, &cit.WorkspaceID, &cit.NoteID, &cit.ElementID,
			&blockIDsJSON, &cit.PageNumber, &cit.StartSeconds, &cit.Title, &cit.Quote, &cit.SourceRevision, &cit.SourceSHA256,
			&curRev, &deletedAt, &noteExists,
		); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(blockIDsJSON), &cit.BlockIDs)
		if cit.NoteID != "" {
			if noteExists == 0 || deletedAt != "" {
				cit.IsTrashed = true
				cit.IsStale = true
			} else if cit.SourceRevision > 0 && curRev > 0 && curRev != cit.SourceRevision {
				cit.IsStale = true
			}
		}
		if idx, ok := msgIndex[cit.MessageID]; ok {
			msgs[idx].Citations = append(msgs[idx].Citations, cit)
		}
	}
	return msgs, cRows.Err()
}
