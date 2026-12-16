package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

func (s *Store) ListTags(ctx context.Context) ([]domain.Tag, error) {
	tags := []domain.Tag{}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,parent_id,name,normalized_key,default_template_id,created_at,updated_at FROM tags ORDER BY normalized_key ASC, id ASC`)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			tag, err := scanTagRow(rows)
			if err != nil {
				return err
			}
			tags = append(tags, tag)
		}
		return rows.Err()
	})
	return tags, err
}

func normalizeOptionalTemplateID(raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*raw)
	if trimmed == "" {
		return nil, nil
	}
	if len(trimmed) > domain.MaxNoteIDLength || strings.ContainsRune(trimmed, 0) {
		return nil, domain.ErrTagInvalid
	}
	return &trimmed, nil
}

func normalizeTagParentID(parentID *string) (*string, error) {
	if parentID == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*parentID)
	if trimmed == "" {
		return nil, nil
	}
	if !domain.ValidID(trimmed, domain.MaxIDLength) {
		return nil, domain.ErrTagInvalid
	}
	return &trimmed, nil
}

// CreateTag creates a tag or returns the existing tag when normalized_key matches.
func (s *Store) CreateTag(ctx context.Context, name string, parentID ...*string) (domain.Tag, error) {
	trimmed, key, err := domain.ValidateTagName(name)
	if err != nil {
		return domain.Tag{}, err
	}
	var rawParent *string
	if len(parentID) > 0 {
		rawParent = parentID[0]
	}
	normalizedParent, err := normalizeTagParentID(rawParent)
	if err != nil {
		return domain.Tag{}, err
	}
	var out domain.Tag
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		existing, err := getTagByKeyTx(ctx, tx, key)
		if err == nil {
			out = existing
			return nil
		}
		if !errors.Is(err, domain.ErrTagNotFound) {
			return err
		}
		var parentArg any
		if normalizedParent != nil {
			if _, err := getTagTx(ctx, tx, *normalizedParent); err != nil {
				return err
			}
			parentArg = *normalizedParent
		}
		now := sqlite.NowUTC()
		created := domain.Tag{
			ID:            rand.Text(),
			ParentID:      normalizedParent,
			Name:          trimmed,
			NormalizedKey: key,
			CreatedAt:     now,
			UpdatedAt:     now,
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO tags(id,parent_id,name,normalized_key,created_at,updated_at) VALUES (?,?,?,?,?,?)`,
			created.ID, parentArg, created.Name, created.NormalizedKey, created.CreatedAt, created.UpdatedAt,
		); err != nil {
			if sqlite.IsConstraintError(err) {
				if replay, lookupErr := getTagByKeyTx(ctx, tx, key); lookupErr == nil {
					out = replay
					return nil
				}
				return domain.ErrTagConflict
			}
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT OR IGNORE INTO tag_views(id,tag_id,name,kind,group_by_property_id,filter_json,sort_json,hidden_columns_json,card_order_json,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
			"default-"+created.ID, created.ID, "Table", "table", "", `{"conjunction":"and","rules":[]}`, `[]`, `[]`, `{}`, 0, created.CreatedAt, created.UpdatedAt,
		); err != nil {
			return err
		}
		out = created
		return nil
	})
	return out, err
}

func (s *Store) RenameTag(ctx context.Context, id, name string) (domain.Tag, error) {
	return s.UpdateTag(ctx, id, domain.UpdateTagRequest{Name: &name})
}

