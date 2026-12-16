package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

// GetTagDatabase returns the first page of a tag database for backward compatibility.
func (s *Store) GetTagDatabase(ctx context.Context, tagID string) (domain.TagDatabase, error) {
	return s.GetTagDatabaseWithQuery(ctx, tagID, domain.TagDatabaseQuery{Offset: 0, Limit: domain.MaxNoteLimit})
}

// GetTagDatabasePage returns a tag's schema, views, property values, and a paginated card slice.
func (s *Store) GetTagDatabasePage(ctx context.Context, tagID string, offset, limit int) (domain.TagDatabase, error) {
	return s.GetTagDatabaseWithQuery(ctx, tagID, domain.TagDatabaseQuery{Offset: offset, Limit: limit})
}

// GetTagDatabaseWithQuery returns a tag's schema, views, property values, and
// filtered/sorted/paginated cards (optionally including descendant tags).
func (s *Store) GetTagDatabaseWithQuery(ctx context.Context, tagID string, query domain.TagDatabaseQuery) (domain.TagDatabase, error) {
	tagID = strings.TrimSpace(tagID)
	if !domain.ValidID(tagID, domain.MaxIDLength) || query.Offset < 0 || query.Limit < 0 {
		return domain.TagDatabase{}, domain.ErrTagInvalid
	}
	limit := query.Limit
	if limit == 0 {
		limit = domain.MaxNoteLimit
	} else if limit > domain.MaxNoteLimit {
		limit = domain.MaxNoteLimit
	}
	offset := query.Offset

	var out domain.TagDatabase
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		tag, err := getTagTx(ctx, tx, tagID)
		if err != nil {
			return err
		}
		props, err := listTagPropertiesTx(ctx, tx, tagID)
		if err != nil {
			return err
		}
		views, err := listTagViewsTx(ctx, tx, tagID)
		if err != nil {
			return err
		}
		if len(views) == 0 {
			views = []domain.TagView{{
				ID:            "default-" + tagID,
				TagID:         tagID,
				Name:          "Table",
				Kind:          "table",
				Filter:        json.RawMessage(`{"conjunction":"and","rules":[]}`),
				Sort:          json.RawMessage(`[]`),
				HiddenColumns: []string{},
				CardOrder:     map[string][]string{},
				DisplayConfig: json.RawMessage(`{}`),
				SortOrder:     0,
				CreatedAt:     tag.CreatedAt,
				UpdatedAt:     tag.UpdatedAt,
			}}
		}

		targetTagIDs := []string{tagID}
		if query.IncludeDescendants {
			targetTagIDs, err = listTagDescendantIDsTx(ctx, tx, tagID)
			if err != nil {
				return err
			}
		}

		allCards, err := listAllTagCardsTx(ctx, tx, targetTagIDs)
		if err != nil {
			return err
		}
		values, err := listCardPropertyValuesForTagsTx(ctx, tx, targetTagIDs)
		if err != nil {
			return err
		}

		needsWorkspaces, needsTags := domain.TagFilterNeedsMembership(query.Filter)
		if len(allCards) > 0 && (needsWorkspaces || needsTags) {
			allIDs := make([]string, len(allCards))
			for i, c := range allCards {
				allIDs[i] = c.ID
			}
			if needsWorkspaces {
				placementsByNote, err := loadLivePlacementsByNoteIDsTx(ctx, tx, allIDs)
				if err != nil {
					return err
				}
				for i := range allCards {
					placements := placementsByNote[allCards[i].ID]
					allCards[i].PlacementCount = len(placements)
					seen := make(map[string]bool, len(placements))
					workspaceIDs := make([]string, 0, len(placements))
					for _, placement := range placements {
						if !seen[placement.workspaceID] {
							seen[placement.workspaceID] = true
							workspaceIDs = append(workspaceIDs, placement.workspaceID)
						}
					}
					allCards[i].WorkspaceIDs = workspaceIDs
				}
			}
			if needsTags {
				tagsByNote, err := loadTagsByNoteIDsTx(ctx, tx, allIDs)
				if err != nil {
					return err
				}
				for i := range allCards {
					if tags := tagsByNote[allCards[i].ID]; len(tags) > 0 {
						allCards[i].Tags = tags
					}
				}
			}
		}

		cards := allCards
		if query.Filter != nil || len(query.Sort) > 0 {
			evalProps := props
			if query.IncludeDescendants && len(targetTagIDs) > 1 {
				evalProps, err = listTagPropertiesForTagsTx(ctx, tx, targetTagIDs)
				if err != nil {
					return err
				}
			}
			propsByID := make(map[string]domain.TagProperty, len(evalProps))
			hasRelationProp := false
			for _, p := range evalProps {
				propsByID[p.ID] = p
				if p.Kind == "relation" {
					hasRelationProp = true
				}
			}
			valuesByCard := make(map[string]map[string]any, len(allCards))
			relationNoteIDs := []string{}
			seenRel := map[string]bool{}
			for _, v := range values {
				var parsed any
				if err := json.Unmarshal(v.Value, &parsed); err != nil {
					continue
				}
				if valuesByCard[v.NoteID] == nil {
					valuesByCard[v.NoteID] = map[string]any{}
				}
				valuesByCard[v.NoteID][v.PropertyID] = parsed
				if hasRelationProp {
					if prop, ok := propsByID[v.PropertyID]; ok && prop.Kind == "relation" {
						if arr, ok := parsed.([]any); ok {
							for _, item := range arr {
								if id, ok := item.(string); ok && id != "" && !seenRel[id] {
									seenRel[id] = true
									relationNoteIDs = append(relationNoteIDs, id)
								}
							}
						}
					}
				}
			}
			cardTitleByID := make(map[string]string, len(allCards)+len(relationNoteIDs))
			for _, c := range allCards {
				cardTitleByID[c.ID] = c.Label
			}
			if len(relationNoteIDs) > 0 {
				missingIDs := make([]string, 0, len(relationNoteIDs))
				for _, id := range relationNoteIDs {
					if _, ok := cardTitleByID[id]; !ok {
						missingIDs = append(missingIDs, id)
					}
				}
				if len(missingIDs) > 0 {
					extraTitles, err := loadNoteLabelsByIDsTx(ctx, tx, missingIDs)
					if err != nil {
						return err
					}
					for id, label := range extraTitles {
						cardTitleByID[id] = label
					}
				}
			}

			if query.Filter != nil && len(query.Filter.Rules) > 0 {
				filtered := make([]domain.NoteSummary, 0, len(cards))
				for _, card := range cards {
					if domain.EvaluateTagFilter(card, valuesByCard[card.ID], propsByID, query.Filter, cardTitleByID) {
						filtered = append(filtered, card)
					}
				}
				cards = filtered
			}
			if len(query.Sort) > 0 {
				cards = domain.SortTagCards(cards, valuesByCard, propsByID, query.Sort, cardTitleByID)
			}
		}

		total := len(cards)
		var page []domain.NoteSummary
		hasMore := false
		if offset < total {
			end := min(offset+limit, total)
			page = make([]domain.NoteSummary, end-offset)
			copy(page, cards[offset:end])
			hasMore = end < total
		} else {
			page = []domain.NoteSummary{}
		}

		if len(page) > 0 {
			noteIDs := make([]string, len(page))
			for i, c := range page {
				noteIDs[i] = c.ID
			}
			placementsByNote, err := loadLivePlacementsByNoteIDsTx(ctx, tx, noteIDs)
			if err != nil {
				return err
			}
			for i := range page {
				placements := placementsByNote[page[i].ID]
				page[i].PlacementCount = len(placements)
				if len(placements) == 0 {
					continue
				}
				seen := make(map[string]bool, len(placements))
				workspaceIDs := make([]string, 0, len(placements))
				for _, placement := range placements {
					if !seen[placement.workspaceID] {
						seen[placement.workspaceID] = true
						workspaceIDs = append(workspaceIDs, placement.workspaceID)
					}
				}
				page[i].WorkspaceIDs = workspaceIDs
			}
			tagsByNote, err := loadTagsByNoteIDsTx(ctx, tx, noteIDs)
			if err != nil {
				return err
			}
			for i := range page {
				if tags := tagsByNote[page[i].ID]; len(tags) > 0 {
					page[i].Tags = tags
				}
			}
		}

		out = domain.TagDatabase{
			Tag:        tag,
			Properties: props,
			Views:      views,
			Cards:      page,
			Values:     values,
			TotalCards: total,
			HasMore:    hasMore,
		}
		return nil
	})
	return out, err
}

