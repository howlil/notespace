package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

// knowledgeNoteFingerprintSQL fingerprints active notes along with their journal date,
// transcripts, source texts (including per-page JSON and current asset sha), highlights,
// tags, and card properties so lazy sync rebuilds only changed notes.
const knowledgeNoteFingerprintSQL = `(
	'v2:' || n.kind || ':' || n.updated_at
	|| char(30) || COALESCE((SELECT je.journal_date FROM journal_entries je WHERE je.note_id=n.id), '')
	|| char(30) || COALESCE((SELECT tr.status || ':' || tr.updated_at || ':' || length(tr.segments_json) || ':' || substr(tr.segments_json, 1, 128) FROM note_transcripts tr WHERE tr.note_id=n.id), '')
	|| char(30) || COALESCE((SELECT st.source_sha256 || ':' || st.updated_at || ':' || length(st.text) || ':' || length(st.pages_json) || ':' || (st.source_sha256 = COALESCE((SELECT a.blob_sha256 FROM workspace_assets a WHERE a.id=st.asset_id ORDER BY a.staged ASC, a.created_at ASC LIMIT 1), '')) FROM note_source_texts st WHERE st.note_id=n.id), '')
	|| char(30) || COALESCE((SELECT nh.source_note_id || ':' || nh.page || ':' || nh.timestamp_seconds || ':' || nh.source_sha256 || ':' || length(nh.quote) || ':' || length(nh.quote_prefix) || ':' || length(nh.quote_suffix) || ':' || COALESCE((SELECT sn.updated_at || ':' || COALESCE(sn.deleted_at,'') FROM canvas_notes sn WHERE sn.id=nh.source_note_id), '') FROM note_highlights nh WHERE nh.highlight_note_id=n.id), '')
	|| char(30) || COALESCE((SELECT group_concat(t.id || ':' || t.updated_at || ':' || t.name, char(31) ORDER BY t.id ASC) FROM note_tags nt INNER JOIN tags t ON t.id=nt.tag_id WHERE nt.note_id=n.id), '')
	|| char(30) || COALESCE((SELECT group_concat(cpv.property_id || ':' || tp.updated_at || ':' || cpv.updated_at || ':' || substr(cpv.value_json, 1, 128) || ':' || length(cpv.value_json), char(31) ORDER BY cpv.property_id ASC) FROM card_property_values cpv INNER JOIN tag_properties tp ON tp.id=cpv.property_id INNER JOIN note_tags nt ON nt.note_id=cpv.note_id AND nt.tag_id=tp.tag_id WHERE cpv.note_id=n.id), '')
)`

const knowledgeWorkspaceStampSQL = `(
	p.title || char(30) || p.version || char(30) || COALESCE(wc.updated_at, '')
	|| char(30) || COALESCE((SELECT group_concat(cp.id || ':' || cp.title, char(31) ORDER BY cp.title ASC, cp.id ASC) FROM projects cp WHERE cp.parent_id=p.id), '')
	|| char(30) || COALESCE((SELECT COUNT(1) FROM canvas_note_instances i INNER JOIN canvas_notes n ON n.id=i.note_id WHERE i.workspace_id=p.id AND n.deleted_at IS NULL), 0)
)`

func (s *Store) knowledgeIndexIsStale(ctx context.Context) (bool, error) {
	var stale int
	err := s.db.ReadPool().QueryRowContext(ctx, `SELECT (
		EXISTS(
			SELECT 1 FROM projects p
			LEFT JOIN workspace_canvas wc ON wc.workspace_id=p.id
			LEFT JOIN knowledge_workspace_sync_meta m ON m.workspace_id=p.id
			WHERE m.workspace_id IS NULL
				OR m.version <> COALESCE(wc.version, 0)
				OR m.title <> `+knowledgeWorkspaceStampSQL+`
		)
		OR EXISTS(
			SELECT 1 FROM knowledge_workspace_sync_meta m
			WHERE m.workspace_id NOT IN (SELECT id FROM projects)
		)
		OR EXISTS(
			SELECT 1 FROM knowledge_chunks c
			WHERE c.workspace_id <> '' AND c.workspace_id NOT IN (SELECT id FROM projects)
		)
		OR EXISTS(
			SELECT 1 FROM canvas_notes n
			LEFT JOIN knowledge_note_sync_meta m ON m.note_id=n.id
			WHERE n.deleted_at IS NULL AND (
				m.note_id IS NULL
				OR m.revision <> n.revision
				OR m.fingerprint <> `+knowledgeNoteFingerprintSQL+`
			)
		)
		OR EXISTS(
			SELECT 1 FROM knowledge_note_sync_meta m
			WHERE m.note_id NOT IN (SELECT id FROM canvas_notes WHERE deleted_at IS NULL)
		)
		OR EXISTS(
			SELECT 1 FROM knowledge_chunks c
			WHERE c.note_id <> '' AND c.note_id NOT IN (SELECT id FROM canvas_notes WHERE deleted_at IS NULL)
		)
	)`).Scan(&stale)
	return stale != 0, err
}