func (s *Store) UpdateTag(ctx context.Context, id string, req domain.UpdateTagRequest) (domain.Tag, error) {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxIDLength) {
		return domain.Tag{}, domain.ErrTagInvalid
	}
	if req.Name == nil && !req.ParentID.Set && !req.DefaultTemplateID.Set {
		return domain.Tag{}, domain.ErrTagInvalid
	}
	var newName, newKey string
	if req.Name != nil {
		var err error
		newName, newKey, err = domain.ValidateTagName(*req.Name)
		if err != nil {
			return domain.Tag{}, err
		}
	}
	var newParent *string
	if req.ParentID.Set {
		var err error
		newParent, err = normalizeTagParentID(req.ParentID.Value)
		if err != nil {
			return domain.Tag{}, err
		}
	}
	var newTemplate *string
	if req.DefaultTemplateID.Set {
		var err error
		newTemplate, err = normalizeOptionalTemplateID(req.DefaultTemplateID.Value)
		if err != nil {
			return domain.Tag{}, err
		}
	}

	var out domain.Tag
	err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
		current, err := getTagTx(ctx, tx, id)
		if err != nil {
			return err
		}
		targetName := current.Name
		targetKey := current.NormalizedKey
		if req.Name != nil {
			existing, err := getTagByKeyTx(ctx, tx, newKey)
			if err == nil && existing.ID != id {
				return domain.ErrTagConflict
			}
			if err != nil && !errors.Is(err, domain.ErrTagNotFound) {
				return err
			}
			targetName = newName
			targetKey = newKey
		}
		targetParent := current.ParentID
		if req.ParentID.Set {
			if newParent != nil {
				if *newParent == id {
					return domain.ErrTagCycle
				}
				if _, err := getTagTx(ctx, tx, *newParent); err != nil {
					return err
				}
				isCycle, err := isTagAncestorOfTx(ctx, tx, id, *newParent)
				if err != nil {
					return err
				}
				if isCycle {
					return domain.ErrTagCycle
				}
			}
			targetParent = newParent
		}
		targetTemplate := current.DefaultTemplateID
		if req.DefaultTemplateID.Set {
			targetTemplate = newTemplate
		}
		var parentArg any
		if targetParent != nil {
			parentArg = *targetParent
		}
		var templateArg any
		if targetTemplate != nil {
			templateArg = *targetTemplate
		}
		now := sqlite.NowUTC()
		updated, err := scanTagRow(tx.QueryRowContext(ctx,
			`UPDATE tags SET name=?,normalized_key=?,parent_id=?,default_template_id=?,updated_at=? WHERE id=? RETURNING id,parent_id,name,normalized_key,default_template_id,created_at,updated_at`,
			targetName, targetKey, parentArg, templateArg, now, id,
		))
		if errors.Is(err, domain.ErrTagNotFound) {
			return domain.ErrTagNotFound
		}
		if sqlite.IsConstraintError(err) {
			return domain.ErrTagConflict
		}
		if err != nil {
			return err
		}
		out = updated
		return nil
	})
	return out, err
}

func (s *Store) DeleteTag(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxIDLength) {
		return domain.ErrTagInvalid
	}
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `DELETE FROM tags WHERE id=?`, id)
		if err != nil {
			return err
		}
		count, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if count == 0 {
			return domain.ErrTagNotFound
		}
		return nil
	})
}

func (s *Store) AssignNoteTag(ctx context.Context, noteID, tagID string) error {
	noteID = strings.TrimSpace(noteID)
	tagID = strings.TrimSpace(tagID)
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) {
		return domain.ErrNoteInvalid
	}
	if !domain.ValidID(tagID, domain.MaxIDLength) {
		return domain.ErrTagInvalid
	}
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
		note, err := getNoteTx(ctx, tx, noteID)
		if err != nil {
			return err
		}
		if note.DeletedAt != "" {
			return domain.ErrNoteTrashed
		}
		if _, err := getTagTx(ctx, tx, tagID); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx,
			`INSERT OR IGNORE INTO note_tags(note_id,tag_id,created_at) VALUES (?,?,?)`,
			noteID, tagID, sqlite.NowUTC(),
		)
		return err
	})
}

func (s *Store) RemoveNoteTag(ctx context.Context, noteID, tagID string) error {
	noteID = strings.TrimSpace(noteID)
	tagID = strings.TrimSpace(tagID)
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) {
		return domain.ErrNoteInvalid
	}
	if !domain.ValidID(tagID, domain.MaxIDLength) {
		return domain.ErrTagInvalid
	}
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := getNoteTx(ctx, tx, noteID); err != nil {
			return err
		}
		if _, err := getTagTx(ctx, tx, tagID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM note_tags WHERE note_id=? AND tag_id=?`, noteID, tagID)
		return err
	})
}

func (s *Store) BatchUpdateNoteTags(ctx context.Context, req domain.BatchNoteTagsRequest) error {
	noteIDs, ok := normalizeIDList(req.NoteIDs, domain.MaxNoteIDLength)
	if !ok || len(noteIDs) == 0 {
		return domain.ErrNoteInvalid
	}
	addTagIDs, ok := normalizeIDList(req.AddTagIDs, domain.MaxIDLength)
	if !ok {
		return domain.ErrTagInvalid
	}
	removeTagIDs, ok := normalizeIDList(req.RemoveTagIDs, domain.MaxIDLength)
	if !ok {
		return domain.ErrTagInvalid
	}
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
		for _, noteID := range noteIDs {
			note, err := getNoteTx(ctx, tx, noteID)
			if err != nil {
				return err
			}
			if note.DeletedAt != "" {
				return domain.ErrNoteTrashed
			}
		}
		for _, tagID := range addTagIDs {
			if _, err := getTagTx(ctx, tx, tagID); err != nil {
				return err
			}
		}
		for _, tagID := range removeTagIDs {
			if _, err := getTagTx(ctx, tx, tagID); err != nil {
				return err
			}
		}
		now := sqlite.NowUTC()
		for _, noteID := range noteIDs {
			for _, tagID := range removeTagIDs {
				if _, err := tx.ExecContext(ctx, `DELETE FROM note_tags WHERE note_id=? AND tag_id=?`, noteID, tagID); err != nil {
					return err
				}
			}
			for _, tagID := range addTagIDs {
				if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO note_tags(note_id,tag_id,created_at) VALUES (?,?,?)`, noteID, tagID, now); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

