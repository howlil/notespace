package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

// knowledgeNoteFingerprintSQL fingerprints active notes along with their journal date,
// transcripts, source texts (including per-page JSON and current asset sha), highlights,
// tags, and card properties so lazy sync rebuilds only changed notes.
const knowledgeNoteFingerprintSQL = `(
	n.kind || ':' || n.updated_at
	|| char(30) || COALESCE((SELECT je.journal_date FROM journal_entries je WHERE je.note_id=n.id), '')
	|| char(30) || COALESCE((SELECT tr.status || ':' || tr.updated_at || ':' || length(tr.segments_json) || ':' || substr(tr.segments_json, 1, 128) FROM note_transcripts tr WHERE tr.note_id=n.id), '')
	|| char(30) || COALESCE((SELECT st.source_sha256 || ':' || st.updated_at || ':' || length(st.text) || ':' || length(st.pages_json) || ':' || (st.source_sha256 = COALESCE((SELECT a.blob_sha256 FROM workspace_assets a WHERE a.id=st.asset_id ORDER BY a.staged ASC, a.created_at ASC LIMIT 1), '')) FROM note_source_texts st WHERE st.note_id=n.id), '')
	|| char(30) || COALESCE((SELECT nh.source_note_id || ':' || nh.page || ':' || nh.timestamp_seconds || ':' || nh.source_sha256 || ':' || length(nh.quote) || ':' || length(nh.quote_prefix) || ':' || length(nh.quote_suffix) || ':' || COALESCE((SELECT sn.updated_at || ':' || COALESCE(sn.deleted_at,'') FROM canvas_notes sn WHERE sn.id=nh.source_note_id), '') FROM note_highlights nh WHERE nh.highlight_note_id=n.id), '')
	|| char(30) || COALESCE((SELECT group_concat(t.id || ':' || t.updated_at || ':' || t.name, char(31) ORDER BY t.id ASC) FROM note_tags nt INNER JOIN tags t ON t.id=nt.tag_id WHERE nt.note_id=n.id), '')
	|| char(30) || COALESCE((SELECT group_concat(cpv.property_id || ':' || tp.updated_at || ':' || cpv.updated_at || ':' || substr(cpv.value_json, 1, 128) || ':' || length(cpv.value_json), char(31) ORDER BY cpv.property_id ASC) FROM card_property_values cpv INNER JOIN tag_properties tp ON tp.id=cpv.property_id INNER JOIN note_tags nt ON nt.note_id=cpv.note_id AND nt.tag_id=tp.tag_id WHERE cpv.note_id=n.id), '')
)`

const knowledgeWorkspaceStampSQL = `(
	p.title || char(30) || p.version || char(30) || COALESCE(wc.updated_at, '')
)`

// Retrieve synchronizes stale derived knowledge chunks lazily (read-pool check first,
// short write tx only when needed) and executes strictly scope-isolated BM25 retrieval.
func (s *Store) Retrieve(ctx context.Context, rawReq domain.RetrieveRequest) (domain.RetrieveResponse, error) {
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

	stale, err := s.knowledgeIndexIsStale(ctx)
	if err != nil {
		return domain.RetrieveResponse{}, err
	}
	if stale {
		syncedNotes, syncedBoards, syncErr := s.syncKnowledgeIndex(ctx)
		if syncErr != nil {
			return domain.RetrieveResponse{}, syncErr
		}
		resp.Stats.SyncedNotes = syncedNotes
		resp.Stats.SyncedBoards = syncedBoards
	}

	// Compute query embedding strictly outside any SQLite read/write tx when local embedder is ready.
	var queryVec []float32
	var embedModelID string
	if emb := s.currentEmbedder(); emb != nil && emb.Available(ctx) {
		if vecs, embErr := emb.EmbedBatch(ctx, []string{req.Query}); embErr == nil && len(vecs) == 1 && len(vecs[0]) > 0 {
			queryVec = domain.NormalizeL2(vecs[0])
			embedModelID = emb.ModelID()
		}
	}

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

		candidateLimit := max(20, req.Limit*3)
		bm25Req := req
		bm25Req.Limit = candidateLimit

		bm25Evidence, bm25CandCount, topCoverage, queryErr := queryKnowledgeBM25Tx(ctx, tx, bm25Req)
		if queryErr != nil {
			return queryErr
		}
		_, _, terms := domain.BuildRetrievalFTSQueries(req.Query)
		bm25Sufficient := len(bm25Evidence) > 0 && hasSufficientBM25Signal(bm25Evidence[0].Score, topCoverage, len(terms))

		var semanticEvidence []domain.EvidenceChunk
		var topCosine float64
		if len(queryVec) > 0 {
			var semErr error
			semanticEvidence, topCosine, semErr = queryKnowledgeSemanticTx(ctx, tx, req, embedModelID, queryVec, candidateLimit)
			if semErr != nil {
				return semErr
			}
		}

		if len(semanticEvidence) == 0 {
			if len(bm25Evidence) > req.Limit {
				bm25Evidence = bm25Evidence[:req.Limit]
			}
			for i := range bm25Evidence {
				bm25Evidence[i].EvidenceID = fmt.Sprintf("E%d", i+1)
			}
			resp.Evidence = bm25Evidence
			resp.Stats.CandidateCount = bm25CandCount
			resp.Stats.ActiveChannels = []string{"bm25"}
			resp.HasSufficientSignal = bm25Sufficient
			return nil
		}

		// Hybrid Reciprocal Rank Fusion (BM25 Top 20 + Semantic Top 20).
		byID := make(map[string]domain.EvidenceChunk, len(bm25Evidence)+len(semanticEvidence))
		bm25IDs := make([]string, len(bm25Evidence))
		for i, ev := range bm25Evidence {
			bm25IDs[i] = ev.ChunkID
			byID[ev.ChunkID] = ev
		}
		semIDs := make([]string, len(semanticEvidence))
		for i, ev := range semanticEvidence {
			semIDs[i] = ev.ChunkID
			if _, exists := byID[ev.ChunkID]; !exists {
				byID[ev.ChunkID] = ev
			}
		}

		fused := domain.ReciprocalRankFusion(
			domain.DefaultRRFK,
			domain.RRFList{Channel: "bm25", Weight: 1.0, IDs: bm25IDs},
			domain.RRFList{Channel: "semantic", Weight: 1.0, IDs: semIDs},
		)
		resp.Stats.CandidateCount = len(fused)
		resp.Stats.ActiveChannels = []string{"bm25", "semantic"}
		if len(fused) > req.Limit {
			fused = fused[:req.Limit]
		}
		merged := make([]domain.EvidenceChunk, len(fused))
		for i, cand := range fused {
			ev := byID[cand.ID]
			ev.EvidenceID = fmt.Sprintf("E%d", i+1)
			ev.Score = cand.Score
			ev.Signals = cand.Signals
			merged[i] = ev
		}
		resp.Evidence = merged
		resp.HasSufficientSignal = bm25Sufficient || topCosine >= domain.SufficientSemanticCosine
		return nil
	})
	if err != nil {
		return domain.RetrieveResponse{}, err
	}
	resp.Stats.LatencyMs = time.Since(started).Milliseconds()
	return resp, nil
}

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
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		syncedNotes, syncedBoards, err = syncKnowledgeIndexTx(ctx, tx)
		return err
	})
	return syncedNotes, syncedBoards, err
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