func (s *Store) syncKnowledgeIndex(ctx context.Context) (syncedNotes int, syncedBoards int, err error) {
	var deletedIDs []string
	err = s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		syncedNotes, syncedBoards, deletedIDs, err = syncKnowledgeIndexTx(ctx, tx)
		return err
	})
	if err == nil && len(deletedIDs) > 0 {
		s.vectorCache.deleteByChunkIDs(deletedIDs)
	}
	return syncedNotes, syncedBoards, err
}

// syncSingleNoteKnowledge incrementally updates derived knowledge chunks and FTS5 rows
// for a single priority note (e.g., immediately after PDF PutNoteSourceText or note save)
// without scanning the entire database or wiping unrelated RAM vector cache entries.
func (s *Store) syncSingleNoteKnowledge(ctx context.Context, noteID string) error {
	noteID = strings.TrimSpace(noteID)
	if noteID == "" {
		return nil
	}
	var deletedIDs []string
	err := s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		var item staleKnowledgeNote
		var docStr string
		var deletedAt sql.NullString
		var existingRev sql.NullInt64
		var existingFP sql.NullString
		qErr := tx.QueryRowContext(ctx, `
			SELECT n.id, n.schema_version, n.kind, n.revision, n.document_state, n.created_at, n.updated_at,
				n.deleted_at, COALESCE(je.journal_date, ''), `+knowledgeNoteFingerprintSQL+`,
				m.revision, m.fingerprint
			FROM canvas_notes n
			LEFT JOIN journal_entries je ON je.note_id=n.id
			LEFT JOIN knowledge_note_sync_meta m ON m.note_id=n.id
			WHERE n.id=?`, noteID,
		).Scan(
			&item.note.ID, &item.note.SchemaVersion, &item.note.Kind, &item.note.Revision,
			&docStr, &item.note.CreatedAt, &item.note.UpdatedAt,
			&deletedAt, &item.journalDate, &item.fingerprint,
			&existingRev, &existingFP,
		)
		if qErr == sql.ErrNoRows || (qErr == nil && deletedAt.Valid && deletedAt.String != "") {
			ids, pErr := deleteNoteChunksTx(ctx, tx, noteID)
			if pErr != nil {
				return pErr
			}
			deletedIDs = append(deletedIDs, ids...)
			return nil
		}
		if qErr != nil {
			return qErr
		}
		if existingRev.Valid && int(existingRev.Int64) == item.note.Revision && existingFP.Valid && existingFP.String == item.fingerprint {
			return nil
		}
		item.note.Document = json.RawMessage(docStr)

		noteIDs := []string{item.note.ID}
		tagsByNote, err := loadTagsByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return err
		}
		propTextByNote, err := loadCardPropertySearchTextByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return err
		}
		transcriptsByNote, err := loadTranscriptSegmentsByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return err
		}
		sourceTextsByNote, err := loadCurrentSourceTextsByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return err
		}
		highlightsByNote, sourceTitlesByID, err := loadHighlightsByHighlightNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return err
		}

		now := sqlite.NowUTC()
		var chunks []domain.KnowledgeChunk
		summary := domain.SummarizeDocument(item.note.Document)
		title := strings.TrimSpace(summary.Label)

		if hl, isHighlight := highlightsByNote[item.note.ID]; isHighlight {
			chunks = append(chunks, domain.ChunkHighlight(hl, item.note, sourceTitlesByID[hl.SourceNoteID])...)
		} else {
			chunks = append(chunks, domain.ChunkNoteDocument(item.note, item.journalDate, tagsByNote[item.note.ID], propTextByNote[item.note.ID])...)
		}
		if st, hasSource := sourceTextsByNote[item.note.ID]; hasSource {
			chunks = append(chunks, domain.ChunkSourcePDFWithOutline(item.note.ID, title, item.note.Revision, st.SourceSHA256, st.PageCount, st.Pages, st.Text, st.Outline)...)
		}
		if segs := transcriptsByNote[item.note.ID]; len(segs) > 0 {
			chunks = append(chunks, domain.ChunkTranscript(item.note.ID, title, item.note.Revision, segs)...)
		}
		for i := range chunks {
			chunks[i].Ordinal = i
		}

		del, err := replaceOwnedChunksTx(ctx, tx, "note_id=? AND workspace_id=''", []any{item.note.ID}, chunks, now)
		if err != nil {
			return err
		}
		deletedIDs = append(deletedIDs, del...)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO knowledge_note_sync_meta(note_id,revision,fingerprint,synced_at) VALUES (?,?,?,?)
			ON CONFLICT(note_id) DO UPDATE SET revision=excluded.revision, fingerprint=excluded.fingerprint, synced_at=excluded.synced_at`,
			item.note.ID, item.note.Revision, item.fingerprint, now,
		); err != nil {
			return err
		}
		return nil
	})
	if err == nil && len(deletedIDs) > 0 {
		s.vectorCache.deleteByChunkIDs(deletedIDs)
	}
	return err
}

func deleteNoteChunksTx(ctx context.Context, tx sqlite.DBTX, noteID string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id FROM knowledge_chunks WHERE note_id=? AND workspace_id=''`, noteID)
	if err != nil {
		return nil, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			ids = append(ids, id)
		}
	}
	_ = rows.Close()
	if len(ids) > 0 {
		if _, err := tx.ExecContext(ctx, `DELETE FROM knowledge_chunks_fts WHERE chunk_id IN (SELECT id FROM knowledge_chunks WHERE note_id=? AND workspace_id='')`, noteID); err != nil {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM knowledge_chunks WHERE note_id=? AND workspace_id=''`, noteID); err != nil {
			return nil, err
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM knowledge_note_sync_meta WHERE note_id=?`, noteID); err != nil {
		return nil, err
	}
	return ids, nil
}

