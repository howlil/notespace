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
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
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
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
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
func (s *Store) CheckEvidenceFreshness(ctx context.Context, evidence []domain.EvidenceChunk) (map[string]domain.ChunkFreshness, error) {
	out := make(map[string]domain.ChunkFreshness, len(evidence))
	if len(evidence) == 0 {
		return out, nil
	}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		for _, ev := range evidence {
			if ev.NoteID != "" {
				var rev int
				var deletedAt sql.NullString
				err := tx.QueryRowContext(ctx, `SELECT revision, deleted_at FROM canvas_notes WHERE id=?`, ev.NoteID).Scan(&rev, &deletedAt)
				if errors.Is(err, sql.ErrNoRows) {
					out[ev.ChunkID] = domain.ChunkFreshness{Exists: false}
					continue
				}
				if err != nil {
					return err
				}
				fresh := domain.ChunkFreshness{
					Exists:          true,
					Trashed:         deletedAt.Valid && deletedAt.String != "",
					CurrentRevision: rev,
				}
				if ev.SourceSHA256 != "" && ev.SourceKind == domain.ChunkKindSourcePDF {
					var curSHA sql.NullString
					_ = tx.QueryRowContext(ctx, `
						SELECT COALESCE((SELECT a.blob_sha256 FROM workspace_assets a WHERE a.id=st.asset_id ORDER BY a.staged ASC, a.created_at ASC LIMIT 1), '')
						FROM note_source_texts st WHERE st.note_id=?`, ev.NoteID).Scan(&curSHA)
					if curSHA.Valid {
						fresh.CurrentSHA256 = curSHA.String
					}
				}
				out[ev.ChunkID] = fresh
				continue
			}
			if ev.WorkspaceID != "" {
				var ver int
				err := tx.QueryRowContext(ctx, `SELECT COALESCE(wc.version, 0) FROM projects p LEFT JOIN workspace_canvas wc ON wc.workspace_id=p.id WHERE p.id=?`, ev.WorkspaceID).Scan(&ver)
				if errors.Is(err, sql.ErrNoRows) {
					out[ev.ChunkID] = domain.ChunkFreshness{Exists: false}
					continue
				}
				if err != nil {
					return err
				}
				out[ev.ChunkID] = domain.ChunkFreshness{
					Exists:          true,
					CurrentRevision: ver,
				}
			}
		}
		return nil
	})
	return out, err
}

// SaveAIExchange atomically commits a user question, the verified assistant response,
// and its grounded ai_citations inside one SQLite write transaction.
func (s *Store) SaveAIExchange(
	ctx context.Context,
	conversationID string,
	scope domain.RetrievalScope,
	providerID domain.CLIProviderID,
	modelName string,
	question string,
	verified domain.VerifiedAIResult,
) (domain.AIConversation, domain.AIMessage, domain.AIMessage, error) {
	now := sqlite.NowUTC()
	userMsgID := newAIID("msg_")
	asstMsgID := newAIID("msg_")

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

	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		existing, err := getAIConversationTx(ctx, tx, conversationID)
		if err != nil {
			return err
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