func (s *Store) CreateTagProperty(ctx context.Context, tagID string, req domain.CreateTagPropertyRequest) (domain.TagProperty, error) {
	tagID = strings.TrimSpace(tagID)
	if !domain.ValidID(tagID, domain.MaxIDLength) {
		return domain.TagProperty{}, domain.ErrTagInvalid
	}
	name, err := domain.ValidateTagPropertyName(req.Name)
	if err != nil {
		return domain.TagProperty{}, err
	}
	kind := strings.TrimSpace(req.Kind)
	if !domain.ValidTagPropertyKind(kind) {
		return domain.TagProperty{}, domain.ErrTagInvalid
	}
	options := req.Options
	if options == nil {
		options = []domain.TagPropertyOption{}
	}
	optBytes, err := json.Marshal(options)
	if err != nil {
		return domain.TagProperty{}, domain.ErrTagInvalid
	}
	cfgBytes, err := domain.NormalizeJSONObject(req.Config)
	if err != nil {
		return domain.TagProperty{}, err
	}

	var out domain.TagProperty
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := getTagTx(ctx, tx, tagID); err != nil {
			return err
		}
		var maxOrder sql.NullInt64
		if err := tx.QueryRowContext(ctx, `SELECT MAX(sort_order) FROM tag_properties WHERE tag_id=?`, tagID).Scan(&maxOrder); err != nil {
			return err
		}
		sortOrder := 0
		if maxOrder.Valid {
			sortOrder = int(maxOrder.Int64) + 1
		}
		now := sqlite.NowUTC()
		prop := domain.TagProperty{
			ID:        rand.Text(),
			TagID:     tagID,
			Name:      name,
			Kind:      kind,
			Options:   options,
			Config:    cfgBytes,
			SortOrder: sortOrder,
			CreatedAt: now,
			UpdatedAt: now,
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO tag_properties(id,tag_id,name,kind,options_json,config_json,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
			prop.ID, prop.TagID, prop.Name, prop.Kind, string(optBytes), string(cfgBytes), prop.SortOrder, prop.CreatedAt, prop.UpdatedAt,
		); err != nil {
			return err
		}
		out = prop
		return nil
	})
	return out, err
}

