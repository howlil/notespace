package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"html"
	"log/slog"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/domain/legacynote"
)

// convertNotesToBlockDocV2Tx runs inside the 0045 migration transaction. It
// converts every Markdown (or retired rich) Note document into Canonical Block
// Document JSON v2, archives the original Markdown in
// canvas_note_markdown_legacy_documents, verifies zero non-v2 notes remain and
// no authored alphanumeric text was lost, and rebuilds note_references and
// journal_entries.
func convertNotesToBlockDocV2Tx(ctx context.Context, tx *sql.Tx) error {
	type pendingNote struct {
		id       string
		document string
	}

	rows, err := tx.QueryContext(ctx, `SELECT id,document_state FROM canvas_notes ORDER BY id`)
	if err != nil {
		return err
	}
	var total int
	var pending []pendingNote
	for rows.Next() {
		var id, document string
		if err := rows.Scan(&id, &document); err != nil {
			_ = rows.Close()
			return err
		}
		total++
		raw := json.RawMessage(document)
		if domain.IsDocV2(raw) {
			if _, err := domain.ParseDocument(raw); err != nil {
				_ = rows.Close()
				return fmt.Errorf("note %s has an invalid Doc JSON v2 document: %w", id, err)
			}
			continue
		}
		if _, err := domain.ParseLegacyMarkdownDocument(raw); err == nil {
			pending = append(pending, pendingNote{id: id, document: document})
			continue
		}
		if legacynote.IsLegacy(raw) {
			pending = append(pending, pendingNote{id: id, document: document})
			continue
		}
		_ = rows.Close()
		return fmt.Errorf("note %s has an unrecognised document format", id)
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}

	// Suspend the asset reconciliation update trigger while rewriting canvas_notes so
	// migration 0045 never sweeps unrelated pre-existing workspace_assets rows.
	var savedUpdateTriggerSQL sql.NullString
	if len(pending) > 0 {
		err := tx.QueryRowContext(ctx,
			`SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='canvas_note_assets_reconcile_after_note_update'`,
		).Scan(&savedUpdateTriggerSQL)
		if err != nil && err != sql.ErrNoRows {
			return err
		}
		if savedUpdateTriggerSQL.Valid && savedUpdateTriggerSQL.String != "" {
			if _, err := tx.ExecContext(ctx, `DROP TRIGGER canvas_note_assets_reconcile_after_note_update`); err != nil {
				return err
			}
		}
	}

	migratedAt := time.Now().UTC().Format(time.RFC3339Nano)
	for _, note := range pending {
		raw := json.RawMessage(note.document)
		beforeSummary := domain.SummarizeDocument(raw)
		beforeText := html.UnescapeString(beforeSummary.PlainText)

		converted, _, err := domain.UpgradeDocumentToV2(raw)
		if err != nil {
			return fmt.Errorf("note %s cannot be converted to Block Document JSON v2: %w", note.id, err)
		}
		if _, err := domain.ParseDocument(converted); err != nil {
			return fmt.Errorf("note %s converted to an invalid Block Document JSON v2: %w", note.id, err)
		}
		afterText := domain.AuthoredTextV2(converted)
		if !domain.PreservesAuthoredAlnum(beforeText, afterText) {
			return fmt.Errorf("note %s conversion would drop authored content", note.id)
		}

		if _, err := tx.ExecContext(ctx,
			`INSERT OR REPLACE INTO canvas_note_markdown_legacy_documents(note_id,document_state,migrated_at) VALUES (?,?,?)`,
			note.id, note.document, migratedAt,
		); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE canvas_notes SET document_state=?,revision=revision+1 WHERE id=?`,
			string(converted), note.id,
		); err != nil {
			return err
		}
	}

	if savedUpdateTriggerSQL.Valid && savedUpdateTriggerSQL.String != "" {
		if _, err := tx.ExecContext(ctx, savedUpdateTriggerSQL.String); err != nil {
			return err
		}
	}

	var remaining, after, snapshots int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM canvas_notes WHERE COALESCE(json_extract(document_state,'$.type'),'')<>'doc' OR COALESCE(json_extract(document_state,'$.version'),0)<>2`,
	).Scan(&remaining); err != nil {
		return err
	}
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM canvas_notes`).Scan(&after); err != nil {
		return err
	}
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM canvas_note_markdown_legacy_documents`).Scan(&snapshots); err != nil {
		return err
	}
	if remaining != 0 || after != total || snapshots < len(pending) {
		return fmt.Errorf("Block Document v2 conversion verification failed: %d non-v2, %d/%d Notes kept, %d/%d originals saved", remaining, after, total, snapshots, len(pending))
	}

	if err := rebuildAllNoteReferencesTx(ctx, tx); err != nil {
		return fmt.Errorf("rebuild note_references after v2 migration: %w", err)
	}
	if err := syncAllJournalEntriesTx(ctx, tx); err != nil {
		return fmt.Errorf("rebuild journal_entries after v2 migration: %w", err)
	}

	if len(pending) > 0 {
		slog.Info("Markdown Notes converted to Block Document JSON v2", "converted", len(pending), "total", total)
	}
	return nil
}
