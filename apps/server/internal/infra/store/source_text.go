package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

const currentAssetSHASQL = `(SELECT a.blob_sha256 FROM workspace_assets a WHERE a.id=st.asset_id ORDER BY a.staged ASC, a.created_at ASC LIMIT 1)`

type sourceTextPagesEnvelope struct {
	Pages   []domain.SourceTextPage        `json:"pages,omitempty"`
	Outline []domain.SourceTextOutlineItem `json:"outline,omitempty"`
}

func encodeSourceTextPages(pages []domain.SourceTextPage, outline []domain.SourceTextOutlineItem) (string, error) {
	if len(outline) > 0 {
		raw, err := json.Marshal(sourceTextPagesEnvelope{Pages: pages, Outline: outline})
		if err != nil {
			return "", err
		}
		return string(raw), nil
	}
	if pages == nil {
		return "", nil
	}
	raw, err := json.Marshal(pages)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func decodeSourceTextPages(raw string) ([]domain.SourceTextPage, []domain.SourceTextOutlineItem) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	if strings.HasPrefix(raw, "{") {
		var env sourceTextPagesEnvelope
		if err := json.Unmarshal([]byte(raw), &env); err == nil {
			return env.Pages, env.Outline
		}
		return nil, nil
	}
	var pages []domain.SourceTextPage
	if err := json.Unmarshal([]byte(raw), &pages); err != nil {
		return nil, nil
	}
	return pages, nil
}

// GetNoteSourceText reports whether extracted text exists for the note and whether it still
// matches the asset's current bytes. A note without stored text is not an error.
func (s *Store) GetNoteSourceText(ctx context.Context, noteID string) (domain.SourceText, error) {
	noteID = strings.TrimSpace(noteID)
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) {
		return domain.SourceText{}, domain.ErrNoteInvalid
	}
	out := domain.SourceText{NoteID: noteID}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		if _, err := getNoteTx(ctx, tx, noteID); err != nil {
			return err
		}
		var currentSHA sql.NullString
		var pagesJSON string
		err := tx.QueryRowContext(ctx,
			`SELECT st.asset_id, st.source_sha256, st.page_count, st.pages_json, st.updated_at, `+currentAssetSHASQL+`
			FROM note_source_texts st WHERE st.note_id=?`, noteID,
		).Scan(&out.AssetID, &out.SourceSHA256, &out.PageCount, &pagesJSON, &out.UpdatedAt, &currentSHA)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		out.Indexed = true
		out.Current = currentSHA.Valid && currentSHA.String == out.SourceSHA256 && out.SourceSHA256 != ""
		pages, outline := decodeSourceTextPages(pagesJSON)
		out.HasPages = len(pages) > 0 || (strings.TrimSpace(pagesJSON) != "" && !strings.HasPrefix(strings.TrimSpace(pagesJSON), "{"))
		out.HasOutline = len(outline) > 0
		if out.Indexed && out.Current {
			if emb := s.currentEmbedder(); emb != nil {
				_ = tx.QueryRowContext(ctx, `
					SELECT COUNT(c.id), COUNT(e.chunk_id)
					FROM knowledge_chunks c
					LEFT JOIN chunk_embeddings e
						ON e.chunk_id = c.id AND e.model = ? AND e.content_hash = c.content_hash
					WHERE c.note_id = ? AND c.source_kind = ?`,
					emb.ModelID(), noteID, domain.ChunkKindSourcePDF,
				).Scan(&out.EmbeddingTotalChunks, &out.EmbeddingReadyChunks)
			}
		}
		return nil
	})
	return out, err
}

