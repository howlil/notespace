package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

func syncNoteJournalEntryTx(ctx context.Context, tx sqlite.DBTX, noteID, kind string, doc json.RawMessage) error {
	if kind != domain.NoteKindJournal {
		_, err := tx.ExecContext(ctx, `DELETE FROM journal_entries WHERE note_id=?`, noteID)
		return err
	}
	dateStr, ok := domain.ExtractJournalDateFromDocument(doc)
	if !ok {
		_, err := tx.ExecContext(ctx, `DELETE FROM journal_entries WHERE note_id=?`, noteID)
		return err
	}

	var existingOwner string
	err := tx.QueryRowContext(ctx, `
		SELECT je.note_id
		FROM journal_entries je
		INNER JOIN canvas_notes cn ON cn.id = je.note_id
		WHERE je.journal_date=? AND cn.deleted_at IS NULL
	`, dateStr).Scan(&existingOwner)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err == nil && existingOwner != noteID {
		// Keep the existing active owner for this date.
		return nil
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM journal_entries WHERE note_id=? OR journal_date=?`, noteID, dateStr); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO journal_entries(journal_date,note_id) VALUES (?,?)`, dateStr, noteID)
	return err
}

func syncAllJournalEntriesTx(ctx context.Context, tx sqlite.DBTX) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM journal_entries`); err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT id, document_state
		FROM canvas_notes
		WHERE kind=? AND deleted_at IS NULL
		ORDER BY created_at ASC, id ASC
	`, domain.NoteKindJournal)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()

	type pair struct {
		id  string
		doc json.RawMessage
	}
	var items []pair
	for rows.Next() {
		var id, docStr string
		if err := rows.Scan(&id, &docStr); err != nil {
			return err
		}
		items = append(items, pair{id: id, doc: json.RawMessage(docStr)})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, item := range items {
		if err := syncNoteJournalEntryTx(ctx, tx, item.id, domain.NoteKindJournal, item.doc); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) GetJournalOverview(ctx context.Context) (domain.JournalOverview, error) {
	overview := domain.JournalOverview{
		Entries:  []domain.JournalDayEntry{},
		DueTodos: []domain.JournalDueTodo{},
	}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT n.id, n.document_state, n.updated_at, je.journal_date
			FROM journal_entries je
			INNER JOIN canvas_notes n ON n.id = je.note_id
			WHERE n.kind=? AND n.deleted_at IS NULL
			ORDER BY je.journal_date DESC, n.id ASC
		`, domain.NoteKindJournal)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()

		journalNoteDates := make(map[string]string)

		for rows.Next() {
			var noteID, docStr, updatedAt, dateStr string
			if err := rows.Scan(&noteID, &docStr, &updatedAt, &dateStr); err != nil {
				return err
			}
			if !domain.ValidJournalDate(dateStr) {
				continue
			}
			doc := json.RawMessage(docStr)
			journalNoteDates[noteID] = dateStr
			overview.Entries = append(overview.Entries, domain.JournalDayEntry{
				Date:      dateStr,
				NoteID:    noteID,
				IsEmpty:   domain.IsJournalBodyEmpty(doc, dateStr),
				UpdatedAt: updatedAt,
			})
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}

		sort.Slice(overview.Entries, func(i, j int) bool {
			return overview.Entries[i].Date > overview.Entries[j].Date
		})

		todoRows, err := tx.QueryContext(ctx, `
			SELECT id, document_state
			FROM canvas_notes
			WHERE deleted_at IS NULL AND (instr(document_state, '"taskItem"') > 0 OR instr(document_state, '- [ ]') > 0)
			ORDER BY updated_at DESC, id ASC
		`)
		if err != nil {
			return err
		}
		defer func() { _ = todoRows.Close() }()
		for todoRows.Next() {
			var noteID, docStr string
			if err := todoRows.Scan(&noteID, &docStr); err != nil {
				return err
			}
			doc := json.RawMessage(docStr)
			label := domain.SummarizeDocument(doc).Label
			if label == "" {
				label = "Untitled card"
			}
			todos := domain.ExtractDueTodosFromDocument(noteID, label, doc, journalNoteDates)
			overview.DueTodos = append(overview.DueTodos, todos...)
		}
		return todoRows.Err()
	})
	return overview, err
}

func (s *Store) EnsureJournalNote(ctx context.Context, dateStr string) (domain.Note, error) {
	dateStr = strings.TrimSpace(dateStr)
	if !domain.ValidJournalDate(dateStr) {
		return domain.Note{}, domain.ErrNoteInvalid
	}

	var out domain.Note
	err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
		var existingID string
		err := tx.QueryRowContext(ctx, `
			SELECT je.note_id
			FROM journal_entries je
			INNER JOIN canvas_notes cn ON cn.id = je.note_id
			WHERE je.journal_date=? AND cn.deleted_at IS NULL
		`, dateStr).Scan(&existingID)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err == nil {
			note, getErr := getNoteTx(ctx, tx, existingID)
			if getErr != nil {
				return getErr
			}
			out = note
			return nil
		}

		// Fallback: check existing active journal notes that predate migration 0042.
		rows, err := tx.QueryContext(ctx, `
			SELECT id, document_state
			FROM canvas_notes
			WHERE kind=? AND deleted_at IS NULL
			ORDER BY created_at ASC, id ASC
		`, domain.NoteKindJournal)
		if err != nil {
			return err
		}
		var matchedID string
		for rows.Next() {
			var id, docStr string
			if err := rows.Scan(&id, &docStr); err != nil {
				_ = rows.Close()
				return err
			}
			if parsedDate, ok := domain.ExtractJournalDateFromDocument(json.RawMessage(docStr)); ok && parsedDate == dateStr {
				matchedID = id
				break
			}
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if matchedID != "" {
			if _, err := tx.ExecContext(ctx, `DELETE FROM journal_entries WHERE journal_date=? OR note_id=?`, dateStr, matchedID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO journal_entries(journal_date,note_id) VALUES (?,?)`, dateStr, matchedID); err != nil {
				return err
			}
			note, getErr := getNoteTx(ctx, tx, matchedID)
			if getErr != nil {
				return getErr
			}
			out = note
			return nil
		}

		// Create new canonical journal note for this date in Block Document JSON v2.
		docBytes := domain.JournalDocV2(dateStr)
		now := sqlite.NowUTC()
		canonical := domain.Note{
			ID:            rand.Text(),
			SchemaVersion: domain.NoteSchemaVersion,
			Kind:          domain.NoteKindJournal,
			Revision:      1,
			Document:      docBytes,
			CreatedAt:     now,
			UpdatedAt:     now,
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO canvas_notes(id,schema_version,kind,document_state,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
			canonical.ID, canonical.SchemaVersion, canonical.Kind, string(canonical.Document), canonical.Revision, canonical.CreatedAt, canonical.UpdatedAt,
		); err != nil {
			return normalizeNoteWriteError(err)
		}
		if err := syncNoteReferencesTx(ctx, tx, canonical.ID, canonical.Document); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM journal_entries WHERE journal_date=?`, dateStr); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO journal_entries(journal_date,note_id) VALUES (?,?)`, dateStr, canonical.ID); err != nil {
			return err
		}
		out = canonical
		return nil
	})
	return out, err
}