// --- internal tag SQL helpers ---

func normalizeIDList(values []string, maxLen int) ([]string, bool) {
	if len(values) == 0 {
		return nil, true
	}
	seen := make(map[string]bool, len(values))
	out := make([]string, 0, len(values))
	for _, raw := range values {
		id := strings.TrimSpace(raw)
		if !domain.ValidID(id, maxLen) {
			return nil, false
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out, true
}

func scanTagRow(row sqlite.Scanner) (domain.Tag, error) {
	var tag domain.Tag
	var parent sql.NullString
	var defaultTpl sql.NullString
	err := row.Scan(&tag.ID, &parent, &tag.Name, &tag.NormalizedKey, &defaultTpl, &tag.CreatedAt, &tag.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Tag{}, domain.ErrTagNotFound
	}
	if err != nil {
		return domain.Tag{}, err
	}
	if parent.Valid {
		val := parent.String
		tag.ParentID = &val
	}
	if defaultTpl.Valid && strings.TrimSpace(defaultTpl.String) != "" {
		val := defaultTpl.String
		tag.DefaultTemplateID = &val
	}
	return tag, nil
}

func getTagTx(ctx context.Context, db sqlite.DBTX, id string) (domain.Tag, error) {
	return scanTagRow(db.QueryRowContext(ctx, `SELECT id,parent_id,name,normalized_key,default_template_id,created_at,updated_at FROM tags WHERE id=?`, id))
}

func getTagByKeyTx(ctx context.Context, db sqlite.DBTX, key string) (domain.Tag, error) {
	return scanTagRow(db.QueryRowContext(ctx, `SELECT id,parent_id,name,normalized_key,default_template_id,created_at,updated_at FROM tags WHERE normalized_key=?`, key))
}

func isTagAncestorOfTx(ctx context.Context, tx sqlite.DBTX, ancestorID, candidateID string) (bool, error) {
	var found int
	err := tx.QueryRowContext(ctx, `
		WITH RECURSIVE ancestors(id, parent_id) AS (
			SELECT id, parent_id FROM tags WHERE id = ?
			UNION ALL
			SELECT t.id, t.parent_id FROM tags t INNER JOIN ancestors a ON t.id = a.parent_id
		)
		SELECT EXISTS(SELECT 1 FROM ancestors WHERE id = ?)
	`, candidateID, ancestorID).Scan(&found)
	return found != 0, err
}

func listTagDescendantIDsTx(ctx context.Context, tx sqlite.DBTX, rootTagID string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `
		WITH RECURSIVE tag_tree(id) AS (
			SELECT id FROM tags WHERE id = ?
			UNION ALL
			SELECT t.id FROM tags t INNER JOIN tag_tree tt ON t.parent_id = tt.id
		)
		SELECT id FROM tag_tree
	`, rootTagID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	ids := []string{}
	seen := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	return ids, rows.Err()
}

func loadTagsByNoteIDsTx(ctx context.Context, tx sqlite.DBTX, noteIDs []string) (map[string][]domain.Tag, error) {
	result := make(map[string][]domain.Tag, len(noteIDs))
	if len(noteIDs) == 0 {
		return result, nil
	}
	const chunkSize = 200
	for start := 0; start < len(noteIDs); start += chunkSize {
		end := min(start+chunkSize, len(noteIDs))
		chunk := noteIDs[start:end]
		placeholders := strings.Repeat("?,", len(chunk)-1) + "?"
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		if err := func() error {
			rows, err := tx.QueryContext(ctx, `
				SELECT nt.note_id, t.id, t.parent_id, t.name, t.normalized_key, t.default_template_id, t.created_at, t.updated_at
				FROM note_tags nt
				INNER JOIN tags t ON t.id = nt.tag_id
				WHERE nt.note_id IN (`+placeholders+`)
				ORDER BY t.normalized_key ASC, t.id ASC`, args...)
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var noteID string
				var tag domain.Tag
				var parent sql.NullString
				var defaultTpl sql.NullString
				if err := rows.Scan(&noteID, &tag.ID, &parent, &tag.Name, &tag.NormalizedKey, &defaultTpl, &tag.CreatedAt, &tag.UpdatedAt); err != nil {
					return err
				}
				if parent.Valid {
					val := parent.String
					tag.ParentID = &val
				}
				if defaultTpl.Valid && strings.TrimSpace(defaultTpl.String) != "" {
					val := defaultTpl.String
					tag.DefaultTemplateID = &val
				}
				result[noteID] = append(result[noteID], tag)
			}
			return rows.Err()
		}(); err != nil {
			return nil, err
		}
	}
	return result, nil
}

func snapshotTagsTx(ctx context.Context, tx sqlite.DBTX) ([]domain.Tag, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,parent_id,name,normalized_key,default_template_id,created_at,updated_at FROM tags ORDER BY normalized_key ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	tags := []domain.Tag{}
	for rows.Next() {
		tag, err := scanTagRow(rows)
		if err != nil {
			return nil, err
		}
		tags = append(tags, tag)
	}
	return tags, rows.Err()
}

func snapshotNoteTagsTx(ctx context.Context, tx sqlite.DBTX) ([]domain.NoteTag, error) {
	rows, err := tx.QueryContext(ctx, `SELECT note_id,tag_id,created_at FROM note_tags ORDER BY note_id ASC, tag_id ASC`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	items := []domain.NoteTag{}
	for rows.Next() {
		var nt domain.NoteTag
		if err := rows.Scan(&nt.NoteID, &nt.TagID, &nt.CreatedAt); err != nil {
			return nil, err
		}
		items = append(items, nt)
	}
	return items, rows.Err()
}

func orderTagsTopologically(tags []domain.Tag) ([]domain.Tag, error) {
	byID := make(map[string]domain.Tag, len(tags))
	for _, tag := range tags {
		byID[tag.ID] = tag
	}
	ordered := make([]domain.Tag, 0, len(tags))
	state := make(map[string]uint8, len(tags)) // 1 = visiting, 2 = visited
	var visit func(id string) error
	visit = func(id string) error {
		switch state[id] {
		case 2:
			return nil
		case 1:
			return domain.ErrBackupInvalid
		}
		state[id] = 1
		tag, ok := byID[id]
		if !ok {
			return domain.ErrBackupInvalid
		}
		if tag.ParentID != nil {
			if err := visit(*tag.ParentID); err != nil {
				return err
			}
		}
		state[id] = 2
		ordered = append(ordered, tag)
		return nil
	}
	for _, tag := range tags {
		if err := visit(tag.ID); err != nil {
			return nil, err
		}
	}
	return ordered, nil
}

func restoreTagsTx(ctx context.Context, tx sqlite.DBTX, tags []domain.Tag) error {
	ordered, err := orderTagsTopologically(tags)
	if err != nil {
		return err
	}
	for _, tag := range ordered {
		var parentArg any
		if tag.ParentID != nil {
			parentArg = *tag.ParentID
		}
		var templateArg any
		if tag.DefaultTemplateID != nil && strings.TrimSpace(*tag.DefaultTemplateID) != "" {
			templateArg = strings.TrimSpace(*tag.DefaultTemplateID)
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO tags(id,parent_id,name,normalized_key,default_template_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
			tag.ID, parentArg, tag.Name, tag.NormalizedKey, templateArg, tag.CreatedAt, tag.UpdatedAt,
		); err != nil {
			return err
		}
	}
	return nil
}

func restoreNoteTagsTx(ctx context.Context, tx sqlite.DBTX, items []domain.NoteTag) error {
	for _, nt := range items {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO note_tags(note_id,tag_id,created_at) VALUES (?,?,?)`,
			nt.NoteID, nt.TagID, nt.CreatedAt,
		); err != nil {
			return err
		}
	}
	return nil
}