func (s *Store) UpdateTagProperty(ctx context.Context, tagID, propID string, req domain.UpdateTagPropertyRequest) (domain.TagProperty, error) {
	tagID = strings.TrimSpace(tagID)
	propID = strings.TrimSpace(propID)
	if !domain.ValidID(tagID, domain.MaxIDLength) || !domain.ValidID(propID, domain.MaxIDLength) {
		return domain.TagProperty{}, domain.ErrTagInvalid
	}

	var out domain.TagProperty
	err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
		current, err := getTagPropertyTx(ctx, tx, tagID, propID)
		if err != nil {
			return err
		}
		if req.Name != nil {
			name, err := domain.ValidateTagPropertyName(*req.Name)
			if err != nil {
				return err
			}
			current.Name = name
		}
		if req.Kind != nil {
			k := strings.TrimSpace(*req.Kind)
			if !domain.ValidTagPropertyKind(k) {
				return domain.ErrTagInvalid
			}
			current.Kind = k
		}
		if req.Options != nil {
			current.Options = *req.Options
			if current.Options == nil {
				current.Options = []domain.TagPropertyOption{}
			}
		}
		if req.Config != nil {
			cfgBytes, err := domain.NormalizeJSONObject(*req.Config)
			if err != nil {
				return err
			}
			current.Config = cfgBytes
		}
		if len(current.Config) == 0 {
			current.Config = json.RawMessage("{}")
		}
		if req.SortOrder != nil {
			current.SortOrder = *req.SortOrder
		}
		optBytes, err := json.Marshal(current.Options)
		if err != nil {
			return domain.ErrTagInvalid
		}
		current.UpdatedAt = sqlite.NowUTC()
		if _, err := tx.ExecContext(ctx,
			`UPDATE tag_properties SET name=?,kind=?,options_json=?,config_json=?,sort_order=?,updated_at=? WHERE id=? AND tag_id=?`,
			current.Name, current.Kind, string(optBytes), string(current.Config), current.SortOrder, current.UpdatedAt, propID, tagID,
		); err != nil {
			return err
		}
		out = current
		return nil
	})
	return out, err
}

func (s *Store) DeleteTagProperty(ctx context.Context, tagID, propID string) error {
	tagID = strings.TrimSpace(tagID)
	propID = strings.TrimSpace(propID)
	if !domain.ValidID(tagID, domain.MaxIDLength) || !domain.ValidID(propID, domain.MaxIDLength) {
		return domain.ErrTagInvalid
	}
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `DELETE FROM tag_properties WHERE id=? AND tag_id=?`, propID, tagID)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			return domain.ErrTagNotFound
		}
		return nil
	})
}

func (s *Store) PutCardPropertyValue(ctx context.Context, noteID, propID string, value json.RawMessage) (domain.CardPropertyValue, error) {
	noteID = strings.TrimSpace(noteID)
	propID = strings.TrimSpace(propID)
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) || !domain.ValidID(propID, domain.MaxIDLength) {
		return domain.CardPropertyValue{}, domain.ErrTagInvalid
	}

	var out domain.CardPropertyValue
	err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
		note, err := getNoteTx(ctx, tx, noteID)
		if err != nil {
			return err
		}
		if note.DeletedAt != "" {
			return domain.ErrNoteTrashed
		}
		prop, err := getTagPropertyByIDTx(ctx, tx, propID)
		if err != nil {
			return err
		}
		canonical, cleared, err := domain.ValidateCardPropertyValue(prop, value)
		if err != nil {
			return err
		}
		now := sqlite.NowUTC()
		if cleared {
			if _, err := tx.ExecContext(ctx, `DELETE FROM card_property_values WHERE note_id=? AND property_id=?`, noteID, propID); err != nil {
				return err
			}
			if err := invalidateNoteSearchTx(ctx, tx, noteID); err != nil {
				return err
			}
			out = domain.CardPropertyValue{NoteID: noteID, PropertyID: propID, Value: json.RawMessage("null"), UpdatedAt: now}
			return nil
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO card_property_values(note_id,property_id,value_json,updated_at) VALUES (?,?,?,?)
			 ON CONFLICT(note_id,property_id) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
			noteID, propID, string(canonical), now,
		); err != nil {
			return err
		}
		if err := invalidateNoteSearchTx(ctx, tx, noteID); err != nil {
			return err
		}
		out = domain.CardPropertyValue{NoteID: noteID, PropertyID: propID, Value: canonical, UpdatedAt: now}
		return nil
	})
	return out, err
}

