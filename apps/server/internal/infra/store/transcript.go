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

func (s *Store) GetNoteTranscript(ctx context.Context, noteID string) (domain.NoteTranscript, error) {
	noteID = strings.TrimSpace(noteID)
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) {
		return domain.NoteTranscript{}, domain.ErrNoteInvalid
	}
	var out domain.NoteTranscript
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		if _, err := getNoteTx(ctx, tx, noteID); err != nil {
			return err
		}
		var segmentsJSON string
		err := tx.QueryRowContext(ctx,
			`SELECT note_id,status,source,language,segments_json,error_message,updated_at FROM note_transcripts WHERE note_id=?`,
			noteID,
		).Scan(&out.NoteID, &out.Status, &out.Source, &out.Language, &segmentsJSON, &out.ErrorMessage, &out.UpdatedAt)
		if errors.Is(err, sql.ErrNoRows) {
			out = domain.NoteTranscript{
				NoteID:   noteID,
				Status:   domain.TranscriptStatusIdle,
				Source:   domain.TranscriptSourceManual,
				Segments: []domain.TranscriptSegment{},
			}
			return nil
		}
		if err != nil {
			return err
		}
		if segmentsJSON != "" {
			if err := json.Unmarshal([]byte(segmentsJSON), &out.Segments); err != nil {
				out.Segments = []domain.TranscriptSegment{}
			}
		}
		if out.Segments == nil {
			out.Segments = []domain.TranscriptSegment{}
		}
		return nil
	})
	return out, err
}