type staleKnowledgeNote struct {
	note        domain.Note
	journalDate string
	fingerprint string
}

type staleKnowledgeWorkspace struct {
	id         string
	title      string
	stamp      string
	canvasVer  int
	canvasJSON string
}

func syncKnowledgeIndexTx(ctx context.Context, tx sqlite.DBTX) (int, int, []string, error) {
	now := sqlite.NowUTC()
	var deletedIDs []string

	// 1. Purge chunks belonging to trashed/deleted notes or deleted workspaces immediately.
	orphaned, err := purgeOrphanedKnowledgeChunksTx(ctx, tx)
	if err != nil {
		return 0, 0, nil, err
	}
	deletedIDs = append(deletedIDs, orphaned...)

	// 2. Sync stale active notes (Doc v2, journal, source PDF, transcript, highlight).
	staleNotes, err := loadStaleKnowledgeNotesTx(ctx, tx)
	if err != nil {
		return 0, 0, nil, err
	}
	if len(staleNotes) > 0 {
		noteIDs := make([]string, len(staleNotes))
		for i, item := range staleNotes {
			noteIDs[i] = item.note.ID
		}
		tagsByNote, err := loadTagsByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return 0, 0, nil, err
		}
		propTextByNote, err := loadCardPropertySearchTextByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return 0, 0, nil, err
		}
		transcriptsByNote, err := loadTranscriptSegmentsByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return 0, 0, nil, err
		}
		sourceTextsByNote, err := loadCurrentSourceTextsByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return 0, 0, nil, err
		}
		highlightsByNote, sourceTitlesByID, err := loadHighlightsByHighlightNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return 0, 0, nil, err
		}

		for _, item := range staleNotes {
			var chunks []domain.KnowledgeChunk
			summary := domain.SummarizeDocument(item.note.Document)
			title := strings.TrimSpace(summary.Label)

			if hl, isHighlight := highlightsByNote[item.note.ID]; isHighlight {
				chunks = append(chunks, domain.ChunkHighlight(hl, item.note, sourceTitlesByID[hl.SourceNoteID])...)
			} else {
				chunks = append(chunks, domain.ChunkNoteDocument(item.note, item.journalDate, tagsByNote[item.note.ID], propTextByNote[item.note.ID])...)
			}

			if st, hasSource := sourceTextsByNote[item.note.ID]; hasSource {
				chunks = append(chunks, domain.ChunkSourcePDFWithOutline(item.note.ID, title, item.note.Revision, st.SourceSHA256, st.PageCount, st.Pages, st.Text, st.Outline)...)
			}
			if segs := transcriptsByNote[item.note.ID]; len(segs) > 0 {
				chunks = append(chunks, domain.ChunkTranscript(item.note.ID, title, item.note.Revision, segs)...)
			}

			// Re-index ordinals across all chunks owned by this note.
			for i := range chunks {
				chunks[i].Ordinal = i
			}

			del, err := replaceOwnedChunksTx(ctx, tx, "note_id=? AND workspace_id=''", []any{item.note.ID}, chunks, now)
			if err != nil {
				return 0, 0, nil, err
			}
			deletedIDs = append(deletedIDs, del...)
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO knowledge_note_sync_meta(note_id,revision,fingerprint,synced_at) VALUES (?,?,?,?)
				ON CONFLICT(note_id) DO UPDATE SET revision=excluded.revision, fingerprint=excluded.fingerprint, synced_at=excluded.synced_at`,
				item.note.ID, item.note.Revision, item.fingerprint, now,
			); err != nil {
				return 0, 0, nil, err
			}
		}
	}

	// 3. Sync stale workspaces (canvas text, frames, native mindmaps, labeled connections).
	staleBoards, err := loadStaleKnowledgeWorkspacesTx(ctx, tx)
	if err != nil {
		return 0, 0, nil, err
	}
	if len(staleBoards) > 0 {
		for _, ws := range staleBoards {
			noteLabels, err := loadWorkspacePlacedNoteLabelsTx(ctx, tx, ws.id)
			if err != nil {
				return 0, 0, nil, err
			}
			childBoardTitles, err := loadWorkspaceChildBoardTitlesTx(ctx, tx, ws.id)
			if err != nil {
				return 0, 0, nil, err
			}
			chunks := domain.ChunkCanvasSceneWithHierarchy(ws.id, ws.title, ws.canvasVer, ws.canvasJSON, noteLabels, childBoardTitles)
			del, err := replaceOwnedChunksTx(ctx, tx, "workspace_id=? AND note_id=''", []any{ws.id}, chunks, now)
			if err != nil {
				return 0, 0, nil, err
			}
			deletedIDs = append(deletedIDs, del...)
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO knowledge_workspace_sync_meta(workspace_id,version,title,synced_at) VALUES (?,?,?,?)
				ON CONFLICT(workspace_id) DO UPDATE SET version=excluded.version, title=excluded.title, synced_at=excluded.synced_at`,
				ws.id, ws.canvasVer, ws.stamp, now,
			); err != nil {
				return 0, 0, nil, err
			}
		}
	}

	return len(staleNotes), len(staleBoards), deletedIDs, nil
}