func syncKnowledgeIndexTx(ctx context.Context, tx sqlite.DBTX) (int, int, error) {
	now := sqlite.NowUTC()

	// 1. Purge chunks belonging to trashed/deleted notes or deleted workspaces immediately.
	if err := purgeOrphanedKnowledgeChunksTx(ctx, tx); err != nil {
		return 0, 0, err
	}

	// 2. Sync stale active notes (Doc v2, journal, source PDF, transcript, highlight).
	staleNotes, err := loadStaleKnowledgeNotesTx(ctx, tx)
	if err != nil {
		return 0, 0, err
	}
	if len(staleNotes) > 0 {
		noteIDs := make([]string, len(staleNotes))
		for i, item := range staleNotes {
			noteIDs[i] = item.note.ID
		}
		tagsByNote, err := loadTagsByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return 0, 0, err
		}
		propTextByNote, err := loadCardPropertySearchTextByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return 0, 0, err
		}
		transcriptsByNote, err := loadTranscriptSegmentsByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return 0, 0, err
		}
		sourceTextsByNote, err := loadCurrentSourceTextsByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return 0, 0, err
		}
		highlightsByNote, sourceTitlesByID, err := loadHighlightsByHighlightNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return 0, 0, err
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
				chunks = append(chunks, domain.ChunkSourcePDF(item.note.ID, title, item.note.Revision, st.SourceSHA256, st.Pages, st.Text)...)
			}
			if segs := transcriptsByNote[item.note.ID]; len(segs) > 0 {
				chunks = append(chunks, domain.ChunkTranscript(item.note.ID, title, item.note.Revision, segs)...)
			}

			// Re-index ordinals across all chunks owned by this note.
			for i := range chunks {
				chunks[i].Ordinal = i
			}

			if err := replaceOwnedChunksTx(ctx, tx, "note_id=? AND workspace_id=''", []any{item.note.ID}, chunks, now); err != nil {
				return 0, 0, err
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO knowledge_note_sync_meta(note_id,revision,fingerprint,synced_at) VALUES (?,?,?,?)
				ON CONFLICT(note_id) DO UPDATE SET revision=excluded.revision, fingerprint=excluded.fingerprint, synced_at=excluded.synced_at`,
				item.note.ID, item.note.Revision, item.fingerprint, now,
			); err != nil {
				return 0, 0, err
			}
		}
	}

	// 3. Sync stale workspaces (canvas text, frames, native mindmaps, labeled connections).
	staleBoards, err := loadStaleKnowledgeWorkspacesTx(ctx, tx)
	if err != nil {
		return 0, 0, err
	}
	if len(staleBoards) > 0 {
		for _, ws := range staleBoards {
			noteLabels, err := loadWorkspacePlacedNoteLabelsTx(ctx, tx, ws.id)
			if err != nil {
				return 0, 0, err
			}
			chunks := domain.ChunkCanvasScene(ws.id, ws.title, ws.canvasVer, ws.canvasJSON, noteLabels)
			if err := replaceOwnedChunksTx(ctx, tx, "workspace_id=? AND note_id=''", []any{ws.id}, chunks, now); err != nil {
				return 0, 0, err
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO knowledge_workspace_sync_meta(workspace_id,version,title,synced_at) VALUES (?,?,?,?)
				ON CONFLICT(workspace_id) DO UPDATE SET version=excluded.version, title=excluded.title, synced_at=excluded.synced_at`,
				ws.id, ws.canvasVer, ws.stamp, now,
			); err != nil {
				return 0, 0, err
			}
		}
	}

	return len(staleNotes), len(staleBoards), nil
}

