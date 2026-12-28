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
	return s.GetJournalOverviewWithOptions(ctx, true)
}

func (s *Store) GetJournalOverviewWithOptions(ctx context.Context, includeTodos bool) (domain.JournalOverview, error) {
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

		if !includeTodos {
			return nil
		}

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

func loadJournalNotesByDatesTx(ctx context.Context, q sqlite.DBTX, dates []string) (map[string]domain.Note, error) {
	found := make(map[string]domain.Note, len(dates))
	if len(dates) == 0 {
		return found, nil
	}
	placeholders := strings.Repeat("?,", len(dates)-1) + "?"
	args := make([]any, len(dates))
	for i, d := range dates {
		args[i] = d
	}
	rows, err := q.QueryContext(ctx, `
		SELECT je.journal_date, n.id, n.schema_version, n.kind, n.document_state, n.revision, n.created_at, n.updated_at, n.deleted_at
		FROM journal_entries je
		INNER JOIN canvas_notes n ON n.id = je.note_id
		WHERE je.journal_date IN (`+placeholders+`) AND n.deleted_at IS NULL
	`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var dateStr string
		var value domain.Note
		var docStr string
		var deletedAt sql.NullString
		if err := rows.Scan(&dateStr, &value.ID, &value.SchemaVersion, &value.Kind, &docStr, &value.Revision, &value.CreatedAt, &value.UpdatedAt, &deletedAt); err != nil {
			return nil, err
		}
		value.Kind = domain.NormalizeNoteKind(value.Kind)
		value.Document = json.RawMessage(docStr)
		if deletedAt.Valid {
			value.DeletedAt = deletedAt.String
		}
		found[dateStr] = value
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return found, nil
}

func insertJournalNoteTx(ctx context.Context, tx sqlite.DBTX, dateStr, now string) (domain.Note, error) {
	canonical := domain.Note{
		ID:            rand.Text(),
		SchemaVersion: domain.NoteSchemaVersion,
		Kind:          domain.NoteKindJournal,
		Revision:      1,
		Document:      domain.JournalDocV2(dateStr),
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO canvas_notes(id,schema_version,kind,document_state,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
		canonical.ID, canonical.SchemaVersion, canonical.Kind, string(canonical.Document), canonical.Revision, canonical.CreatedAt, canonical.UpdatedAt,
	); err != nil {
		return domain.Note{}, normalizeNoteWriteError(err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM journal_entries WHERE journal_date=?`, dateStr); err != nil {
		return domain.Note{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO journal_entries(journal_date,note_id) VALUES (?,?)`, dateStr, canonical.ID); err != nil {
		return domain.Note{}, err
	}
	return canonical, nil
}

func (s *Store) EnsureJournalNote(ctx context.Context, dateStr string) (domain.Note, error) {
	notes, err := s.EnsureJournalNotesBatch(ctx, []string{dateStr})
	if err != nil {
		return domain.Note{}, err
	}
	if len(notes) == 0 {
		return domain.Note{}, domain.ErrNoteInvalid
	}
	return notes[0], nil
}

// EnsureJournalNotesBatch ensures canonical journal notes exist for all requested dates
// using a lock-free read-pool fast path when all exist and at most one serialized write
// transaction for all missing dates combined.
func (s *Store) EnsureJournalNotesBatch(ctx context.Context, rawDates []string) ([]domain.Note, error) {
	if len(rawDates) == 0 || len(rawDates) > domain.MaxJournalBatchDates {
		return nil, domain.ErrNoteInvalid
	}
	ordered := make([]string, 0, len(rawDates))
	unique := make([]string, 0, len(rawDates))
	seen := make(map[string]bool, len(rawDates))
	for _, raw := range rawDates {
		d := strings.TrimSpace(raw)
		if !domain.ValidJournalDate(d) {
			return nil, domain.ErrNoteInvalid
		}
		ordered = append(ordered, d)
		if !seen[d] {
			seen[d] = true
			unique = append(unique, d)
		}
	}

	// Fast path: check all dates on the concurrent read-only pool without acquiring the writer lock.
	var byDate map[string]domain.Note
	if err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		var loadErr error
		byDate, loadErr = loadJournalNotesByDatesTx(ctx, tx, unique)
		return loadErr
	}); err != nil {
		return nil, err
	}

	missing := make([]string, 0, len(unique)-len(byDate))
	for _, d := range unique {
		if _, ok := byDate[d]; !ok {
			missing = append(missing, d)
		}
	}

	if len(missing) > 0 {
		err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
			// Re-check inside the serialized write tx to stay race-safe against concurrent callers.
			existingInTx, loadErr := loadJournalNotesByDatesTx(ctx, tx, missing)
			if loadErr != nil {
				return loadErr
			}
			for d, note := range existingInTx {
				byDate[d] = note
			}
			now := sqlite.NowUTC()
			for _, d := range missing {
				if _, ok := byDate[d]; ok {
					continue
				}
				created, createErr := insertJournalNoteTx(ctx, tx, d, now)
				if createErr != nil {
					return createErr
				}
				byDate[d] = created
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
	}

	out := make([]domain.Note, len(ordered))
	for i, d := range ordered {
		out[i] = byDate[d]
	}
	return out, nil
}