func purgeOrphanedKnowledgeChunksTx(ctx context.Context, tx sqlite.DBTX) ([]string, error) {
	var deleted []string
	for _, sel := range []string{
		`SELECT id FROM knowledge_chunks WHERE note_id <> '' AND note_id NOT IN (SELECT id FROM canvas_notes WHERE deleted_at IS NULL)`,
		`SELECT id FROM knowledge_chunks WHERE workspace_id <> '' AND workspace_id NOT IN (SELECT id FROM projects)`,
	} {
		rows, err := tx.QueryContext(ctx, sel)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil {
				deleted = append(deleted, id)
			}
		}
		_ = rows.Close()
	}
	for _, stmt := range []string{
		`DELETE FROM knowledge_chunks_fts WHERE chunk_id IN (
			SELECT id FROM knowledge_chunks WHERE note_id <> '' AND note_id NOT IN (SELECT id FROM canvas_notes WHERE deleted_at IS NULL)
		)`,
		`DELETE FROM knowledge_chunks WHERE note_id <> '' AND note_id NOT IN (SELECT id FROM canvas_notes WHERE deleted_at IS NULL)`,
		`DELETE FROM knowledge_note_sync_meta WHERE note_id NOT IN (SELECT id FROM canvas_notes WHERE deleted_at IS NULL)`,
		`DELETE FROM knowledge_chunks_fts WHERE chunk_id IN (
			SELECT id FROM knowledge_chunks WHERE workspace_id <> '' AND workspace_id NOT IN (SELECT id FROM projects)
		)`,
		`DELETE FROM knowledge_chunks WHERE workspace_id <> '' AND workspace_id NOT IN (SELECT id FROM projects)`,
		`DELETE FROM knowledge_workspace_sync_meta WHERE workspace_id NOT IN (SELECT id FROM projects)`,
	} {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return nil, err
		}
	}
	return deleted, nil
}