func (s *Store) PutNoteTranscript(ctx context.Context, noteID string, tr domain.NoteTranscript) (domain.NoteTranscript, error) {
	noteID = strings.TrimSpace(noteID)
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) {
		return domain.NoteTranscript{}, domain.ErrNoteInvalid
	}
	status := strings.TrimSpace(tr.Status)
	if status == "" {
		status = domain.TranscriptStatusReady
	}
	if !domain.ValidTranscriptStatus(status) {
		return domain.NoteTranscript{}, domain.ErrNoteInvalid
	}
	source := strings.TrimSpace(tr.Source)
	if source == "" {
		source = domain.TranscriptSourceManual
	}
	if !domain.ValidTranscriptSourceKind(source) {
		return domain.NoteTranscript{}, domain.ErrNoteInvalid
	}
	segments, err := domain.ValidateTranscriptSegments(tr.Segments)
	if err != nil {
		return domain.NoteTranscript{}, err
	}
	encoded, err := json.Marshal(segments)
	if err != nil {
		return domain.NoteTranscript{}, domain.ErrNoteInvalid
	}
	now := sqlite.NowUTC()
	out := domain.NoteTranscript{
		NoteID:       noteID,
		Status:       status,
		Source:       source,
		Language:     strings.TrimSpace(tr.Language),
		Segments:     segments,
		ErrorMessage: strings.TrimSpace(tr.ErrorMessage),
		UpdatedAt:    now,
	}
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		note, err := getNoteTx(ctx, tx, noteID)
		if err != nil {
			return err
		}
		if note.DeletedAt != "" {
			return domain.ErrNoteTrashed
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO note_transcripts(note_id,status,source,language,segments_json,error_message,updated_at)
			VALUES (?,?,?,?,?,?,?)
			ON CONFLICT(note_id) DO UPDATE SET
				status=excluded.status,
				source=excluded.source,
				language=excluded.language,
				segments_json=excluded.segments_json,
				error_message=excluded.error_message,
				updated_at=excluded.updated_at`,
			out.NoteID, out.Status, out.Source, out.Language, string(encoded), out.ErrorMessage, out.UpdatedAt,
		)
		return err
	})
	if err == nil {
		s.enqueueKnowledgeIngest(noteID)
	}
	return out, err
}

func (s *Store) ListHighlightsOverview(ctx context.Context, sourceNoteIDFilter string) (domain.HighlightsOverview, error) {
	sourceNoteIDFilter = strings.TrimSpace(sourceNoteIDFilter)
	if sourceNoteIDFilter != "" && !domain.ValidID(sourceNoteIDFilter, domain.MaxNoteIDLength) {
		return domain.HighlightsOverview{}, domain.ErrNoteInvalid
	}
	out := domain.HighlightsOverview{
		Sources:    []domain.HighlightSourceSummary{},
		Highlights: []domain.NoteHighlight{},
	}
	trashedSources := map[string]bool{}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		srcRows, err := tx.QueryContext(ctx, `
			SELECT sn.id, sn.kind, sn.document_state, sn.updated_at, COUNT(nh.id) AS cnt, sn.deleted_at IS NOT NULL
			FROM note_highlights nh
			INNER JOIN canvas_notes sn ON sn.id = nh.source_note_id
			INNER JOIN canvas_notes hn ON hn.id = nh.highlight_note_id AND hn.deleted_at IS NULL
			GROUP BY sn.id
			ORDER BY sn.updated_at DESC, sn.id ASC`)
		if err != nil {
			return err
		}
		defer func() { _ = srcRows.Close() }()
		for srcRows.Next() {
			var srcID, srcKind, docState, updatedAt string
			var count int
			var trashed bool
			if err := srcRows.Scan(&srcID, &srcKind, &docState, &updatedAt, &count, &trashed); err != nil {
				return err
			}
			state := ""
			if trashed {
				state = "trashed"
				trashedSources[srcID] = true
			}
			summary := domain.SummarizeDocument(json.RawMessage(docState))
			label := strings.TrimSpace(summary.Label)
			if label == "" {
				label = "Untitled Source"
			}
			mediaType := inferSourceMediaTypeFromMarkdown(docState)
			out.Sources = append(out.Sources, domain.HighlightSourceSummary{
				SourceNoteID:   srcID,
				SourceKind:     srcKind,
				Label:          label,
				MediaType:      mediaType,
				HighlightCount: count,
				UpdatedAt:      updatedAt,
				State:          state,
			})
		}
		if err := srcRows.Err(); err != nil {
			return err
		}
		if err := srcRows.Close(); err != nil {
			return err
		}

		query := `
			SELECT nh.id, nh.source_note_id, nh.highlight_note_id, nh.kind, nh.color, nh.page, nh.rects_json, nh.timestamp_seconds, nh.quote, nh.crop_asset_src, nh.source_asset_id, nh.source_sha256, nh.quote_prefix, nh.quote_suffix, (SELECT a.blob_sha256 FROM workspace_assets a WHERE a.id=nh.source_asset_id ORDER BY a.staged ASC, a.created_at ASC LIMIT 1), nh.created_at, hn.document_state
			FROM note_highlights nh
			INNER JOIN canvas_notes sn ON sn.id = nh.source_note_id
			INNER JOIN canvas_notes hn ON hn.id = nh.highlight_note_id AND hn.deleted_at IS NULL`
		var args []any
		if sourceNoteIDFilter != "" {
			query += ` WHERE nh.source_note_id = ?`
			args = append(args, sourceNoteIDFilter)
		}
		query += ` ORDER BY nh.created_at DESC, nh.id ASC`

		hlRows, err := tx.QueryContext(ctx, query, args...)
		if err != nil {
			return err
		}
		defer func() { _ = hlRows.Close() }()
		for hlRows.Next() {
			item, err := scanNoteHighlightRow(hlRows)
			if err != nil {
				return err
			}
			if trashedSources[item.SourceNoteID] {
				item.SourceState = "trashed"
			}
			out.Highlights = append(out.Highlights, item)
		}
		if err := hlRows.Err(); err != nil {
			return err
		}
		if err := hlRows.Close(); err != nil {
			return err
		}
		if sourceNoteIDFilter != "" {
			return nil
		}
		return appendOrphanHighlightCards(ctx, tx, &out)
	})
	return out, err
}

// appendOrphanHighlightCards lists live highlight cards whose anchor row is gone because their
// source was permanently deleted. They keep excerpt + annotation and stay placeable, but have no
// source to open or recolor. Derived on read; nothing is stored.
func appendOrphanHighlightCards(ctx context.Context, tx *sql.Tx, out *domain.HighlightsOverview) error {
	rows, err := tx.QueryContext(ctx, `
		SELECT n.id, n.document_state, n.created_at
		FROM canvas_notes n
		WHERE n.kind = ? AND n.deleted_at IS NULL
		  AND NOT EXISTS (SELECT 1 FROM note_highlights nh WHERE nh.highlight_note_id = n.id)
		ORDER BY n.created_at DESC, n.id ASC`, domain.NoteKindHighlight)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	count := 0
	latest := ""
	for rows.Next() {
		var id, docState, createdAt string
		if err := rows.Scan(&id, &docState, &createdAt); err != nil {
			return err
		}
		summary := domain.SummarizeDocument(json.RawMessage(docState))
		out.Highlights = append(out.Highlights, domain.NoteHighlight{
			ID:              id,
			HighlightNoteID: id,
			Kind:            "text",
			Color:           "yellow",
			Rects:           []domain.NoteHighlightRect{},
			Label:           summary.Label,
			Excerpt:         summary.Excerpt,
			CreatedAt:       createdAt,
			SourceState:     "missing",
		})
		count++
		if latest == "" {
			latest = createdAt
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if count > 0 {
		out.Sources = append(out.Sources, domain.HighlightSourceSummary{
			Label:          "Unavailable source",
			SourceKind:     "",
			MediaType:      "source",
			HighlightCount: count,
			UpdatedAt:      latest,
			State:          "missing",
		})
	}
	return nil
}

func inferSourceMediaTypeFromMarkdown(docState string) string {
	lower := strings.ToLower(docState)
	switch {
	case strings.Contains(lower, `"mediatype":"pdf"`) || strings.Contains(lower, "[pdf:"):
		return "pdf"
	case strings.Contains(lower, "youtube.com") || strings.Contains(lower, "youtu.be"):
		return "youtube"
	case strings.Contains(lower, `"mediatype":"video"`) || strings.Contains(lower, "[video:"):
		return "video"
	case strings.Contains(lower, `"mediatype":"audio"`) || strings.Contains(lower, "[audio:"):
		return "audio"
	default:
		return "source"
	}
}

func snapshotNoteHighlightsTx(ctx context.Context, tx sqlite.DBTX) ([]domain.NoteHighlight, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT nh.id, nh.source_note_id, nh.highlight_note_id, nh.kind, nh.color, nh.page, nh.rects_json, nh.timestamp_seconds, nh.quote, nh.crop_asset_src, nh.source_asset_id, nh.source_sha256, nh.quote_prefix, nh.quote_suffix, (SELECT a.blob_sha256 FROM workspace_assets a WHERE a.id=nh.source_asset_id ORDER BY a.staged ASC, a.created_at ASC LIMIT 1), nh.created_at, hn.document_state
		FROM note_highlights nh
		INNER JOIN canvas_notes hn ON hn.id = nh.highlight_note_id
		ORDER BY nh.created_at ASC, nh.id ASC`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	items := []domain.NoteHighlight{}
	for rows.Next() {
		item, err := scanNoteHighlightRow(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func restoreNoteHighlightsTx(ctx context.Context, tx sqlite.DBTX, items []domain.NoteHighlight) error {
	for _, item := range items {
		rects := item.Rects
		if rects == nil {
			rects = []domain.NoteHighlightRect{}
		}
		rectsBytes, err := json.Marshal(rects)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO note_highlights(id,source_note_id,highlight_note_id,kind,color,page,rects_json,timestamp_seconds,quote,crop_asset_src,source_asset_id,source_sha256,quote_prefix,quote_suffix,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			item.ID, item.SourceNoteID, item.HighlightNoteID, item.Kind, item.Color, item.Page, string(rectsBytes), item.TimestampSeconds, item.Quote, item.CropAssetSrc, item.SourceAssetID, item.SourceSHA256, item.QuotePrefix, item.QuoteSuffix, item.CreatedAt,
		); err != nil {
			return err
		}
	}
	return nil
}

func snapshotNoteTranscriptsTx(ctx context.Context, tx sqlite.DBTX) ([]domain.NoteTranscript, error) {
	rows, err := tx.QueryContext(ctx, `SELECT note_id,status,source,language,segments_json,error_message,updated_at FROM note_transcripts ORDER BY note_id ASC`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	items := []domain.NoteTranscript{}
	for rows.Next() {
		var tr domain.NoteTranscript
		var segJSON string
		if err := rows.Scan(&tr.NoteID, &tr.Status, &tr.Source, &tr.Language, &segJSON, &tr.ErrorMessage, &tr.UpdatedAt); err != nil {
			return nil, err
		}
		if segJSON != "" {
			if err := json.Unmarshal([]byte(segJSON), &tr.Segments); err != nil {
				tr.Segments = []domain.TranscriptSegment{}
			}
		}
		if tr.Segments == nil {
			tr.Segments = []domain.TranscriptSegment{}
		}
		items = append(items, tr)
	}
	return items, rows.Err()
}

func restoreNoteTranscriptsTx(ctx context.Context, tx sqlite.DBTX, items []domain.NoteTranscript) error {
	for _, tr := range items {
		segs := tr.Segments
		if segs == nil {
			segs = []domain.TranscriptSegment{}
		}
		encoded, err := json.Marshal(segs)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO note_transcripts(note_id,status,source,language,segments_json,error_message,updated_at) VALUES (?,?,?,?,?,?,?)`,
			tr.NoteID, tr.Status, tr.Source, tr.Language, string(encoded), tr.ErrorMessage, tr.UpdatedAt,
		); err != nil {
			return err
		}
	}
	return nil
}