func (s *Store) BatchPutCardPropertyValues(ctx context.Context, tagID string, req domain.BatchTagPropertyValuesRequest) error {
	tagID = strings.TrimSpace(tagID)
	propID := strings.TrimSpace(req.PropertyID)
	if !domain.ValidID(tagID, domain.MaxIDLength) || !domain.ValidID(propID, domain.MaxIDLength) {
		return domain.ErrTagInvalid
	}
	noteIDs, ok := normalizeIDList(req.NoteIDs, domain.MaxNoteIDLength)
	if !ok || len(noteIDs) == 0 {
		return domain.ErrNoteInvalid
	}
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
		prop, err := getTagPropertyTx(ctx, tx, tagID, propID)
		if err != nil {
			return err
		}
		canonical, cleared, err := domain.ValidateCardPropertyValue(prop, req.Value)
		if err != nil {
			return err
		}
		for _, noteID := range noteIDs {
			note, err := getNoteTx(ctx, tx, noteID)
			if err != nil {
				return err
			}
			if note.DeletedAt != "" {
				return domain.ErrNoteTrashed
			}
		}
		now := sqlite.NowUTC()
		for _, noteID := range noteIDs {
			if cleared {
				if _, err := tx.ExecContext(ctx, `DELETE FROM card_property_values WHERE note_id=? AND property_id=?`, noteID, propID); err != nil {
					return err
				}
			} else {
				if _, err := tx.ExecContext(ctx,
					`INSERT INTO card_property_values(note_id,property_id,value_json,updated_at) VALUES (?,?,?,?)
					 ON CONFLICT(note_id,property_id) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
					noteID, propID, string(canonical), now,
				); err != nil {
					return err
				}
			}
			if err := invalidateNoteSearchTx(ctx, tx, noteID); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) GetNoteProperties(ctx context.Context, noteID string) (domain.NotePropertiesResponse, error) {
	noteID = strings.TrimSpace(noteID)
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) {
		return domain.NotePropertiesResponse{}, domain.ErrNoteInvalid
	}
	out := domain.NotePropertiesResponse{
		Properties: []domain.TagProperty{},
		Values:     []domain.CardPropertyValue{},
	}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		if _, err := getNoteTx(ctx, tx, noteID); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `
			SELECT tp.id, tp.tag_id, tp.name, tp.kind, tp.options_json, tp.config_json, tp.sort_order, tp.created_at, tp.updated_at
			FROM tag_properties tp
			INNER JOIN note_tags nt ON nt.tag_id = tp.tag_id
			WHERE nt.note_id = ?
			ORDER BY tp.tag_id ASC, tp.sort_order ASC, tp.created_at ASC
		`, noteID)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			prop, err := scanTagPropertyRow(rows)
			if err != nil {
				return err
			}
			out.Properties = append(out.Properties, prop)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}

		vRows, err := tx.QueryContext(ctx, `
			SELECT note_id, property_id, value_json, updated_at
			FROM card_property_values
			WHERE note_id = ?
		`, noteID)
		if err != nil {
			return err
		}
		defer func() { _ = vRows.Close() }()
		for vRows.Next() {
			var v domain.CardPropertyValue
			var rawVal string
			if err := vRows.Scan(&v.NoteID, &v.PropertyID, &rawVal, &v.UpdatedAt); err != nil {
				return err
			}
			v.Value = json.RawMessage(rawVal)
			out.Values = append(out.Values, v)
		}
		return vRows.Err()
	})
	return out, err
}

func (s *Store) ListWorkspaceCardProperties(ctx context.Context, workspaceID string) (map[string][]domain.NotePropertyDisplay, error) {
	workspaceID = strings.TrimSpace(workspaceID)
	if !domain.ValidID(workspaceID, domain.MaxIDLength) {
		return nil, domain.ErrWorkspaceInvalid
	}
	out := map[string][]domain.NotePropertyDisplay{}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT DISTINCT cpv.note_id, tp.id, tp.tag_id, tp.name, tp.kind, tp.options_json, cpv.value_json
			FROM canvas_note_instances i
			INNER JOIN canvas_notes cn ON cn.id = i.note_id AND cn.deleted_at IS NULL
			INNER JOIN note_tags nt ON nt.note_id = i.note_id
			INNER JOIN tag_properties tp ON tp.tag_id = nt.tag_id
			INNER JOIN card_property_values cpv ON cpv.note_id = i.note_id AND cpv.property_id = tp.id
			WHERE i.workspace_id = ?
			ORDER BY tp.sort_order ASC, tp.created_at ASC
		`, workspaceID)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var noteID, propID, tagID, propName, kind, optJSON, valJSON string
			if err := rows.Scan(&noteID, &propID, &tagID, &propName, &kind, &optJSON, &valJSON); err != nil {
				return err
			}
			var opts []domain.TagPropertyOption
			if strings.TrimSpace(optJSON) != "" {
				_ = json.Unmarshal([]byte(optJSON), &opts)
			}
			if opts == nil {
				opts = []domain.TagPropertyOption{}
			}
			out[noteID] = append(out[noteID], domain.NotePropertyDisplay{
				PropertyID:   propID,
				TagID:        tagID,
				PropertyName: propName,
				Kind:         kind,
				Options:      opts,
				Value:        json.RawMessage(valJSON),
			})
		}
		return rows.Err()
	})
	return out, err
}

func (s *Store) CreateTagView(ctx context.Context, tagID string, req domain.CreateTagViewRequest) (domain.TagView, error) {
	tagID = strings.TrimSpace(tagID)
	if !domain.ValidID(tagID, domain.MaxIDLength) {
		return domain.TagView{}, domain.ErrTagInvalid
	}
	name, err := domain.ValidateTagPropertyName(req.Name)
	if err != nil {
		return domain.TagView{}, err
	}
	kind := strings.TrimSpace(req.Kind)
	if !domain.ValidTagViewKind(kind) {
		return domain.TagView{}, domain.ErrTagInvalid
	}
	cardOrder, err := domain.NormalizeTagCardOrder(req.CardOrder)
	if err != nil {
		return domain.TagView{}, err
	}
	cardOrderBytes, err := json.Marshal(cardOrder)
	if err != nil {
		return domain.TagView{}, domain.ErrTagInvalid
	}
	displayCfgBytes, err := domain.NormalizeJSONObject(req.DisplayConfig)
	if err != nil {
		return domain.TagView{}, err
	}

	var out domain.TagView
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := getTagTx(ctx, tx, tagID); err != nil {
			return err
		}
		var maxOrder sql.NullInt64
		if err := tx.QueryRowContext(ctx, `SELECT MAX(sort_order) FROM tag_views WHERE tag_id=?`, tagID).Scan(&maxOrder); err != nil {
			return err
		}
		sortOrder := 0
		if maxOrder.Valid {
			sortOrder = int(maxOrder.Int64) + 1
		}
		now := sqlite.NowUTC()
		view := domain.TagView{
			ID:                rand.Text(),
			TagID:             tagID,
			Name:              name,
			Kind:              kind,
			GroupByPropertyID: strings.TrimSpace(req.GroupByPropertyID),
			Filter:            json.RawMessage(`{"conjunction":"and","rules":[]}`),
			Sort:              json.RawMessage(`[]`),
			HiddenColumns:     []string{},
			CardOrder:         cardOrder,
			DisplayConfig:     displayCfgBytes,
			SortOrder:         sortOrder,
			CreatedAt:         now,
			UpdatedAt:         now,
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO tag_views(id,tag_id,name,kind,group_by_property_id,filter_json,sort_json,hidden_columns_json,card_order_json,display_config_json,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			view.ID, view.TagID, view.Name, view.Kind, view.GroupByPropertyID, string(view.Filter), string(view.Sort), "[]", string(cardOrderBytes), string(displayCfgBytes), view.SortOrder, view.CreatedAt, view.UpdatedAt,
		); err != nil {
			return err
		}
		out = view
		return nil
	})
	return out, err
}