func loadStaleKnowledgeNotesTx(ctx context.Context, tx sqlite.DBTX) ([]staleKnowledgeNote, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT n.id, n.schema_version, n.kind, n.revision, n.document_state, n.created_at, n.updated_at,
			COALESCE(je.journal_date, ''), `+knowledgeNoteFingerprintSQL+`
		FROM canvas_notes n
		LEFT JOIN journal_entries je ON je.note_id=n.id
		LEFT JOIN knowledge_note_sync_meta m ON m.note_id=n.id
		WHERE n.deleted_at IS NULL AND (
			m.note_id IS NULL OR m.revision <> n.revision OR m.fingerprint <> `+knowledgeNoteFingerprintSQL+`
		)
		ORDER BY n.updated_at DESC, n.id ASC`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	var out []staleKnowledgeNote
	for rows.Next() {
		var item staleKnowledgeNote
		var docStr string
		if err := rows.Scan(
			&item.note.ID, &item.note.SchemaVersion, &item.note.Kind, &item.note.Revision,
			&docStr, &item.note.CreatedAt, &item.note.UpdatedAt,
			&item.journalDate, &item.fingerprint,
		); err != nil {
			return nil, err
		}
		item.note.Document = json.RawMessage(docStr)
		out = append(out, item)
	}
	return out, rows.Err()
}

func loadStaleKnowledgeWorkspacesTx(ctx context.Context, tx sqlite.DBTX) ([]staleKnowledgeWorkspace, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT p.id, p.title, `+knowledgeWorkspaceStampSQL+`, COALESCE(wc.version, 0), COALESCE(wc.canvas_state, '')
		FROM projects p
		LEFT JOIN workspace_canvas wc ON wc.workspace_id=p.id
		LEFT JOIN knowledge_workspace_sync_meta m ON m.workspace_id=p.id
		WHERE m.workspace_id IS NULL OR m.version <> COALESCE(wc.version, 0) OR m.title <> `+knowledgeWorkspaceStampSQL+`
		ORDER BY p.updated_at DESC, p.id ASC`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	var out []staleKnowledgeWorkspace
	for rows.Next() {
		var item staleKnowledgeWorkspace
		if err := rows.Scan(&item.id, &item.title, &item.stamp, &item.canvasVer, &item.canvasJSON); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func loadWorkspacePlacedNoteLabelsTx(ctx context.Context, tx sqlite.DBTX, workspaceID string) (map[string]string, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT DISTINCT n.id, n.document_state
		FROM canvas_note_instances i
		INNER JOIN canvas_notes n ON n.id = i.note_id
		WHERE i.workspace_id = ? AND n.deleted_at IS NULL`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	labels := map[string]string{}
	for rows.Next() {
		var noteID, docStr string
		if err := rows.Scan(&noteID, &docStr); err != nil {
			return nil, err
		}
		summary := domain.SummarizeDocument(json.RawMessage(docStr))
		if lbl := strings.TrimSpace(summary.Label); lbl != "" {
			labels[noteID] = lbl
		}
	}
	return labels, rows.Err()
}

func loadTranscriptSegmentsByNoteIDsTx(ctx context.Context, tx sqlite.DBTX, noteIDs []string) (map[string][]domain.TranscriptSegment, error) {
	out := make(map[string][]domain.TranscriptSegment, len(noteIDs))
	if len(noteIDs) == 0 {
		return out, nil
	}
	const batchSize = 200
	for start := 0; start < len(noteIDs); start += batchSize {
		batch := noteIDs[start:min(start+batchSize, len(noteIDs))]
		placeholders := strings.Repeat("?,", len(batch)-1) + "?"
		args := make([]any, len(batch))
		for i, id := range batch {
			args[i] = id
		}
		err := func() error {
			rows, err := tx.QueryContext(ctx, `SELECT note_id, segments_json FROM note_transcripts WHERE note_id IN (`+placeholders+`)`, args...)
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var noteID, segJSON string
				if err := rows.Scan(&noteID, &segJSON); err != nil {
					return err
				}
				var segs []domain.TranscriptSegment
				if err := json.Unmarshal([]byte(segJSON), &segs); err == nil && len(segs) > 0 {
					out[noteID] = segs
				}
			}
			return rows.Err()
		}()
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

func loadCurrentSourceTextsByNoteIDsTx(ctx context.Context, tx sqlite.DBTX, noteIDs []string) (map[string]domain.NoteSourceText, error) {
	out := make(map[string]domain.NoteSourceText, len(noteIDs))
	if len(noteIDs) == 0 {
		return out, nil
	}
	const batchSize = 200
	for start := 0; start < len(noteIDs); start += batchSize {
		batch := noteIDs[start:min(start+batchSize, len(noteIDs))]
		placeholders := strings.Repeat("?,", len(batch)-1) + "?"
		args := make([]any, len(batch))
		for i, id := range batch {
			args[i] = id
		}
		err := func() error {
			rows, err := tx.QueryContext(ctx, `
				SELECT st.note_id, st.asset_id, st.source_sha256, st.page_count, st.text, st.pages_json, st.updated_at
				FROM note_source_texts st
				WHERE (st.text <> '' OR st.pages_json <> '')
					AND st.source_sha256 = COALESCE(`+currentAssetSHASQL+`, '')
					AND st.note_id IN (`+placeholders+`)`, args...)
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var item domain.NoteSourceText
				var pagesJSON string
				if err := rows.Scan(&item.NoteID, &item.AssetID, &item.SourceSHA256, &item.PageCount, &item.Text, &pagesJSON, &item.UpdatedAt); err != nil {
					return err
				}
				item.Pages, item.Outline = decodeSourceTextPages(pagesJSON)
				out[item.NoteID] = item
			}
			return rows.Err()
		}()
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

func loadHighlightsByHighlightNoteIDsTx(ctx context.Context, tx sqlite.DBTX, noteIDs []string) (map[string]domain.NoteHighlight, map[string]string, error) {
	highlights := map[string]domain.NoteHighlight{}
	sourceTitles := map[string]string{}
	if len(noteIDs) == 0 {
		return highlights, sourceTitles, nil
	}
	const batchSize = 200
	for start := 0; start < len(noteIDs); start += batchSize {
		batch := noteIDs[start:min(start+batchSize, len(noteIDs))]
		placeholders := strings.Repeat("?,", len(batch)-1) + "?"
		args := make([]any, len(batch))
		for i, id := range batch {
			args[i] = id
		}
		err := func() error {
			rows, err := tx.QueryContext(ctx, `
				SELECT nh.id, nh.source_note_id, nh.highlight_note_id, nh.kind, nh.color, nh.page,
					nh.timestamp_seconds, nh.quote, nh.source_asset_id, nh.source_sha256,
					nh.quote_prefix, nh.quote_suffix, COALESCE(sn.document_state, '')
				FROM note_highlights nh
				LEFT JOIN canvas_notes sn ON sn.id = nh.source_note_id
				WHERE nh.highlight_note_id IN (`+placeholders+`)`, args...)
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var hl domain.NoteHighlight
				var srcDoc string
				if err := rows.Scan(
					&hl.ID, &hl.SourceNoteID, &hl.HighlightNoteID, &hl.Kind, &hl.Color, &hl.Page,
					&hl.TimestampSeconds, &hl.Quote, &hl.SourceAssetID, &hl.SourceSHA256,
					&hl.QuotePrefix, &hl.QuoteSuffix, &srcDoc,
				); err != nil {
					return err
				}
				highlights[hl.HighlightNoteID] = hl
				if srcDoc != "" {
					if _, exists := sourceTitles[hl.SourceNoteID]; !exists {
						sourceTitles[hl.SourceNoteID] = strings.TrimSpace(domain.SummarizeDocument(json.RawMessage(srcDoc)).Label)
					}
				}
			}
			return rows.Err()
		}()
		if err != nil {
			return nil, nil, err
		}
	}
	return highlights, sourceTitles, nil
}

// replaceOwnedChunksTx diffs existing chunks by (id, content_hash) so unchanged chunks keep
// their primary key ID intact across edits (preserving future chunk_embeddings rows), and
// returns the deleted/replaced chunk IDs so the RAM vector cache can evict them incrementally.
func replaceOwnedChunksTx(ctx context.Context, tx sqlite.DBTX, ownerWhere string, ownerArgs []any, desired []domain.KnowledgeChunk, now string) ([]string, error) {
	type existingRow struct {
		contentHash    string
		ordinal        int
		sourceRevision int
	}
	existing := map[string]existingRow{}
	rows, err := tx.QueryContext(ctx, `SELECT id, content_hash, ordinal, source_revision FROM knowledge_chunks WHERE `+ownerWhere, ownerArgs...)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id, hash string
		var ord, rev int
		if err := rows.Scan(&id, &hash, &ord, &rev); err != nil {
			_ = rows.Close()
			return nil, err
		}
		existing[id] = existingRow{contentHash: hash, ordinal: ord, sourceRevision: rev}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}

	desiredByID := make(map[string]domain.KnowledgeChunk, len(desired))
	for _, c := range desired {
		desiredByID[c.ID] = c
	}

	// Delete removed or hash-changed chunks.
	var deletedIDs []string
	for id, oldRow := range existing {
		next, stillPresent := desiredByID[id]
		if !stillPresent || next.ContentHash != oldRow.contentHash {
			if _, err := tx.ExecContext(ctx, `DELETE FROM knowledge_chunks_fts WHERE chunk_id=?`, id); err != nil {
				return nil, err
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM knowledge_chunks WHERE id=?`, id); err != nil {
				return nil, err
			}
			deletedIDs = append(deletedIDs, id)
			delete(existing, id)
		}
	}

	// Insert new chunks or lightly update metadata on unchanged chunks.
	for _, c := range desired {
		if oldRow, kept := existing[c.ID]; kept {
			if oldRow.ordinal != c.Ordinal || oldRow.sourceRevision != c.SourceRevision {
				if _, err := tx.ExecContext(ctx,
					`UPDATE knowledge_chunks SET ordinal=?, source_revision=?, updated_at=? WHERE id=?`,
					c.Ordinal, c.SourceRevision, now, c.ID,
				); err != nil {
					return nil, err
				}
			}
			continue
		}

		blockIDsJSON, err := json.Marshal(nonNilStrings(c.BlockIDs))
		if err != nil {
			return nil, err
		}
		headingPathJSON, err := json.Marshal(nonNilStrings(c.HeadingPath))
		if err != nil {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO knowledge_chunks(
				id, source_kind, workspace_id, note_id, element_id, block_ids_json, heading_path_json,
				page_number, start_seconds, end_seconds, title, content, content_hash,
				source_revision, source_sha256, ordinal, updated_at
			) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			c.ID, c.SourceKind, c.WorkspaceID, c.NoteID, c.ElementID, string(blockIDsJSON), string(headingPathJSON),
			c.PageNumber, c.StartSeconds, c.EndSeconds, c.Title, c.Content, c.ContentHash,
			c.SourceRevision, c.SourceSHA256, c.Ordinal, now,
		); err != nil {
			return nil, err
		}
		contextualPath := domain.FormatContextualChunkHeader(c.SourceKind, c.Title, c.HeadingPath, c.PageNumber, c.StartSeconds)
		if contextualPath == "" {
			contextualPath = strings.Join(c.HeadingPath, " > ")
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO knowledge_chunks_fts(chunk_id, title, heading_path, content) VALUES (?,?,?,?)`,
			c.ID, c.Title, contextualPath, c.Content,
		); err != nil {
			return nil, err
		}
	}
	return deletedIDs, nil
}

func nonNilStrings(in []string) []string {
	if in == nil {
		return []string{}
	}
	return in
}