// PutNoteSourceText stores extracted text for a managed file the Source card references.
// The revision pinned is the asset's current sha256, so later byte changes retire the text
// from search until it is extracted again.
func (s *Store) PutNoteSourceText(ctx context.Context, noteID string, req domain.PutSourceTextRequest) (domain.SourceText, error) {
	noteID = strings.TrimSpace(noteID)
	req.AssetID = strings.TrimSpace(req.AssetID)
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) || !domain.ValidSourceTextRequest(req) {
		return domain.SourceText{}, domain.ErrNoteInvalid
	}
	pagesJSON, err := encodeSourceTextPages(req.Pages, req.Outline)
	if err != nil {
		return domain.SourceText{}, err
	}
	if req.Text == "" && len(req.Pages) > 0 {
		parts := make([]string, 0, len(req.Pages))
		for _, p := range req.Pages {
			if trimmed := strings.TrimSpace(p.Text); trimmed != "" {
				parts = append(parts, trimmed)
			}
		}
		req.Text = strings.Join(parts, "\n\n")
	}
	var out domain.SourceText
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		note, err := getNoteTx(ctx, tx, noteID)
		if err != nil {
			return err
		}
		if note.DeletedAt != "" {
			return domain.ErrNoteTrashed
		}
		if !strings.Contains(string(note.Document), "/assets/"+req.AssetID) {
			return domain.ErrNoteInvalid
		}
		var sha string
		err = tx.QueryRowContext(ctx,
			`SELECT blob_sha256 FROM workspace_assets WHERE id=? ORDER BY staged ASC, created_at ASC LIMIT 1`, req.AssetID,
		).Scan(&sha)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && sha == "") {
			return domain.ErrNoteInvalid
		}
		if err != nil {
			return err
		}
		now := sqlite.NowUTC()
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO note_source_texts(note_id,asset_id,source_sha256,page_count,text,pages_json,updated_at) VALUES (?,?,?,?,?,?,?)
			ON CONFLICT(note_id) DO UPDATE SET asset_id=excluded.asset_id, source_sha256=excluded.source_sha256,
				page_count=excluded.page_count, text=excluded.text, pages_json=excluded.pages_json, updated_at=excluded.updated_at`,
			noteID, req.AssetID, sha, req.PageCount, req.Text, pagesJSON, now,
		); err != nil {
			return err
		}
		if err := invalidateNoteSearchTx(ctx, tx, noteID); err != nil {
			return err
		}
		out = domain.SourceText{
			NoteID: noteID, AssetID: req.AssetID, SourceSHA256: sha, PageCount: req.PageCount,
			Indexed: true, Current: true, HasPages: len(req.Pages) > 0, HasOutline: len(req.Outline) > 0, UpdatedAt: now,
		}
		return nil
	})
	if err == nil {
		s.enqueueKnowledgeIngest(noteID)
	}
	return out, err
}

func snapshotNoteSourceTextsTx(ctx context.Context, tx sqlite.DBTX) ([]domain.NoteSourceText, error) {
	rows, err := tx.QueryContext(ctx,
		`SELECT note_id,asset_id,source_sha256,page_count,text,pages_json,updated_at FROM note_source_texts ORDER BY note_id ASC`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	items := []domain.NoteSourceText{}
	for rows.Next() {
		var item domain.NoteSourceText
		var pagesJSON string
		if err := rows.Scan(&item.NoteID, &item.AssetID, &item.SourceSHA256, &item.PageCount, &item.Text, &pagesJSON, &item.UpdatedAt); err != nil {
			return nil, err
		}
		item.Pages, item.Outline = decodeSourceTextPages(pagesJSON)
		items = append(items, item)
	}
	return items, rows.Err()
}

func restoreNoteSourceTextsTx(ctx context.Context, tx sqlite.DBTX, items []domain.NoteSourceText) error {
	for _, item := range items {
		pagesJSON, err := encodeSourceTextPages(item.Pages, item.Outline)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO note_source_texts(note_id,asset_id,source_sha256,page_count,text,pages_json,updated_at) VALUES (?,?,?,?,?,?,?)`,
			item.NoteID, item.AssetID, item.SourceSHA256, item.PageCount, item.Text, pagesJSON, item.UpdatedAt,
		); err != nil {
			return err
		}
	}
	return nil
}

// mergeSourceSearchTextTx appends extracted source text (only while it matches the asset's
// current bytes) to the per-note media text used for FTS content.
func mergeSourceSearchTextTx(ctx context.Context, tx sqlite.DBTX, noteIDs []string, into map[string]string) error {
	const chunkSize = 200
	for start := 0; start < len(noteIDs); start += chunkSize {
		chunk := noteIDs[start:min(start+chunkSize, len(noteIDs))]
		placeholders := strings.Repeat("?,", len(chunk)-1) + "?"
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		err := func() error {
			rows, err := tx.QueryContext(ctx,
				`SELECT st.note_id, st.text FROM note_source_texts st
				WHERE st.text <> '' AND st.source_sha256 = COALESCE(`+currentAssetSHASQL+`, '') AND st.note_id IN (`+placeholders+`)`, args...)
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var noteID, text string
				if err := rows.Scan(&noteID, &text); err != nil {
					return err
				}
				if existing := into[noteID]; existing != "" {
					text = existing + "\n" + text
				}
				into[noteID] = text
			}
			return rows.Err()
		}()
		if err != nil {
			return err
		}
	}
	return nil
}