func purgeOrphanedKnowledgeChunksTx(ctx context.Context, tx sqlite.DBTX) error {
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
			return err
		}
	}
	return nil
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
				item.Pages = decodeSourceTextPages(pagesJSON)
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
// their primary key ID intact across edits (preserving future chunk_embeddings rows).
func replaceOwnedChunksTx(ctx context.Context, tx sqlite.DBTX, ownerWhere string, ownerArgs []any, desired []domain.KnowledgeChunk, now string) error {
	type existingRow struct {
		contentHash    string
		ordinal        int
		sourceRevision int
	}
	existing := map[string]existingRow{}
	rows, err := tx.QueryContext(ctx, `SELECT id, content_hash, ordinal, source_revision FROM knowledge_chunks WHERE `+ownerWhere, ownerArgs...)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id, hash string
		var ord, rev int
		if err := rows.Scan(&id, &hash, &ord, &rev); err != nil {
			_ = rows.Close()
			return err
		}
		existing[id] = existingRow{contentHash: hash, ordinal: ord, sourceRevision: rev}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}

	desiredByID := make(map[string]domain.KnowledgeChunk, len(desired))
	for _, c := range desired {
		desiredByID[c.ID] = c
	}

	// Delete removed or hash-changed chunks.
	for id, oldRow := range existing {
		next, stillPresent := desiredByID[id]
		if !stillPresent || next.ContentHash != oldRow.contentHash {
			if _, err := tx.ExecContext(ctx, `DELETE FROM knowledge_chunks_fts WHERE chunk_id=?`, id); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM knowledge_chunks WHERE id=?`, id); err != nil {
				return err
			}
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
					return err
				}
			}
			continue
		}

		blockIDsJSON, err := json.Marshal(nonNilStrings(c.BlockIDs))
		if err != nil {
			return err
		}
		headingPathJSON, err := json.Marshal(nonNilStrings(c.HeadingPath))
		if err != nil {
			return err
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
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO knowledge_chunks_fts(chunk_id, title, heading_path, content) VALUES (?,?,?,?)`,
			c.ID, c.Title, strings.Join(c.HeadingPath, " > "), c.Content,
		); err != nil {
			return err
		}
	}
	return nil
}

func nonNilStrings(in []string) []string {
	if in == nil {
		return []string{}
	}
	return in
}

type scoredChunkCandidate struct {
	chunk      domain.EvidenceChunk
	rawBM25    float64
	matchedAND bool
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

func queryKnowledgeBM25Tx(ctx context.Context, tx sqlite.DBTX, req domain.RetrieveRequest) ([]domain.EvidenceChunk, int, float64, error) {
	strictAND, relaxedOR, terms := domain.BuildRetrievalFTSQueries(req.Query)
	if relaxedOR == "" {
		return []domain.EvidenceChunk{}, 0, 0, nil
	}

	scopeWhere, scopeArgs := buildScopeWhereClause(req.Scope)
	candidates := map[string]*scoredChunkCandidate{}

	runPass := func(matchExpr string, limit int, isAND bool) error {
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
				if rankScore < existing.rawBM25 {
					existing.rawBM25 = rankScore
				}
			} else {
				candidates[ev.ChunkID] = &scoredChunkCandidate{
					chunk:      ev,
					rawBM25:    rankScore,
					matchedAND: isAND,
				}
			}
		}
		return rows.Err()
	}

	andLimit := max(20, req.Limit*3)
	orLimit := max(40, req.Limit*4)

	if strictAND != "" {
		if err := runPass(strictAND, andLimit, true); err != nil {
			return nil, 0, 0, err
		}
	}
	if relaxedOR != strictAND {
		if err := runPass(relaxedOR, orLimit, false); err != nil {
			return nil, 0, 0, err
		}
	}

	if len(candidates) == 0 {
		return []domain.EvidenceChunk{}, 0, 0, nil
	}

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
		bm25Norm := bm25Mag / (bm25Mag + 4.0)
		overallCov, headerCov := domain.ComputeTermCoverage(ev.Title, strings.Join(ev.HeadingPath, " "), ev.Content, terms)
		score := bm25Norm*0.55 + overallCov*0.35 + headerCov*0.10
		if cand.matchedAND {
			score += 0.25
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