func (s *Store) UpdateTagView(ctx context.Context, tagID, viewID string, req domain.UpdateTagViewRequest) (domain.TagView, error) {
	tagID = strings.TrimSpace(tagID)
	viewID = strings.TrimSpace(viewID)
	if !domain.ValidID(tagID, domain.MaxIDLength) || !domain.ValidID(viewID, domain.MaxIDLength) {
		return domain.TagView{}, domain.ErrTagInvalid
	}

	var out domain.TagView
	err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
		current, err := getTagViewTx(ctx, tx, tagID, viewID)
		if errors.Is(err, domain.ErrTagNotFound) && viewID == "default-"+tagID {
			tag, tagErr := getTagTx(ctx, tx, tagID)
			if tagErr != nil {
				return tagErr
			}
			current = domain.TagView{
				ID:            viewID,
				TagID:         tagID,
				Name:          "Table",
				Kind:          "table",
				Filter:        json.RawMessage(`{"conjunction":"and","rules":[]}`),
				Sort:          json.RawMessage(`[]`),
				HiddenColumns: []string{},
				CardOrder:     map[string][]string{},
				DisplayConfig: json.RawMessage(`{}`),
				SortOrder:     0,
				CreatedAt:     tag.CreatedAt,
				UpdatedAt:     tag.UpdatedAt,
			}
			if _, insErr := tx.ExecContext(ctx,
				`INSERT OR IGNORE INTO tag_views(id,tag_id,name,kind,group_by_property_id,filter_json,sort_json,hidden_columns_json,card_order_json,display_config_json,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
				current.ID, current.TagID, current.Name, current.Kind, current.GroupByPropertyID, string(current.Filter), string(current.Sort), `[]`, `{}`, `{}`, current.SortOrder, current.CreatedAt, current.UpdatedAt,
			); insErr != nil {
				return insErr
			}
			err = nil
		}
		if err != nil {
			return err
		}
		if req.Name != nil {
			name, err := domain.ValidateTagPropertyName(*req.Name)
			if err != nil {
				return err
			}
			current.Name = name
		}
		if req.Kind != nil {
			k := strings.TrimSpace(*req.Kind)
			if !domain.ValidTagViewKind(k) {
				return domain.ErrTagInvalid
			}
			current.Kind = k
		}
		if req.GroupByPropertyID != nil {
			current.GroupByPropertyID = strings.TrimSpace(*req.GroupByPropertyID)
		}
		if req.Filter != nil && json.Valid(*req.Filter) {
			current.Filter = *req.Filter
		}
		if req.Sort != nil && json.Valid(*req.Sort) {
			current.Sort = *req.Sort
		}
		if req.HiddenColumns != nil {
			current.HiddenColumns = *req.HiddenColumns
			if current.HiddenColumns == nil {
				current.HiddenColumns = []string{}
			}
		}
		if req.CardOrder != nil {
			normalized, err := domain.NormalizeTagCardOrder(*req.CardOrder)
			if err != nil {
				return err
			}
			current.CardOrder = normalized
		}
		if current.CardOrder == nil {
			current.CardOrder = map[string][]string{}
		}
		if req.DisplayConfig != nil {
			normalizedCfg, err := domain.NormalizeJSONObject(*req.DisplayConfig)
			if err != nil {
				return err
			}
			current.DisplayConfig = normalizedCfg
		}
		if len(current.DisplayConfig) == 0 {
			current.DisplayConfig = json.RawMessage(`{}`)
		}
		if req.SortOrder != nil {
			current.SortOrder = *req.SortOrder
		}
		hiddenBytes, err := json.Marshal(current.HiddenColumns)
		if err != nil {
			return domain.ErrTagInvalid
		}
		cardOrderBytes, err := json.Marshal(current.CardOrder)
		if err != nil {
			return domain.ErrTagInvalid
		}
		current.UpdatedAt = sqlite.NowUTC()
		if _, err := tx.ExecContext(ctx,
			`UPDATE tag_views SET name=?,kind=?,group_by_property_id=?,filter_json=?,sort_json=?,hidden_columns_json=?,card_order_json=?,display_config_json=?,sort_order=?,updated_at=? WHERE id=? AND tag_id=?`,
			current.Name, current.Kind, current.GroupByPropertyID, string(current.Filter), string(current.Sort), string(hiddenBytes), string(cardOrderBytes), string(current.DisplayConfig), current.SortOrder, current.UpdatedAt, viewID, tagID,
		); err != nil {
			return err
		}
		out = current
		return nil
	})
	return out, err
}

func (s *Store) DeleteTagView(ctx context.Context, tagID, viewID string) error {
	tagID = strings.TrimSpace(tagID)
	viewID = strings.TrimSpace(viewID)
	if !domain.ValidID(tagID, domain.MaxIDLength) || !domain.ValidID(viewID, domain.MaxIDLength) {
		return domain.ErrTagInvalid
	}
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `DELETE FROM tag_views WHERE id=? AND tag_id=?`, viewID, tagID)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			return domain.ErrTagNotFound
		}
		return nil
	})
}

func listTagPropertiesTx(ctx context.Context, tx sqlite.DBTX, tagID string) ([]domain.TagProperty, error) {
	rows, err := tx.QueryContext(ctx,
		`SELECT id,tag_id,name,kind,options_json,config_json,sort_order,created_at,updated_at FROM tag_properties WHERE tag_id=? ORDER BY sort_order ASC, created_at ASC`,
		tagID,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []domain.TagProperty{}
	for rows.Next() {
		item, err := scanTagPropertyRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func getTagPropertyTx(ctx context.Context, tx sqlite.DBTX, tagID, propID string) (domain.TagProperty, error) {
	return scanTagPropertyRow(tx.QueryRowContext(ctx,
		`SELECT id,tag_id,name,kind,options_json,config_json,sort_order,created_at,updated_at FROM tag_properties WHERE id=? AND tag_id=?`,
		propID, tagID,
	))
}

func getTagPropertyByIDTx(ctx context.Context, tx sqlite.DBTX, propID string) (domain.TagProperty, error) {
	return scanTagPropertyRow(tx.QueryRowContext(ctx,
		`SELECT id,tag_id,name,kind,options_json,config_json,sort_order,created_at,updated_at FROM tag_properties WHERE id=?`,
		propID,
	))
}

// ListAllTagProperties returns every property of every Tag, ordered by Tag then position.
func (s *Store) ListAllTagProperties(ctx context.Context) ([]domain.TagProperty, error) {
	rows, err := s.db.ReadPool().QueryContext(ctx,
		`SELECT id,tag_id,name,kind,options_json,config_json,sort_order,created_at,updated_at FROM tag_properties ORDER BY tag_id ASC, sort_order ASC, created_at ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []domain.TagProperty{}
	for rows.Next() {
		item, err := scanTagPropertyRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// listTagPropertiesByIDsTx returns the properties with the given ids that still exist.
func listTagPropertiesByIDsTx(ctx context.Context, tx sqlite.DBTX, propIDs []string) ([]domain.TagProperty, error) {
	if len(propIDs) == 0 {
		return []domain.TagProperty{}, nil
	}
	placeholders := strings.Repeat("?,", len(propIDs)-1) + "?"
	args := make([]any, len(propIDs))
	for i, id := range propIDs {
		args[i] = id
	}
	rows, err := tx.QueryContext(ctx,
		`SELECT id,tag_id,name,kind,options_json,config_json,sort_order,created_at,updated_at FROM tag_properties WHERE id IN (`+placeholders+`)`,
		args...,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []domain.TagProperty{}
	for rows.Next() {
		item, err := scanTagPropertyRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// listCardPropertyValuesByPropertyIDsTx returns values of the given properties, counting a value
// only while its Card still carries the property's Tag (a removed Tag hides its values).
func listCardPropertyValuesByPropertyIDsTx(ctx context.Context, tx sqlite.DBTX, propIDs []string) ([]domain.CardPropertyValue, error) {
	if len(propIDs) == 0 {
		return []domain.CardPropertyValue{}, nil
	}
	placeholders := strings.Repeat("?,", len(propIDs)-1) + "?"
	args := make([]any, len(propIDs))
	for i, id := range propIDs {
		args[i] = id
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT cpv.note_id, cpv.property_id, cpv.value_json, cpv.updated_at
		FROM card_property_values cpv
		INNER JOIN tag_properties tp ON tp.id = cpv.property_id
		INNER JOIN note_tags nt ON nt.note_id = cpv.note_id AND nt.tag_id = tp.tag_id
		WHERE cpv.property_id IN (`+placeholders+`)
	`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []domain.CardPropertyValue{}
	for rows.Next() {
		var v domain.CardPropertyValue
		var valStr string
		if err := rows.Scan(&v.NoteID, &v.PropertyID, &valStr, &v.UpdatedAt); err != nil {
			return nil, err
		}
		v.Value = json.RawMessage(valStr)
		out = append(out, v)
	}
	return out, rows.Err()
}

func listTagPropertiesForTagsTx(ctx context.Context, tx sqlite.DBTX, tagIDs []string) ([]domain.TagProperty, error) {
	if len(tagIDs) == 0 {
		return []domain.TagProperty{}, nil
	}
	placeholders := strings.Repeat("?,", len(tagIDs)-1) + "?"
	args := make([]any, len(tagIDs))
	for i, id := range tagIDs {
		args[i] = id
	}
	rows, err := tx.QueryContext(ctx,
		`SELECT id,tag_id,name,kind,options_json,config_json,sort_order,created_at,updated_at FROM tag_properties WHERE tag_id IN (`+placeholders+`) ORDER BY tag_id ASC, sort_order ASC, created_at ASC`,
		args...,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []domain.TagProperty{}
	for rows.Next() {
		item, err := scanTagPropertyRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func listAllTagCardsTx(ctx context.Context, tx sqlite.DBTX, tagIDs []string) ([]domain.NoteSummary, error) {
	if len(tagIDs) == 0 {
		return []domain.NoteSummary{}, nil
	}
	placeholders := strings.Repeat("?,", len(tagIDs)-1) + "?"
	args := make([]any, len(tagIDs))
	for i, id := range tagIDs {
		args[i] = id
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT DISTINCT n.id, n.kind, n.document_state, n.created_at, n.updated_at
		FROM canvas_notes n
		INNER JOIN note_tags nt ON nt.note_id = n.id
		WHERE n.deleted_at IS NULL AND nt.tag_id IN (`+placeholders+`)
		ORDER BY n.updated_at DESC, n.id ASC
	`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []domain.NoteSummary{}
	for rows.Next() {
		var id, kind, docStr, createdAt, updatedAt string
		if err := rows.Scan(&id, &kind, &docStr, &createdAt, &updatedAt); err != nil {
			return nil, err
		}
		parsed := domain.SummarizeDocument(json.RawMessage(docStr))
		out = append(out, domain.NoteSummary{
			ID:           id,
			Kind:         domain.NormalizeNoteKind(kind),
			Label:        parsed.Label,
			Excerpt:      parsed.Excerpt,
			WorkspaceIDs: []string{},
			IsEmpty:      parsed.IsEmpty,
			CreatedAt:    createdAt,
			UpdatedAt:    updatedAt,
		})
	}
	return out, rows.Err()
}

func loadNoteLabelsByIDsTx(ctx context.Context, tx sqlite.DBTX, noteIDs []string) (map[string]string, error) {
	out := make(map[string]string, len(noteIDs))
	if len(noteIDs) == 0 {
		return out, nil
	}
	const chunkSize = 200
	for start := 0; start < len(noteIDs); start += chunkSize {
		chunk := noteIDs[start:min(start+chunkSize, len(noteIDs))]
		placeholders := strings.Repeat("?,", len(chunk)-1) + "?"
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		if err := func() error {
			rows, err := tx.QueryContext(ctx, `SELECT id, document_state FROM canvas_notes WHERE deleted_at IS NULL AND id IN (`+placeholders+`)`, args...)
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var id, docStr string
				if err := rows.Scan(&id, &docStr); err != nil {
					return err
				}
				out[id] = domain.SummarizeDocument(json.RawMessage(docStr)).Label
			}
			return rows.Err()
		}(); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func scanTagPropertyRow(row sqlite.Scanner) (domain.TagProperty, error) {
	var p domain.TagProperty
	var optJSON, cfgJSON string
	if err := row.Scan(&p.ID, &p.TagID, &p.Name, &p.Kind, &optJSON, &cfgJSON, &p.SortOrder, &p.CreatedAt, &p.UpdatedAt); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return domain.TagProperty{}, domain.ErrTagNotFound
		}
		return domain.TagProperty{}, err
	}
	p.Options = []domain.TagPropertyOption{}
	if strings.TrimSpace(optJSON) != "" {
		_ = json.Unmarshal([]byte(optJSON), &p.Options)
	}
	if p.Options == nil {
		p.Options = []domain.TagPropertyOption{}
	}
	if strings.TrimSpace(cfgJSON) == "" || !json.Valid([]byte(cfgJSON)) {
		p.Config = json.RawMessage("{}")
	} else {
		p.Config = json.RawMessage(cfgJSON)
	}
	return p, nil
}

func listTagViewsTx(ctx context.Context, tx sqlite.DBTX, tagID string) ([]domain.TagView, error) {
	rows, err := tx.QueryContext(ctx,
		`SELECT id,tag_id,name,kind,group_by_property_id,filter_json,sort_json,hidden_columns_json,card_order_json,display_config_json,sort_order,created_at,updated_at FROM tag_views WHERE tag_id=? ORDER BY sort_order ASC, created_at ASC`,
		tagID,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []domain.TagView{}
	for rows.Next() {
		item, err := scanTagViewRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func getTagViewTx(ctx context.Context, tx sqlite.DBTX, tagID, viewID string) (domain.TagView, error) {
	return scanTagViewRow(tx.QueryRowContext(ctx,
		`SELECT id,tag_id,name,kind,group_by_property_id,filter_json,sort_json,hidden_columns_json,card_order_json,display_config_json,sort_order,created_at,updated_at FROM tag_views WHERE id=? AND tag_id=?`,
		viewID, tagID,
	))
}

func scanTagViewRow(row sqlite.Scanner) (domain.TagView, error) {
	var v domain.TagView
	var filterStr, sortStr, hiddenStr, cardOrderStr, displayCfgStr string
	if err := row.Scan(&v.ID, &v.TagID, &v.Name, &v.Kind, &v.GroupByPropertyID, &filterStr, &sortStr, &hiddenStr, &cardOrderStr, &displayCfgStr, &v.SortOrder, &v.CreatedAt, &v.UpdatedAt); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return domain.TagView{}, domain.ErrTagNotFound
		}
		return domain.TagView{}, err
	}
	v.Filter = json.RawMessage(filterStr)
	v.Sort = json.RawMessage(sortStr)
	v.HiddenColumns = []string{}
	if strings.TrimSpace(hiddenStr) != "" {
		_ = json.Unmarshal([]byte(hiddenStr), &v.HiddenColumns)
	}
	if v.HiddenColumns == nil {
		v.HiddenColumns = []string{}
	}
	v.CardOrder = map[string][]string{}
	if strings.TrimSpace(cardOrderStr) != "" {
		_ = json.Unmarshal([]byte(cardOrderStr), &v.CardOrder)
	}
	if v.CardOrder == nil {
		v.CardOrder = map[string][]string{}
	}
	if strings.TrimSpace(displayCfgStr) == "" || !json.Valid([]byte(displayCfgStr)) {
		v.DisplayConfig = json.RawMessage("{}")
	} else {
		v.DisplayConfig = json.RawMessage(displayCfgStr)
	}
	return v, nil
}

func listCardPropertyValuesForTagsTx(ctx context.Context, tx sqlite.DBTX, tagIDs []string) ([]domain.CardPropertyValue, error) {
	if len(tagIDs) == 0 {
		return []domain.CardPropertyValue{}, nil
	}
	placeholders := strings.Repeat("?,", len(tagIDs)-1) + "?"
	args := make([]any, len(tagIDs))
	for i, id := range tagIDs {
		args[i] = id
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT cpv.note_id, cpv.property_id, cpv.value_json, cpv.updated_at
		FROM card_property_values cpv
		INNER JOIN tag_properties tp ON tp.id = cpv.property_id
		INNER JOIN canvas_notes cn ON cn.id = cpv.note_id AND cn.deleted_at IS NULL
		WHERE tp.tag_id IN (`+placeholders+`)
	`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []domain.CardPropertyValue{}
	for rows.Next() {
		var v domain.CardPropertyValue
		var valStr string
		if err := rows.Scan(&v.NoteID, &v.PropertyID, &valStr, &v.UpdatedAt); err != nil {
			return nil, err
		}
		v.Value = json.RawMessage(valStr)
		out = append(out, v)
	}
	return out, rows.Err()
}

func snapshotTagDatabaseTx(ctx context.Context, tx sqlite.DBTX) ([]domain.TagProperty, []domain.CardPropertyValue, []domain.TagView, error) {
	props := []domain.TagProperty{}
	pRows, err := tx.QueryContext(ctx, `SELECT id,tag_id,name,kind,options_json,config_json,sort_order,created_at,updated_at FROM tag_properties ORDER BY tag_id, sort_order, id`)
	if err != nil {
		return nil, nil, nil, err
	}
	for pRows.Next() {
		item, err := scanTagPropertyRow(pRows)
		if err != nil {
			_ = pRows.Close()
			return nil, nil, nil, err
		}
		props = append(props, item)
	}
	if err := pRows.Err(); err != nil {
		_ = pRows.Close()
		return nil, nil, nil, err
	}
	_ = pRows.Close()

	vals := []domain.CardPropertyValue{}
	vRows, err := tx.QueryContext(ctx, `SELECT note_id,property_id,value_json,updated_at FROM card_property_values ORDER BY note_id, property_id`)
	if err != nil {
		return nil, nil, nil, err
	}
	for vRows.Next() {
		var v domain.CardPropertyValue
		var raw string
		if err := vRows.Scan(&v.NoteID, &v.PropertyID, &raw, &v.UpdatedAt); err != nil {
			_ = vRows.Close()
			return nil, nil, nil, err
		}
		v.Value = json.RawMessage(raw)
		vals = append(vals, v)
	}
	if err := vRows.Err(); err != nil {
		_ = vRows.Close()
		return nil, nil, nil, err
	}
	_ = vRows.Close()

	views := []domain.TagView{}
	vwRows, err := tx.QueryContext(ctx, `SELECT id,tag_id,name,kind,group_by_property_id,filter_json,sort_json,hidden_columns_json,card_order_json,display_config_json,sort_order,created_at,updated_at FROM tag_views ORDER BY tag_id, sort_order, id`)
	if err != nil {
		return nil, nil, nil, err
	}
	for vwRows.Next() {
		item, err := scanTagViewRow(vwRows)
		if err != nil {
			_ = vwRows.Close()
			return nil, nil, nil, err
		}
		views = append(views, item)
	}
	if err := vwRows.Err(); err != nil {
		_ = vwRows.Close()
		return nil, nil, nil, err
	}
	_ = vwRows.Close()

	return props, vals, views, nil
}

func restoreTagDatabaseTx(ctx context.Context, tx sqlite.DBTX, props []domain.TagProperty, vals []domain.CardPropertyValue, views []domain.TagView) error {
	for _, p := range props {
		optBytes, err := json.Marshal(p.Options)
		if err != nil {
			return err
		}
		cfgBytes, err := domain.NormalizeJSONObject(p.Config)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO tag_properties(id,tag_id,name,kind,options_json,config_json,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
			p.ID, p.TagID, p.Name, p.Kind, string(optBytes), string(cfgBytes), p.SortOrder, p.CreatedAt, p.UpdatedAt,
		); err != nil {
			return err
		}
	}
	for _, v := range vals {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO card_property_values(note_id,property_id,value_json,updated_at) VALUES (?,?,?,?)`,
			v.NoteID, v.PropertyID, string(v.Value), v.UpdatedAt,
		); err != nil {
			return err
		}
	}
	for _, vw := range views {
		hidden := vw.HiddenColumns
		if hidden == nil {
			hidden = []string{}
		}
		hiddenBytes, err := json.Marshal(hidden)
		if err != nil {
			return err
		}
		cardOrder := vw.CardOrder
		if cardOrder == nil {
			cardOrder = map[string][]string{}
		}
		cardOrderBytes, err := json.Marshal(cardOrder)
		if err != nil {
			return err
		}
		displayCfgBytes, err := domain.NormalizeJSONObject(vw.DisplayConfig)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO tag_views(id,tag_id,name,kind,group_by_property_id,filter_json,sort_json,hidden_columns_json,card_order_json,display_config_json,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			vw.ID, vw.TagID, vw.Name, vw.Kind, vw.GroupByPropertyID, string(vw.Filter), string(vw.Sort), string(hiddenBytes), string(cardOrderBytes), string(displayCfgBytes), vw.SortOrder, vw.CreatedAt, vw.UpdatedAt,
		); err != nil {
			return err
		}
	}
	return nil
}
