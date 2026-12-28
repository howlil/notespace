package store

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

const noteColumns = `id,schema_version,kind,document_state,revision,created_at,updated_at,deleted_at`

const maxNoteRevisionsPerNote = 50

func (s *Store) CreateNote(ctx context.Context, request domain.CreateNoteRequest) (domain.Note, error) {
	kind := domain.NormalizeNoteKind(strings.TrimSpace(request.Kind))
	if !domain.ValidNoteKind(kind) {
		return domain.Note{}, domain.ErrNoteInvalid
	}
	doc := request.Document
	if len(strings.TrimSpace(string(doc))) == 0 {
		doc = domain.EmptyDocV2()
	}
	if _, err := domain.ParseDocument(doc); err != nil {
		return domain.Note{}, domain.ErrNoteInvalid
	}

	var out domain.Note
	err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
		now := sqlite.NowUTC()
		canonical := domain.Note{
			ID:            rand.Text(),
			SchemaVersion: domain.NoteSchemaVersion,
			Kind:          kind,
			Revision:      1,
			Document:      doc,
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
		if err := syncNoteJournalEntryTx(ctx, tx, canonical.ID, canonical.Kind, canonical.Document); err != nil {
			return err
		}
		out = canonical
		return nil
	})
	if err == nil {
		s.enqueueKnowledgeIngest(out.ID)
	}
	return out, err
}

func (s *Store) DuplicateNote(ctx context.Context, noteID string) (domain.Note, error) {
	noteID = strings.TrimSpace(noteID)
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) {
		return domain.Note{}, domain.ErrNoteInvalid
	}
	var out domain.Note
	err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
		source, err := getNoteTx(ctx, tx, noteID)
		if err != nil {
			return err
		}
		if source.DeletedAt != "" {
			return domain.ErrNoteNotFound
		}
		clonedDoc, err := domain.CloneDocumentV2WithNewBlockIDs(source.Document)
		if err != nil {
			return domain.ErrNoteInvalid
		}
		now := sqlite.NowUTC()
		canonical := domain.Note{
			ID:            domain.NewUUIDv4(),
			SchemaVersion: domain.NoteSchemaVersion,
			Kind:          source.Kind,
			Revision:      1,
			Document:      clonedDoc,
			CreatedAt:     now,
			UpdatedAt:     now,
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO canvas_notes(id,schema_version,kind,document_state,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
			canonical.ID, canonical.SchemaVersion, canonical.Kind, string(canonical.Document), canonical.Revision, canonical.CreatedAt, canonical.UpdatedAt,
		); err != nil {
			return normalizeNoteWriteError(err)
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO note_tags(note_id,tag_id,created_at) SELECT ?, tag_id, ? FROM note_tags WHERE note_id=?`,
			canonical.ID, now, source.ID,
		); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO card_property_values(note_id,property_id,value_json,updated_at) SELECT ?, property_id, value_json, ? FROM card_property_values WHERE note_id=?`,
			canonical.ID, now, source.ID,
		); err != nil {
			return err
		}
		if err := syncNoteReferencesTx(ctx, tx, canonical.ID, canonical.Document); err != nil {
			return err
		}
		if err := syncNoteJournalEntryTx(ctx, tx, canonical.ID, canonical.Kind, canonical.Document); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE workspace_assets
			SET staged=0
			WHERE staged=1
			  AND EXISTS (
				SELECT 1 FROM workspace_asset_references r
				WHERE r.workspace_id=workspace_assets.workspace_id AND r.asset_id=workspace_assets.id
			  )`); err != nil {
			return err
		}
		if err := syncCanvasNotesSearchTx(ctx, tx); err != nil {
			return err
		}
		out = canonical
		return nil
	})
	if err == nil {
		s.enqueueKnowledgeIngest(out.ID)
	}
	return out, err
}

func (s *Store) GetNote(ctx context.Context, id string) (domain.Note, error) {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxNoteIDLength) {
		return domain.Note{}, domain.ErrNoteInvalid
	}
	return getNoteTx(ctx, s.db.ReadPool(), id)
}

func (s *Store) GetNotesByIDs(ctx context.Context, ids []string) (domain.BatchGetNotesResponse, error) {
	seen := make(map[string]struct{}, len(ids))
	unique := make([]string, 0, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if !domain.ValidID(id, domain.MaxNoteIDLength) {
			return domain.BatchGetNotesResponse{}, domain.ErrNoteInvalid
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		unique = append(unique, id)
	}
	if len(unique) > domain.MaxBatchGetNoteIDs {
		return domain.BatchGetNotesResponse{}, domain.ErrNoteInvalid
	}
	out := domain.BatchGetNotesResponse{
		Notes:      make([]domain.Note, 0, len(unique)),
		MissingIDs: []string{},
	}
	if len(unique) == 0 {
		return out, nil
	}
	placeholders := strings.Repeat("?,", len(unique)-1) + "?"
	args := make([]any, len(unique))
	for i, id := range unique {
		args[i] = id
	}
	rows, err := s.db.ReadPool().QueryContext(ctx, `SELECT `+noteColumns+` FROM canvas_notes WHERE id IN (`+placeholders+`)`, args...)
	if err != nil {
		return domain.BatchGetNotesResponse{}, err
	}
	defer func() { _ = rows.Close() }()
	found := make(map[string]struct{}, len(unique))
	for rows.Next() {
		note, err := noteFromRow(rows)
		if err != nil {
			return domain.BatchGetNotesResponse{}, err
		}
		found[note.ID] = struct{}{}
		out.Notes = append(out.Notes, note)
	}
	if err := rows.Err(); err != nil {
		return domain.BatchGetNotesResponse{}, err
	}
	for _, id := range unique {
		if _, ok := found[id]; !ok {
			out.MissingIDs = append(out.MissingIDs, id)
		}
	}
	return out, nil
}

func (s *Store) ListNotes(ctx context.Context, query domain.NoteListQuery) (domain.NoteListResult, error) {
	query.Query = strings.TrimSpace(query.Query)
	query.Kind = strings.TrimSpace(query.Kind)
	query.Placed = strings.TrimSpace(query.Placed)
	query.WorkspaceID = strings.TrimSpace(query.WorkspaceID)
	query.Scope = strings.TrimSpace(query.Scope)
	query.SelectedNoteID = strings.TrimSpace(query.SelectedNoteID)
	query.Sort = strings.TrimSpace(query.Sort)
	if query.Kind != "" && query.Kind != "all" && !domain.ValidNoteKind(query.Kind) {
		return domain.NoteListResult{}, domain.ErrNoteInvalid
	}
	if query.Unplaced {
		if query.Placed == "placed" {
			return domain.NoteListResult{}, domain.ErrNoteInvalid
		}
		query.Placed = "unplaced"
	}
	switch query.Placed {
	case "", "all", "placed", "unplaced":
	default:
		return domain.NoteListResult{}, domain.ErrNoteInvalid
	}
	if query.WorkspaceID != "" && !domain.ValidID(query.WorkspaceID, domain.MaxNoteIDLength) {
		return domain.NoteListResult{}, domain.ErrNoteInvalid
	}
	switch query.Scope {
	case "", "all", "related":
	default:
		return domain.NoteListResult{}, domain.ErrNoteInvalid
	}
	if query.SelectedNoteID != "" && !domain.ValidID(query.SelectedNoteID, domain.MaxNoteIDLength) {
		return domain.NoteListResult{}, domain.ErrNoteInvalid
	}
	tagIDs, ok := normalizeIDList(query.TagIDs, domain.MaxIDLength)
	if !ok {
		return domain.NoteListResult{}, domain.ErrNoteInvalid
	}
	query.TagIDs = tagIDs
	switch query.Sort {
	case "", "updated", "created", "title":
	default:
		return domain.NoteListResult{}, domain.ErrNoteInvalid
	}
	if query.Offset < 0 {
		return domain.NoteListResult{}, domain.ErrNoteInvalid
	}
	if query.Limit == 0 {
		query.Limit = domain.DefaultNoteLimit
	}
	if query.Limit < 0 || query.Limit > domain.MaxNoteLimit {
		return domain.NoteListResult{}, domain.ErrNoteInvalid
	}
	if query.Query != "" {
		stale, err := s.searchIndexIsStale(ctx)
		if err != nil {
			return domain.NoteListResult{}, err
		}
		if stale {
			if err := s.syncSearchIndex(ctx); err != nil {
				return domain.NoteListResult{}, err
			}
		}
	}
	var out domain.NoteListResult
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		out, err = listNotesTx(ctx, tx, query)
		return err
	})
	if err != nil {
		return domain.NoteListResult{}, err
	}
	if out.Notes == nil {
		out.Notes = []domain.NoteSummary{}
	}
	return out, nil
}

func (s *Store) GetNoteInfo(ctx context.Context, id string) (domain.NoteInfo, error) {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxNoteIDLength) {
		return domain.NoteInfo{}, domain.ErrNoteInvalid
	}
	var out domain.NoteInfo
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		out, err = getNoteInfoTx(ctx, tx, id)
		return err
	})
	return out, err
}

func (s *Store) UpdateNote(ctx context.Context, id string, request domain.UpdateNoteRequest) (domain.Note, error) {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxNoteIDLength) || request.ExpectedRevision < 1 {
		return domain.Note{}, domain.ErrNoteInvalid
	}
	if _, err := domain.ParseDocument(request.Document); err != nil {
		return domain.Note{}, domain.ErrNoteInvalid
	}
	var out domain.Note
	err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
		var prevDoc string
		var prevRevision int
		var prevUpdatedAt string
		prevErr := tx.QueryRowContext(ctx,
			`SELECT document_state,revision,updated_at FROM canvas_notes WHERE id=? AND revision=? AND deleted_at IS NULL`,
			id, request.ExpectedRevision,
		).Scan(&prevDoc, &prevRevision, &prevUpdatedAt)
		if prevErr != nil && !errors.Is(prevErr, sql.ErrNoRows) {
			return prevErr
		}
		hasPrev := prevErr == nil

		if hasPrev && prevDoc != string(request.Document) && strings.TrimSpace(prevDoc) != "" {
			if err := recordNoteRevisionTx(ctx, tx, id, prevRevision, prevDoc, prevUpdatedAt); err != nil {
				return err
			}
		}

		now := sqlite.NowUTC()
		value, err := noteFromRow(tx.QueryRowContext(ctx, `
			UPDATE canvas_notes
			SET document_state=?,revision=revision+1,updated_at=?
			WHERE id=? AND revision=? AND deleted_at IS NULL
			RETURNING `+noteColumns,
			string(request.Document), now, id, request.ExpectedRevision,
		))
		if errors.Is(err, domain.ErrNoteNotFound) {
			current, lookupErr := getNoteTx(ctx, tx, id)
			if errors.Is(lookupErr, domain.ErrNoteNotFound) {
				return domain.ErrNoteNotFound
			}
			if lookupErr == nil && current.DeletedAt != "" {
				return domain.ErrNoteTrashed
			}
			return domain.ErrNoteConflict
		}
		if err != nil {
			return err
		}
		if err := syncNoteReferencesTx(ctx, tx, id, value.Document); err != nil {
			return err
		}
		if err := syncNoteJournalEntryTx(ctx, tx, id, value.Kind, value.Document); err != nil {
			return err
		}
		out = value
		return nil
	})
	if err == nil {
		s.enqueueKnowledgeIngest(id)
	}
	return out, err
}

func recordNoteRevisionTx(ctx context.Context, tx sqlite.DBTX, noteID string, revision int, documentState string, createdAt string) error {
	if _, err := tx.ExecContext(ctx,
		`INSERT OR IGNORE INTO note_revisions(note_id,revision,document_state,created_at) VALUES (?,?,?,?)`,
		noteID, revision, documentState, createdAt,
	); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx,
		`DELETE FROM note_revisions WHERE note_id=? AND id NOT IN (SELECT id FROM note_revisions WHERE note_id=? ORDER BY revision DESC LIMIT ?)`,
		noteID, noteID, maxNoteRevisionsPerNote,
	)
	return err
}

func (s *Store) ListNoteRevisions(ctx context.Context, noteID string) ([]domain.NoteRevision, error) {
	noteID = strings.TrimSpace(noteID)
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) {
		return nil, domain.ErrNoteInvalid
	}
	var out []domain.NoteRevision
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		if _, err := getNoteTx(ctx, tx, noteID); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx,
			`SELECT id,note_id,revision,document_state,created_at FROM note_revisions WHERE note_id=? ORDER BY revision DESC, id DESC LIMIT ?`,
			noteID, maxNoteRevisionsPerNote,
		)
		if err != nil {
			return err
		}
		defer rows.Close()

		items := []domain.NoteRevision{}
		for rows.Next() {
			var item domain.NoteRevision
			var docState string
			if err := rows.Scan(&item.ID, &item.NoteID, &item.Revision, &docState, &item.CreatedAt); err != nil {
				return err
			}
			item.Document = json.RawMessage(docState)
			summary := domain.SummarizeDocument(item.Document)
			item.Label = summary.Label
			item.Excerpt = summary.Excerpt
			items = append(items, item)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		out = items
		return nil
	})
	if err != nil {
		return nil, err
	}
	if out == nil {
		out = []domain.NoteRevision{}
	}
	return out, nil
}

func (s *Store) RestoreNoteRevision(ctx context.Context, noteID string, revisionID int64) (domain.Note, error) {
	noteID = strings.TrimSpace(noteID)
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) || revisionID <= 0 {
		return domain.Note{}, domain.ErrNoteInvalid
	}
	var out domain.Note
	err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
		current, err := getNoteTx(ctx, tx, noteID)
		if err != nil {
			return err
		}
		if current.DeletedAt != "" {
			return domain.ErrNoteTrashed
		}
		var targetDoc string
		err = tx.QueryRowContext(ctx,
			`SELECT document_state FROM note_revisions WHERE id=? AND note_id=?`,
			revisionID, noteID,
		).Scan(&targetDoc)
		if errors.Is(err, sql.ErrNoRows) {
			return domain.ErrNoteNotFound
		}
		if err != nil {
			return err
		}
		upgradedDoc, _, upgradeErr := domain.UpgradeDocumentToV2(json.RawMessage(targetDoc))
		if upgradeErr != nil {
			return domain.ErrNoteInvalid
		}
		if err := recordNoteRevisionTx(ctx, tx, noteID, current.Revision, string(current.Document), current.UpdatedAt); err != nil {
			return err
		}
		now := sqlite.NowUTC()
		value, err := noteFromRow(tx.QueryRowContext(ctx, `
			UPDATE canvas_notes
			SET document_state=?,revision=revision+1,updated_at=?
			WHERE id=? AND deleted_at IS NULL
			RETURNING `+noteColumns,
			string(upgradedDoc), now, noteID,
		))
		if err != nil {
			return err
		}
		if err := syncNoteReferencesTx(ctx, tx, noteID, value.Document); err != nil {
			return err
		}
		if err := syncNoteJournalEntryTx(ctx, tx, noteID, value.Kind, value.Document); err != nil {
			return err
		}
		if err := invalidateNoteSearchTx(ctx, tx, noteID); err != nil {
			return err
		}
		out = value
		return nil
	})
	if err == nil {
		s.enqueueKnowledgeIngest(noteID)
	}
	return out, err
}

// CreateNoteInstance parses the Excalidraw scene once at ingress and executes
// idempotency replay, Note creation, Instance placement, and Canvas update
// inside one serialized write transaction.
func (s *Store) CreateNoteInstance(ctx context.Context, workspaceID string, request domain.CreateNoteInstanceRequest) (domain.CreateNoteInstanceResult, error) {
	return s.CreateNoteInstanceWithOptions(ctx, workspaceID, request, false)
}

func (s *Store) CreateNoteInstanceWithOptions(ctx context.Context, workspaceID string, request domain.CreateNoteInstanceRequest, minimalAck bool) (domain.CreateNoteInstanceResult, error) {
	workspaceID = strings.TrimSpace(workspaceID)
	if !domain.ValidID(workspaceID, domain.MaxNoteIDLength) ||
		!domain.ValidID(request.ClientRequestID, domain.MaxRequestIDLength) ||
		!domain.ValidID(request.ClientInstanceID, domain.MaxInstanceIDLength) ||
		!domain.ValidID(request.ElementID, domain.MaxInstanceIDLength) ||
		request.ExpectedCanvasVersion < 1 ||
		!domain.ValidateGeometry(request.X, request.Y, request.Width, request.Height) {
		return domain.CreateNoteInstanceResult{}, domain.ErrNoteInvalid
	}
	noteID := request.ClientNoteID
	newKind := ""
	if request.ExistingNoteID != "" {
		if !domain.ValidID(request.ExistingNoteID, domain.MaxNoteIDLength) {
			return domain.CreateNoteInstanceResult{}, domain.ErrNoteInvalid
		}
		noteID = request.ExistingNoteID
	} else {
		if !domain.ValidID(request.ClientNoteID, domain.MaxNoteIDLength) {
			return domain.CreateNoteInstanceResult{}, domain.ErrNoteInvalid
		}
		newKind = domain.NormalizeNoteKind(strings.TrimSpace(request.Kind))
		if !domain.ValidNoteKind(newKind) {
			return domain.CreateNoteInstanceResult{}, domain.ErrNoteInvalid
		}
		if len(bytes.TrimSpace(request.Document)) == 0 {
			request.Document = domain.EmptyDocV2()
		}
		if _, err := domain.ParseDocument(request.Document); err != nil {
			return domain.CreateNoteInstanceResult{}, domain.ErrNoteInvalid
		}
	}
	scene, err := domain.ParseScene(request.Canvas)
	if err != nil || !scene.HasReference(request.ElementID, noteID, request.ClientInstanceID) {
		return domain.CreateNoteInstanceResult{}, domain.ErrNoteInvalid
	}

	var out domain.CreateNoteInstanceResult
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		if replay, found, err := getCreateNoteRequestTx(ctx, tx, workspaceID, request.ClientRequestID); err != nil {
			return err
		} else if found {
			if replay.Note.ID != noteID || replay.Instance.ID != request.ClientInstanceID {
				return domain.ErrNoteConflict
			}
			var canvas domain.CanvasState
			if minimalAck {
				if err := tx.QueryRowContext(ctx, `SELECT version, updated_at FROM workspace_canvas WHERE workspace_id=?`, workspaceID).Scan(&canvas.Version, &canvas.UpdatedAt); err != nil {
					if errors.Is(err, sql.ErrNoRows) {
						return domain.ErrWorkspaceNotFound
					}
					return err
				}
			} else {
				canvas, err = getCanvasStateTx(ctx, tx, workspaceID)
				if err != nil {
					return err
				}
			}
			replay.Canvas = canvas
			out = replay
			return nil
		}

		var canonical domain.Note
		var err error
		now := sqlite.NowUTC()
		if request.ExistingNoteID == "" {
			canonical = domain.Note{
				ID: request.ClientNoteID, SchemaVersion: domain.NoteSchemaVersion, Kind: newKind, Revision: 1,
				Document: request.Document, CreatedAt: now, UpdatedAt: now,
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
			if err := syncNoteJournalEntryTx(ctx, tx, canonical.ID, canonical.Kind, canonical.Document); err != nil {
				return err
			}
		} else {
			canonical, err = getNoteTx(ctx, tx, request.ExistingNoteID)
			if err != nil {
				return err
			}
			if canonical.DeletedAt != "" {
				return domain.ErrNoteTrashed
			}
		}

		instance := domain.NoteInstance{
			ID: request.ClientInstanceID, NoteID: canonical.ID, WorkspaceID: workspaceID,
			ElementID: request.ElementID, X: request.X, Y: request.Y, Width: request.Width,
			Height: request.Height, Compact: request.Compact, CreatedAt: now, UpdatedAt: now,
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO canvas_note_instances(id,note_id,workspace_id,element_id,x,y,width,height,compact,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
			instance.ID, instance.NoteID, instance.WorkspaceID, instance.ElementID, instance.X, instance.Y, instance.Width, instance.Height, sqlite.BoolInt(instance.Compact), instance.CreatedAt, instance.UpdatedAt,
		); err != nil {
			return normalizeNoteWriteError(err)
		}

		state, err := applyCanvasWithOptionsTx(ctx, tx, workspaceID, request.ExpectedCanvasVersion, scene, minimalAck)
		if err != nil {
			return err
		}
		if scene.LiveInstanceIDs(canonical.ID)[instance.ID] {
			if _, err := tx.ExecContext(ctx,
				`INSERT INTO canvas_note_create_requests(workspace_id,client_request_id,note_id,instance_id,canvas_version,created_at) VALUES (?,?,?,?,?,?)`,
				workspaceID, request.ClientRequestID, canonical.ID, instance.ID, state.Version, now,
			); err != nil {
				return err
			}
		}
		out = domain.CreateNoteInstanceResult{Note: canonical, Instance: instance, Canvas: state}
		return nil
	})
	return out, err
}

func (s *Store) DeleteNoteInstance(ctx context.Context, workspaceID, instanceID string, request domain.DeleteNoteInstanceRequest) (domain.CanvasState, error) {
	return s.DeleteNoteInstanceWithOptions(ctx, workspaceID, instanceID, request, false)
}

func (s *Store) DeleteNoteInstanceWithOptions(ctx context.Context, workspaceID, instanceID string, request domain.DeleteNoteInstanceRequest, minimalAck bool) (domain.CanvasState, error) {
	workspaceID = strings.TrimSpace(workspaceID)
	instanceID = strings.TrimSpace(instanceID)
	if !domain.ValidID(workspaceID, domain.MaxNoteIDLength) || !domain.ValidID(instanceID, domain.MaxInstanceIDLength) || request.ExpectedCanvasVersion < 1 {
		return domain.CanvasState{}, domain.ErrNoteInvalid
	}
	scene, err := domain.ParseScene(request.Canvas)
	if err != nil {
		return domain.CanvasState{}, domain.ErrNoteInvalid
	}
	var out domain.CanvasState
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		instance, err := getNoteInstanceTx(ctx, tx, workspaceID, instanceID)
		if err != nil {
			return err
		}
		result, err := tx.ExecContext(ctx, `DELETE FROM canvas_note_instances WHERE workspace_id=? AND id=?`, workspaceID, instanceID)
		if err != nil {
			return err
		}
		if count, err := result.RowsAffected(); err != nil {
			return err
		} else if count != 1 {
			return domain.ErrNoteNotFound
		}
		if err := invalidateNoteSearchTx(ctx, tx, instance.NoteID); err != nil {
			return err
		}
		out, err = applyCanvasWithOptionsTx(ctx, tx, workspaceID, request.ExpectedCanvasVersion, scene, minimalAck)
		return err
	})
	return out, err
}

func (s *Store) DeleteEmptyNote(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxNoteIDLength) {
		return domain.ErrNoteInvalid
	}
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
		value, err := getNoteTx(ctx, tx, id)
		if err != nil {
			return err
		}
		if !domain.IsEmptyDocument(value.Document) {
			return domain.ErrNoteNotEmpty
		}
		placements, err := listNotePlacementsTx(ctx, tx, id)
		if err != nil {
			return err
		}
		liveByWorkspace := map[string]map[string]bool{}
		for _, placement := range placements {
			live, seen := liveByWorkspace[placement.WorkspaceID]
			if !seen {
				canvas, err := getCanvasStateTx(ctx, tx, placement.WorkspaceID)
				if err != nil {
					return err
				}
				parsed, err := domain.ParseSceneData(canvas.Canvas.Data)
				if err != nil {
					return err
				}
				live = parsed.LiveInstanceIDs(id)
				liveByWorkspace[placement.WorkspaceID] = live
			}
			if live[placement.ID] {
				return domain.ErrNoteInUse
			}
		}
		return deleteNoteTx(ctx, tx, id)
	})
}

func (s *Store) TrashNote(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxNoteIDLength) {
		return domain.ErrNoteInvalid
	}
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
		now := sqlite.NowUTC()
		result, err := tx.ExecContext(ctx, `UPDATE canvas_notes SET deleted_at=? WHERE id=? AND deleted_at IS NULL`, now, id)
		if err != nil {
			return err
		}
		count, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if count == 1 {
			if _, err := tx.ExecContext(ctx, `DELETE FROM note_references WHERE source_note_id=?`, id); err != nil {
				return err
			}
			return invalidateNoteSearchTx(ctx, tx, id)
		}
		if _, lookupErr := getNoteTx(ctx, tx, id); lookupErr != nil {
			return lookupErr
		}
		return domain.ErrNoteTrashed
	})
}

func (s *Store) BatchTrashNotes(ctx context.Context, noteIDs []string) error {
	normalized, ok := normalizeIDList(noteIDs, domain.MaxNoteIDLength)
	if !ok || len(normalized) == 0 {
		return domain.ErrNoteInvalid
	}
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
		for _, id := range normalized {
			note, err := getNoteTx(ctx, tx, id)
			if err != nil {
				return err
			}
			if note.DeletedAt != "" {
				return domain.ErrNoteTrashed
			}
		}
		now := sqlite.NowUTC()
		for _, id := range normalized {
			if _, err := tx.ExecContext(ctx, `UPDATE canvas_notes SET deleted_at=? WHERE id=? AND deleted_at IS NULL`, now, id); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM note_references WHERE source_note_id=?`, id); err != nil {
				return err
			}
			if err := invalidateNoteSearchTx(ctx, tx, id); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) ListTrashedNotes(ctx context.Context) ([]domain.TrashedNote, error) {
	items := []domain.TrashedNote{}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT n.id, n.kind, n.document_state, n.deleted_at,
			  (SELECT COUNT(1) FROM canvas_note_instances i INNER JOIN projects p ON p.id = i.workspace_id WHERE i.note_id = n.id)
			FROM canvas_notes n
			WHERE n.deleted_at IS NOT NULL
			ORDER BY n.deleted_at DESC, n.id ASC`)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var id, kind, docStr, deletedAt string
			var placementCount int
			if err := rows.Scan(&id, &kind, &docStr, &deletedAt, &placementCount); err != nil {
				return err
			}
			parsed := domain.SummarizeDocument(json.RawMessage(docStr))
			items = append(items, domain.TrashedNote{
				ID:             id,
				Kind:           domain.NormalizeNoteKind(kind),
				Label:          parsed.Label,
				Excerpt:        parsed.Excerpt,
				DeletedAt:      deletedAt,
				PlacementCount: placementCount,
			})
		}
		return rows.Err()
	})
	return items, err
}

func (s *Store) RestoreTrashedNote(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxNoteIDLength) {
		return domain.ErrNoteInvalid
	}
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `UPDATE canvas_notes SET deleted_at=NULL WHERE id=? AND deleted_at IS NOT NULL`, id)
		if err != nil {
			return err
		}
		count, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if count != 1 {
			return domain.ErrNoteNotFound
		}
		note, err := getNoteTx(ctx, tx, id)
		if err != nil {
			return err
		}
		if err := syncNoteReferencesTx(ctx, tx, id, note.Document); err != nil {
			return err
		}
		if err := syncNoteJournalEntryTx(ctx, tx, id, note.Kind, note.Document); err != nil {
			return err
		}
		return invalidateNoteSearchTx(ctx, tx, id)
	})
}

func (s *Store) DeleteTrashedNote(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	if !domain.ValidID(id, domain.MaxNoteIDLength) {
		return domain.ErrNoteInvalid
	}
	err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
		var isTrashed int
		err := tx.QueryRowContext(ctx, `SELECT CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END FROM canvas_notes WHERE id=?`, id).Scan(&isTrashed)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && isTrashed == 0) {
			return domain.ErrNoteNotFound
		}
		if err != nil {
			return err
		}
		return deleteNoteTx(ctx, tx, id)
	})
	if err == nil {
		_ = s.GCUnreferencedAssetBlobs(ctx)
	}
	return err
}

// --- internal note SQL helpers ---

func normalizeNoteWriteError(err error) error {
	if sqlite.IsConstraintError(err) {
		return domain.ErrNoteConflict
	}
	return err
}

func noteFromRow(row sqlite.Scanner) (domain.Note, error) {
	var value domain.Note
	var document string
	var deletedAt sql.NullString
	err := row.Scan(&value.ID, &value.SchemaVersion, &value.Kind, &document, &value.Revision, &value.CreatedAt, &value.UpdatedAt, &deletedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Note{}, domain.ErrNoteNotFound
	}
	if err != nil {
		return domain.Note{}, err
	}
	value.Kind = domain.NormalizeNoteKind(value.Kind)
	value.Document = json.RawMessage(document)
	if deletedAt.Valid {
		value.DeletedAt = deletedAt.String
	}
	return value, nil
}

func getNoteTx(ctx context.Context, db sqlite.DBTX, id string) (domain.Note, error) {
	return noteFromRow(db.QueryRowContext(ctx, `SELECT `+noteColumns+` FROM canvas_notes WHERE id=?`, id))
}

func getNoteInstanceTx(ctx context.Context, db sqlite.DBTX, workspaceID, id string) (domain.NoteInstance, error) {
	var value domain.NoteInstance
	var compact int
	err := db.QueryRowContext(ctx,
		`SELECT id,note_id,workspace_id,element_id,x,y,width,height,compact,created_at,updated_at FROM canvas_note_instances WHERE workspace_id=? AND id=?`,
		workspaceID, id,
	).Scan(&value.ID, &value.NoteID, &value.WorkspaceID, &value.ElementID, &value.X, &value.Y, &value.Width, &value.Height, &compact, &value.CreatedAt, &value.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.NoteInstance{}, domain.ErrNoteNotFound
	}
	value.Compact = compact != 0
	return value, err
}

func getCreateNoteRequestTx(ctx context.Context, tx sqlite.DBTX, workspaceID, requestID string) (domain.CreateNoteInstanceResult, bool, error) {
	var noteID, instanceID string
	err := tx.QueryRowContext(ctx, `SELECT note_id,instance_id FROM canvas_note_create_requests WHERE workspace_id=? AND client_request_id=?`, workspaceID, requestID).Scan(&noteID, &instanceID)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.CreateNoteInstanceResult{}, false, nil
	}
	if err != nil {
		return domain.CreateNoteInstanceResult{}, false, err
	}
	canonical, err := getNoteTx(ctx, tx, noteID)
	if err != nil {
		return domain.CreateNoteInstanceResult{}, false, fmt.Errorf("load replay note: %w", err)
	}
	instance, err := getNoteInstanceTx(ctx, tx, workspaceID, instanceID)
	if err != nil {
		return domain.CreateNoteInstanceResult{}, false, fmt.Errorf("load replay instance: %w", err)
	}
	return domain.CreateNoteInstanceResult{Note: canonical, Instance: instance}, true, nil
}

func listNotePlacementsTx(ctx context.Context, db sqlite.DBTX, noteID string) ([]domain.NoteInstance, error) {
	rows, err := db.QueryContext(ctx,
		`SELECT id,note_id,workspace_id,element_id,x,y,width,height,compact,created_at,updated_at FROM canvas_note_instances WHERE note_id=? ORDER BY id`,
		noteID,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	placements := []domain.NoteInstance{}
	for rows.Next() {
		var value domain.NoteInstance
		var compact int
		if err := rows.Scan(&value.ID, &value.NoteID, &value.WorkspaceID, &value.ElementID, &value.X, &value.Y, &value.Width, &value.Height, &compact, &value.CreatedAt, &value.UpdatedAt); err != nil {
			return nil, err
		}
		value.Compact = compact != 0
		placements = append(placements, value)
	}
	return placements, rows.Err()
}

func deleteNoteTx(ctx context.Context, tx sqlite.DBTX, noteID string) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM canvas_note_instances WHERE note_id=?`, noteID); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM canvas_notes WHERE id=?`, noteID)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count != 1 {
		return domain.ErrNoteNotFound
	}
	return nil
}

func syncNoteGeometryTx(ctx context.Context, tx sqlite.DBTX, workspaceID string, placements []domain.CanvasPlacement, updatedAt string) (bool, error) {
	liveByInstance := make(map[string]string, len(placements))
	liveByElement := make(map[string]string, len(placements))
	for _, placement := range placements {
		if placement.InstanceID != "" && placement.NoteID != "" {
			liveByInstance[placement.InstanceID] = placement.NoteID
		}
		if placement.ElementID != "" && placement.NoteID != "" {
			liveByElement[placement.ElementID] = placement.NoteID
		}
	}

	type existingInstance struct {
		id        string
		noteID    string
		elementID string
		x         float64
		y         float64
		width     float64
		height    float64
		compact   int
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, note_id, element_id, x, y, width, height, compact FROM canvas_note_instances WHERE workspace_id=?`, workspaceID)
	if err != nil {
		return false, err
	}
	var stale []existingInstance
	existingByInstance := make(map[string]existingInstance, len(placements))
	existingByElement := make(map[string]existingInstance, len(placements))
	for rows.Next() {
		var item existingInstance
		if err := rows.Scan(&item.id, &item.noteID, &item.elementID, &item.x, &item.y, &item.width, &item.height, &item.compact); err != nil {
			_ = rows.Close()
			return false, err
		}
		matchedByInstance := liveByInstance[item.id] == item.noteID
		matchedByElement := item.elementID != "" && liveByElement[item.elementID] == item.noteID
		if !matchedByInstance && !matchedByElement {
			stale = append(stale, item)
			continue
		}
		existingByInstance[item.id] = item
		if item.elementID != "" {
			existingByElement[item.elementID] = item
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return false, err
	}
	if err := rows.Close(); err != nil {
		return false, err
	}

	membershipChanged := len(stale) > 0
	invalidatedNotes := make(map[string]bool, len(stale))
	for _, item := range stale {
		if !invalidatedNotes[item.noteID] {
			invalidatedNotes[item.noteID] = true
			if err := invalidateNoteSearchTx(ctx, tx, item.noteID); err != nil {
				return false, err
			}
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM canvas_note_instances WHERE workspace_id=? AND id=?`, workspaceID, item.id); err != nil {
			return false, err
		}
	}

	for _, placement := range placements {
		if placement.InstanceID == "" || !domain.ValidateGeometry(placement.X, placement.Y, placement.Width, placement.Height) {
			continue
		}
		if existing, ok := existingByInstance[placement.InstanceID]; ok && existing.noteID == placement.NoteID {
			compactUnchanged := placement.Compact == nil || existing.compact == sqlite.BoolInt(*placement.Compact)
			if existing.elementID == placement.ElementID &&
				existing.x == placement.X &&
				existing.y == placement.Y &&
				existing.width == placement.Width &&
				existing.height == placement.Height &&
				compactUnchanged {
				continue
			}
		} else if placement.ElementID != "" {
			if existing, ok := existingByElement[placement.ElementID]; ok && existing.noteID == placement.NoteID {
				compactUnchanged := placement.Compact == nil || existing.compact == sqlite.BoolInt(*placement.Compact)
				if existing.x == placement.X &&
					existing.y == placement.Y &&
					existing.width == placement.Width &&
					existing.height == placement.Height &&
					compactUnchanged {
					continue
				}
			}
		}
		var compact any
		if placement.Compact != nil {
			compact = sqlite.BoolInt(*placement.Compact)
		}
		res, err := tx.ExecContext(ctx,
			`UPDATE canvas_note_instances SET element_id=?,x=?,y=?,width=?,height=?,compact=COALESCE(?,compact),updated_at=? WHERE workspace_id=? AND id=? AND note_id=?`,
			placement.ElementID, placement.X, placement.Y, placement.Width, placement.Height, compact, updatedAt, workspaceID, placement.InstanceID, placement.NoteID,
		)
		if err != nil {
			return false, err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return false, err
		}
		if affected == 0 && strings.TrimSpace(placement.ElementID) != "" {
			resByEl, err := tx.ExecContext(ctx,
				`UPDATE canvas_note_instances SET x=?,y=?,width=?,height=?,compact=COALESCE(?,compact),updated_at=? WHERE workspace_id=? AND element_id=? AND note_id=?`,
				placement.X, placement.Y, placement.Width, placement.Height, compact, updatedAt, workspaceID, placement.ElementID, placement.NoteID,
			)
			if err != nil {
				return false, err
			}
			affected, err = resByEl.RowsAffected()
			if err != nil {
				return false, err
			}
		}
		if affected == 0 &&
			domain.ValidID(placement.InstanceID, domain.MaxInstanceIDLength) &&
			domain.ValidID(placement.NoteID, domain.MaxNoteIDLength) &&
			strings.TrimSpace(placement.ElementID) != "" {
			var active int
			err := tx.QueryRowContext(ctx, `SELECT 1 FROM canvas_notes WHERE id=? AND deleted_at IS NULL`, placement.NoteID).Scan(&active)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return false, err
			}
			if err == nil {
				targetInstanceID := placement.InstanceID
				var existingWS, existingEl string
				lookupErr := tx.QueryRowContext(ctx, `SELECT workspace_id, element_id FROM canvas_note_instances WHERE id=?`, targetInstanceID).Scan(&existingWS, &existingEl)
				if lookupErr == nil {
					if existingWS != workspaceID || existingEl != placement.ElementID {
						targetInstanceID = domain.NewUUIDv4()
					}
				} else if !errors.Is(lookupErr, sql.ErrNoRows) {
					return false, lookupErr
				}
				compactVal := 0
				if placement.Compact != nil {
					compactVal = sqlite.BoolInt(*placement.Compact)
				}
				if _, err := tx.ExecContext(ctx,
					`INSERT INTO canvas_note_instances(id,note_id,workspace_id,element_id,x,y,width,height,compact,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
					targetInstanceID, placement.NoteID, workspaceID, placement.ElementID, placement.X, placement.Y, placement.Width, placement.Height, compactVal, updatedAt, updatedAt,
				); err != nil {
					return false, err
				}
				membershipChanged = true
				if !invalidatedNotes[placement.NoteID] {
					invalidatedNotes[placement.NoteID] = true
					if err := invalidateNoteSearchTx(ctx, tx, placement.NoteID); err != nil {
						return false, err
					}
				}
			}
		}
	}
	return membershipChanged, nil
}

type livePlacementRow struct {
	noteID         string
	instanceID     string
	workspaceID    string
	workspaceTitle string
	elementID      string
	compact        bool
}

func loadLivePlacementsByNoteIDsTx(ctx context.Context, tx sqlite.DBTX, noteIDs []string) (map[string][]livePlacementRow, error) {
	result := make(map[string][]livePlacementRow, len(noteIDs))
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
			SELECT i.note_id, i.id, i.workspace_id, p.title, i.element_id, i.compact
			FROM canvas_note_instances i
			INNER JOIN projects p ON p.id = i.workspace_id
			WHERE i.note_id IN (`+placeholders+`)
			ORDER BY p.updated_at DESC, i.created_at ASC, i.id ASC`, args...)
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var row livePlacementRow
				var compact int
				if err := rows.Scan(&row.noteID, &row.instanceID, &row.workspaceID, &row.workspaceTitle, &row.elementID, &compact); err != nil {
					return err
				}
				row.compact = compact != 0
				result[row.noteID] = append(result[row.noteID], row)
			}
			return rows.Err()
		}(); err != nil {
			return nil, err
		}
	}
	return result, nil
}

type relatedSets struct {
	selectedOutgoing map[string]bool
	selectedIncoming map[string]bool
	workspaceNotes   map[string]bool
	linkedToBoard    map[string]bool
	descendantNotes  map[string]bool
	sharedTagNotes   map[string]bool
}

func loadRelatedSetsTx(ctx context.Context, tx sqlite.DBTX, workspaceID, selectedNoteID string) (relatedSets, error) {
	sets := relatedSets{
		selectedOutgoing: map[string]bool{},
		selectedIncoming: map[string]bool{},
		workspaceNotes:   map[string]bool{},
		linkedToBoard:    map[string]bool{},
		descendantNotes:  map[string]bool{},
		sharedTagNotes:   map[string]bool{},
	}
	if selectedNoteID != "" {
		rows, err := tx.QueryContext(ctx, `
			SELECT r.target_note_id
			FROM note_references r
			INNER JOIN canvas_notes src ON src.id = r.source_note_id AND src.deleted_at IS NULL
			INNER JOIN canvas_notes tgt ON tgt.id = r.target_note_id AND tgt.deleted_at IS NULL
			WHERE r.source_note_id = ?`, selectedNoteID)
		if err != nil {
			return sets, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				_ = rows.Close()
				return sets, err
			}
			sets.selectedOutgoing[id] = true
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return sets, err
		}
		_ = rows.Close()

		rows, err = tx.QueryContext(ctx, `
			SELECT r.source_note_id
			FROM note_references r
			INNER JOIN canvas_notes src ON src.id = r.source_note_id AND src.deleted_at IS NULL
			INNER JOIN canvas_notes tgt ON tgt.id = r.target_note_id AND tgt.deleted_at IS NULL
			WHERE r.target_note_id = ?`, selectedNoteID)
		if err != nil {
			return sets, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				_ = rows.Close()
				return sets, err
			}
			sets.selectedIncoming[id] = true
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return sets, err
		}
		_ = rows.Close()
	}

	if workspaceID != "" {
		rows, err := tx.QueryContext(ctx, `
			SELECT DISTINCT i.note_id
			FROM canvas_note_instances i
			INNER JOIN canvas_notes cn ON cn.id = i.note_id AND cn.deleted_at IS NULL
			WHERE i.workspace_id = ?`, workspaceID)
		if err != nil {
			return sets, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				_ = rows.Close()
				return sets, err
			}
			sets.workspaceNotes[id] = true
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return sets, err
		}
		_ = rows.Close()

		rows, err = tx.QueryContext(ctx, `
			SELECT DISTINCT r.target_note_id
			FROM note_references r
			INNER JOIN canvas_note_instances i ON i.note_id = r.source_note_id
			INNER JOIN canvas_notes cn ON cn.id = i.note_id AND cn.deleted_at IS NULL
			INNER JOIN canvas_notes tgt ON tgt.id = r.target_note_id AND tgt.deleted_at IS NULL
			WHERE i.workspace_id = ?
			UNION
			SELECT DISTINCT r.source_note_id
			FROM note_references r
			INNER JOIN canvas_note_instances i ON i.note_id = r.target_note_id
			INNER JOIN canvas_notes cn ON cn.id = i.note_id AND cn.deleted_at IS NULL
			INNER JOIN canvas_notes src ON src.id = r.source_note_id AND src.deleted_at IS NULL
			WHERE i.workspace_id = ?`, workspaceID, workspaceID)
		if err != nil {
			return sets, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				_ = rows.Close()
				return sets, err
			}
			sets.linkedToBoard[id] = true
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return sets, err
		}
		_ = rows.Close()

		rows, err = tx.QueryContext(ctx, `
			WITH RECURSIVE desc_ws(id) AS (
				SELECT id FROM projects WHERE parent_id = ?
				UNION ALL
				SELECT p.id FROM projects p INNER JOIN desc_ws d ON p.parent_id = d.id
			)
			SELECT DISTINCT i.note_id
			FROM canvas_note_instances i
			INNER JOIN desc_ws d ON d.id = i.workspace_id
			INNER JOIN canvas_notes cn ON cn.id = i.note_id AND cn.deleted_at IS NULL`, workspaceID)
		if err != nil {
			return sets, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				_ = rows.Close()
				return sets, err
			}
			sets.descendantNotes[id] = true
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return sets, err
		}
		_ = rows.Close()
	}

	if selectedNoteID != "" || workspaceID != "" {
		rows, err := tx.QueryContext(ctx, `
			SELECT DISTINCT nt2.note_id
			FROM note_tags nt2
			INNER JOIN canvas_notes cn2 ON cn2.id = nt2.note_id AND cn2.deleted_at IS NULL
			WHERE nt2.tag_id IN (
				SELECT nt.tag_id
				FROM note_tags nt
				INNER JOIN canvas_notes cn ON cn.id = nt.note_id AND cn.deleted_at IS NULL
				WHERE nt.note_id = ?
				UNION
				SELECT nt.tag_id
				FROM note_tags nt
				INNER JOIN canvas_note_instances i ON i.note_id = nt.note_id
				INNER JOIN canvas_notes cn ON cn.id = nt.note_id AND cn.deleted_at IS NULL
				WHERE i.workspace_id = ?
			)`, selectedNoteID, workspaceID)
		if err != nil {
			return sets, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				_ = rows.Close()
				return sets, err
			}
			sets.sharedTagNotes[id] = true
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return sets, err
		}
		_ = rows.Close()
	}
	return sets, nil
}

func (s relatedSets) classify(noteID, selectedNoteID string) (int, string, bool) {
	if selectedNoteID != "" && noteID == selectedNoteID {
		return 0, "", false
	}
	switch {
	case s.selectedIncoming[noteID]:
		return 1, "References selected", true
	case s.selectedOutgoing[noteID]:
		return 1, "Backlink", true
	case s.workspaceNotes[noteID]:
		return 2, "On this workspace", true
	case s.linkedToBoard[noteID]:
		return 3, "Linked to board", true
	case s.descendantNotes[noteID]:
		return 4, "Subtopic", true
	case s.sharedTagNotes[noteID]:
		return 5, "Shared tag", true
	default:
		return 0, "", false
	}
}

func listNotesTx(ctx context.Context, tx sqlite.DBTX, query domain.NoteListQuery) (domain.NoteListResult, error) {
	limit := query.Limit
	if limit <= 0 {
		limit = domain.DefaultNoteLimit
	}
	offset := max(query.Offset, 0)
	filter := strings.TrimSpace(query.Query)
	placedMode := query.Placed
	if query.Unplaced && placedMode == "" {
		placedMode = "unplaced"
	}

	relatedMode := query.Scope == "related"
	var relSets relatedSets
	if relatedMode {
		if query.WorkspaceID == "" && query.SelectedNoteID == "" {
			return domain.NoteListResult{Notes: []domain.NoteSummary{}, Total: 0, HasMore: false}, nil
		}
		var err error
		relSets, err = loadRelatedSetsTx(ctx, tx, query.WorkspaceID, query.SelectedNoteID)
		if err != nil {
			return domain.NoteListResult{}, err
		}
	}

	var ftsMatched map[string]bool
	if filter != "" {
		var err error
		ftsMatched, err = queryFTSMatchedNoteIDsTx(ctx, tx, filter)
		if err != nil {
			return domain.NoteListResult{}, err
		}
	}

	var sb strings.Builder
	sb.WriteString(`SELECT n.id, n.kind, n.document_state, n.created_at, n.updated_at FROM canvas_notes n WHERE n.deleted_at IS NULL`)
	var args []any
	if query.Kind != "" && query.Kind != "all" {
		sb.WriteString(` AND n.kind = ?`)
		args = append(args, query.Kind)
	}
	switch placedMode {
	case "unplaced":
		sb.WriteString(` AND NOT EXISTS (
			SELECT 1 FROM canvas_note_instances i
			INNER JOIN projects p ON p.id = i.workspace_id
			WHERE i.note_id = n.id
		)`)
	case "placed":
		sb.WriteString(` AND EXISTS (
			SELECT 1 FROM canvas_note_instances i
			INNER JOIN projects p ON p.id = i.workspace_id
			WHERE i.note_id = n.id
		)`)
	}
	if !relatedMode && query.WorkspaceID != "" {
		sb.WriteString(` AND EXISTS (
			SELECT 1 FROM canvas_note_instances i
			INNER JOIN projects p ON p.id = i.workspace_id
			WHERE i.note_id = n.id AND i.workspace_id = ?
		)`)
		args = append(args, query.WorkspaceID)
	}
	for _, tagID := range query.TagIDs {
		sb.WriteString(` AND EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag_id = ?)`)
		args = append(args, tagID)
	}
	if query.Sort == "created" && !relatedMode {
		sb.WriteString(` ORDER BY n.created_at DESC, n.id ASC`)
	} else {
		sb.WriteString(` ORDER BY n.updated_at DESC, n.id ASC`)
	}

	rows, err := tx.QueryContext(ctx, sb.String(), args...)
	if err != nil {
		return domain.NoteListResult{}, err
	}
	defer func() { _ = rows.Close() }()
	type rankedSummary struct {
		summary domain.NoteSummary
		tier    int
	}
	ranked := []rankedSummary{}
	for rows.Next() {
		var id, kind, docStr, createdAt, updatedAt string
		if err := rows.Scan(&id, &kind, &docStr, &createdAt, &updatedAt); err != nil {
			return domain.NoteListResult{}, err
		}
		var tier int
		var reason string
		if relatedMode {
			var ok bool
			tier, reason, ok = relSets.classify(id, query.SelectedNoteID)
			if !ok {
				continue
			}
		}
		parsed := domain.SummarizeDocument(json.RawMessage(docStr))
		if filter != "" && !ftsMatched[id] && !domain.MatchesSearchQuery(parsed.PlainText, filter) && !domain.MatchesSearchQuery(parsed.Label, filter) {
			continue
		}
		ranked = append(ranked, rankedSummary{
			tier: tier,
			summary: domain.NoteSummary{
				ID:            id,
				Kind:          domain.NormalizeNoteKind(kind),
				Label:         parsed.Label,
				Excerpt:       parsed.Excerpt,
				WorkspaceIDs:  []string{},
				RelatedReason: reason,
				IsEmpty:       parsed.IsEmpty,
				CreatedAt:     createdAt,
				UpdatedAt:     updatedAt,
			},
		})
	}
	if err := rows.Err(); err != nil {
		return domain.NoteListResult{}, err
	}
	if err := rows.Close(); err != nil {
		return domain.NoteListResult{}, err
	}

	if query.Filter != nil && len(query.Filter.Rules) > 0 && len(ranked) > 0 {
		summaries := make([]domain.NoteSummary, len(ranked))
		for i := range ranked {
			summaries[i] = ranked[i].summary
		}
		keep, err := matchNoteFilterTx(ctx, tx, summaries, query.Filter)
		if err != nil {
			return domain.NoteListResult{}, err
		}
		filtered := ranked[:0]
		for _, item := range ranked {
			if keep[item.summary.ID] {
				filtered = append(filtered, item)
			}
		}
		ranked = filtered
	}

	if relatedMode {
		sort.SliceStable(ranked, func(i, j int) bool {
			if ranked[i].tier != ranked[j].tier {
				return ranked[i].tier < ranked[j].tier
			}
			if ranked[i].summary.UpdatedAt != ranked[j].summary.UpdatedAt {
				return ranked[i].summary.UpdatedAt > ranked[j].summary.UpdatedAt
			}
			return ranked[i].summary.ID < ranked[j].summary.ID
		})
	} else if query.Sort == "title" {
		sort.SliceStable(ranked, func(i, j int) bool {
			li := strings.ToLower(ranked[i].summary.Label)
			lj := strings.ToLower(ranked[j].summary.Label)
			if li != lj {
				return li < lj
			}
			return ranked[i].summary.ID < ranked[j].summary.ID
		})
	}

	total := len(ranked)
	if offset >= total {
		return domain.NoteListResult{Notes: []domain.NoteSummary{}, Total: total, HasMore: false}, nil
	}
	end := min(offset+limit, total)
	page := make([]domain.NoteSummary, end-offset)
	noteIDs := make([]string, end-offset)
	for i := offset; i < end; i++ {
		page[i-offset] = ranked[i].summary
		noteIDs[i-offset] = ranked[i].summary.ID
	}
	hasMore := end < total

	if placedMode != "unplaced" && len(page) > 0 {
		placementsByNote, err := loadLivePlacementsByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return domain.NoteListResult{}, err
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
	}
	if len(page) > 0 {
		tagsByNote, err := loadTagsByNoteIDsTx(ctx, tx, noteIDs)
		if err != nil {
			return domain.NoteListResult{}, err
		}
		for i := range page {
			if tags := tagsByNote[page[i].ID]; len(tags) > 0 {
				page[i].Tags = tags
			}
		}
	}
	return domain.NoteListResult{Notes: page, Total: total, HasMore: hasMore}, nil
}

// matchNoteFilterTx evaluates filter against each card with the Tag Database rule semantics and
// returns the ids that match. Property values are loaded only for the properties the rules name.
func matchNoteFilterTx(ctx context.Context, tx sqlite.DBTX, cards []domain.NoteSummary, filter *domain.TagFilterGroup) (map[string]bool, error) {
	propIDs := []string{}
	seenProp := map[string]bool{}
	for _, rule := range filter.Rules {
		switch rule.Field {
		case "title", "created_at", "updated_at":
			continue
		}
		if !seenProp[rule.Field] && domain.ValidID(rule.Field, domain.MaxIDLength) {
			seenProp[rule.Field] = true
			propIDs = append(propIDs, rule.Field)
		}
	}
	props, err := listTagPropertiesByIDsTx(ctx, tx, propIDs)
	if err != nil {
		return nil, err
	}
	propsByID := make(map[string]domain.TagProperty, len(props))
	hasRelation := false
	for _, p := range props {
		propsByID[p.ID] = p
		hasRelation = hasRelation || p.Kind == "relation"
	}
	values, err := listCardPropertyValuesByPropertyIDsTx(ctx, tx, propIDs)
	if err != nil {
		return nil, err
	}
	valuesByCard := map[string]map[string]any{}
	relationIDs := []string{}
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
		if hasRelation && propsByID[v.PropertyID].Kind == "relation" {
			if arr, ok := parsed.([]any); ok {
				for _, item := range arr {
					if id, ok := item.(string); ok && id != "" && !seenRel[id] {
						seenRel[id] = true
						relationIDs = append(relationIDs, id)
					}
				}
			}
		}
	}
	titles := map[string]string{}
	if len(relationIDs) > 0 {
		if titles, err = loadNoteLabelsByIDsTx(ctx, tx, relationIDs); err != nil {
			return nil, err
		}
	}
	keep := make(map[string]bool, len(cards))
	for _, card := range cards {
		if domain.EvaluateTagFilter(card, valuesByCard[card.ID], propsByID, filter, titles) {
			keep[card.ID] = true
		}
	}
	return keep, nil
}

func getNoteInfoTx(ctx context.Context, tx sqlite.DBTX, targetID string) (domain.NoteInfo, error) {
	if _, err := getNoteTx(ctx, tx, targetID); err != nil {
		return domain.NoteInfo{}, err
	}
	placementsMap, err := loadLivePlacementsByNoteIDsTx(ctx, tx, []string{targetID})
	if err != nil {
		return domain.NoteInfo{}, err
	}
	targetRows := placementsMap[targetID]
	placements := make([]domain.NotePlacementInfo, 0, len(targetRows))
	for _, row := range targetRows {
		placements = append(placements, domain.NotePlacementInfo{
			InstanceID:     row.instanceID,
			WorkspaceID:    row.workspaceID,
			WorkspaceTitle: row.workspaceTitle,
			ElementID:      row.elementID,
			Compact:        row.compact,
		})
	}

	rows, err := tx.QueryContext(ctx, `
		SELECT src.id, src.document_state, r.kind, r.context_excerpt, r.source_block_id, r.target_block_id, r.occurrence_index
		FROM note_references r
		INNER JOIN canvas_notes src ON src.id = r.source_note_id
		WHERE r.target_note_id = ? AND r.source_note_id <> ? AND src.deleted_at IS NULL
		ORDER BY src.updated_at DESC, src.id ASC, r.occurrence_index ASC`, targetID, targetID)
	if err != nil {
		return domain.NoteInfo{}, err
	}
	defer func() { _ = rows.Close() }()
	backlinks := []domain.NoteBacklinkInfo{}
	refNoteIDs := []string{}
	seenRefNotes := map[string]bool{}
	seenBacklink := map[string]bool{}
	for rows.Next() {
		var refID, docStr, kind, excerpt, sourceBlockID, targetBlockID string
		var occurrenceIndex int
		if err := rows.Scan(&refID, &docStr, &kind, &excerpt, &sourceBlockID, &targetBlockID, &occurrenceIndex); err != nil {
			return domain.NoteInfo{}, err
		}
		key := refID + "\x00" + kind + "\x00" + sourceBlockID + "\x00" + targetBlockID + "\x00" + strconv.Itoa(occurrenceIndex)
		if seenBacklink[key] {
			continue
		}
		seenBacklink[key] = true
		if !seenRefNotes[refID] {
			seenRefNotes[refID] = true
			refNoteIDs = append(refNoteIDs, refID)
		}
		label := domain.SummarizeDocument(json.RawMessage(docStr)).Label
		backlinks = append(backlinks, domain.NoteBacklinkInfo{
			NoteID:        refID,
			Label:         label,
			Kind:          kind,
			Excerpt:       excerpt,
			SourceBlockID: sourceBlockID,
			TargetBlockID: targetBlockID,
		})
	}
	if err := rows.Err(); err != nil {
		return domain.NoteInfo{}, err
	}
	if err := rows.Close(); err != nil {
		return domain.NoteInfo{}, err
	}

	if len(refNoteIDs) > 0 {
		refPlacements, err := loadLivePlacementsByNoteIDsTx(ctx, tx, refNoteIDs)
		if err != nil {
			return domain.NoteInfo{}, err
		}
		for i := range backlinks {
			if list := refPlacements[backlinks[i].NoteID]; len(list) > 0 {
				backlinks[i].WorkspaceID = list[0].workspaceID
				backlinks[i].WorkspaceTitle = list[0].workspaceTitle
			}
		}
	}

	outRows, err := tx.QueryContext(ctx, `
		SELECT r.target_note_id, r.kind, r.context_excerpt, r.source_block_id, r.target_block_id, r.occurrence_index, tgt.document_state
		FROM note_references r
		LEFT JOIN canvas_notes tgt ON tgt.id = r.target_note_id AND tgt.deleted_at IS NULL
		WHERE r.source_note_id = ?
		ORDER BY r.occurrence_index ASC`, targetID)
	if err != nil {
		return domain.NoteInfo{}, err
	}
	defer func() { _ = outRows.Close() }()
	outgoing := []domain.NoteOutgoingRefInfo{}
	seenOutgoing := map[string]bool{}
	for outRows.Next() {
		var tgtID, kind, excerpt, sourceBlockID, targetBlockID string
		var occurrenceIndex int
		var tgtDoc sql.NullString
		if err := outRows.Scan(&tgtID, &kind, &excerpt, &sourceBlockID, &targetBlockID, &occurrenceIndex, &tgtDoc); err != nil {
			return domain.NoteInfo{}, err
		}
		key := tgtID + "\x00" + kind + "\x00" + sourceBlockID + "\x00" + targetBlockID + "\x00" + strconv.Itoa(occurrenceIndex)
		if seenOutgoing[key] {
			continue
		}
		seenOutgoing[key] = true
		label := ""
		unresolved := !tgtDoc.Valid
		if tgtDoc.Valid {
			label = domain.SummarizeDocument(json.RawMessage(tgtDoc.String)).Label
		}
		outgoing = append(outgoing, domain.NoteOutgoingRefInfo{
			NoteID:        tgtID,
			Label:         label,
			Excerpt:       excerpt,
			Kind:          kind,
			Unresolved:    unresolved,
			SourceBlockID: sourceBlockID,
			TargetBlockID: targetBlockID,
		})
	}
	if err := outRows.Err(); err != nil {
		return domain.NoteInfo{}, err
	}
	if err := outRows.Close(); err != nil {
		return domain.NoteInfo{}, err
	}

	tagsMap, err := loadTagsByNoteIDsTx(ctx, tx, []string{targetID})
	if err != nil {
		return domain.NoteInfo{}, err
	}
	tags := tagsMap[targetID]
	if tags == nil {
		tags = []domain.Tag{}
	}

	return domain.NoteInfo{
		NoteID:     targetID,
		Placements: placements,
		Backlinks:  backlinks,
		Outgoing:   outgoing,
		Tags:       tags,
	}, nil
}

func (s *Store) ListNoteHighlights(ctx context.Context, sourceNoteID string) ([]domain.NoteHighlight, error) {
	sourceNoteID = strings.TrimSpace(sourceNoteID)
	if !domain.ValidID(sourceNoteID, domain.MaxNoteIDLength) {
		return nil, domain.ErrNoteInvalid
	}

	out := []domain.NoteHighlight{}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		if _, err := getNoteTx(ctx, tx, sourceNoteID); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `
			SELECT nh.id, nh.source_note_id, nh.highlight_note_id, nh.kind, nh.color, nh.page, nh.rects_json, nh.timestamp_seconds, nh.quote, nh.crop_asset_src, nh.source_asset_id, nh.source_sha256, nh.quote_prefix, nh.quote_suffix, (SELECT a.blob_sha256 FROM workspace_assets a WHERE a.id=nh.source_asset_id ORDER BY a.staged ASC, a.created_at ASC LIMIT 1), nh.created_at, hn.document_state
			FROM note_highlights nh
			INNER JOIN canvas_notes hn ON hn.id = nh.highlight_note_id
			WHERE nh.source_note_id=? AND hn.deleted_at IS NULL
			ORDER BY nh.page ASC, nh.timestamp_seconds ASC, nh.created_at ASC
		`, sourceNoteID)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()

		for rows.Next() {
			item, err := scanNoteHighlightRow(rows)
			if err != nil {
				return err
			}
			out = append(out, item)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func scanNoteHighlightRow(row sqlite.Scanner) (domain.NoteHighlight, error) {
	var item domain.NoteHighlight
	var rectsJSON, docState string
	var currentSHA sql.NullString
	if err := row.Scan(
		&item.ID, &item.SourceNoteID, &item.HighlightNoteID,
		&item.Kind, &item.Color, &item.Page, &rectsJSON,
		&item.TimestampSeconds, &item.Quote, &item.CropAssetSrc,
		&item.SourceAssetID, &item.SourceSHA256, &item.QuotePrefix, &item.QuoteSuffix, &currentSHA,
		&item.CreatedAt, &docState,
	); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return domain.NoteHighlight{}, domain.ErrNoteNotFound
		}
		return domain.NoteHighlight{}, err
	}
	item.SourceRevision = highlightSourceRevision(item.SourceAssetID, item.SourceSHA256, currentSHA)
	item.Rects = []domain.NoteHighlightRect{}
	if strings.TrimSpace(rectsJSON) != "" {
		if err := json.Unmarshal([]byte(rectsJSON), &item.Rects); err != nil {
			return domain.NoteHighlight{}, err
		}
		if item.Rects == nil {
			item.Rects = []domain.NoteHighlightRect{}
		}
	}
	summary := domain.SummarizeDocument(json.RawMessage(docState))
	item.Label = summary.Label
	item.Excerpt = summary.Excerpt
	return item, nil
}

// highlightSourceRevision compares the pinned anchor revision with the asset's current bytes.
// It only reports; stored geometry is never remapped.
func highlightSourceRevision(assetID, pinnedSHA string, currentSHA sql.NullString) string {
	switch {
	case assetID == "" || pinnedSHA == "":
		return ""
	case !currentSHA.Valid:
		return "missing"
	case currentSHA.String == pinnedSHA:
		return "current"
	default:
		return "changed"
	}
}

func (s *Store) CreateNoteHighlight(ctx context.Context, sourceNoteID string, req domain.CreateNoteHighlightRequest) (domain.CreateNoteHighlightResult, error) {
	sourceNoteID = strings.TrimSpace(sourceNoteID)
	if !domain.ValidID(sourceNoteID, domain.MaxNoteIDLength) {
		return domain.CreateNoteHighlightResult{}, domain.ErrNoteInvalid
	}
	kind := strings.TrimSpace(req.Kind)
	if !domain.ValidNoteHighlightKind(kind) {
		return domain.CreateNoteHighlightResult{}, domain.ErrNoteInvalid
	}
	color := strings.TrimSpace(req.Color)
	if color == "" {
		color = "yellow"
	} else if !domain.ValidNoteHighlightColor(color) {
		return domain.CreateNoteHighlightResult{}, domain.ErrNoteInvalid
	}
	if req.Page < 0 || math.IsNaN(req.TimestampSeconds) || math.IsInf(req.TimestampSeconds, 0) || req.TimestampSeconds < 0 {
		return domain.CreateNoteHighlightResult{}, domain.ErrNoteInvalid
	}
	if !validNoteHighlightRects(req.Rects) {
		return domain.CreateNoteHighlightResult{}, domain.ErrNoteInvalid
	}
	if !domain.ValidHighlightAnchorContext(req.QuotePrefix) || !domain.ValidHighlightAnchorContext(req.QuoteSuffix) ||
		len(req.SourceAssetID) > domain.MaxAssetIDLength {
		return domain.CreateNoteHighlightResult{}, domain.ErrNoteInvalid
	}

	rects := req.Rects
	if rects == nil {
		rects = []domain.NoteHighlightRect{}
	}
	rectsBytes, err := json.Marshal(rects)
	if err != nil {
		return domain.CreateNoteHighlightResult{}, domain.ErrNoteInvalid
	}

	var out domain.CreateNoteHighlightResult
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		sourceNote, err := getNoteTx(ctx, tx, sourceNoteID)
		if err != nil {
			return err
		}
		if sourceNote.DeletedAt != "" {
			return domain.ErrNoteTrashed
		}

		// Pin the source revision: the sha256 of the asset bytes the anchor was made on.
		// An unknown asset id keeps the anchor revision-less rather than failing the highlight.
		sourceAssetID, sourceSHA := "", ""
		if id := strings.TrimSpace(req.SourceAssetID); id != "" {
			var sha string
			err := tx.QueryRowContext(ctx,
				`SELECT blob_sha256 FROM workspace_assets WHERE id=? ORDER BY staged ASC, created_at ASC LIMIT 1`, id,
			).Scan(&sha)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if err == nil {
				sourceAssetID, sourceSHA = id, sha
			}
		}

		highlightID := rand.Text()
		doc := req.Document
		if len(strings.TrimSpace(string(doc))) == 0 {
			doc, err = buildNoteHighlightDocument(sourceNote, kind, highlightID, req)
			if err != nil {
				return err
			}
		}
		parsedDoc, err := domain.ParseDocument(doc)
		if err != nil {
			return domain.ErrNoteInvalid
		}

		now := sqlite.NowUTC()
		canonical := domain.Note{
			ID:            rand.Text(),
			SchemaVersion: domain.NoteSchemaVersion,
			Kind:          domain.NoteKindHighlight,
			Revision:      1,
			Document:      doc,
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

		if _, err := tx.ExecContext(ctx,
			`INSERT INTO note_highlights(id,source_note_id,highlight_note_id,kind,color,page,rects_json,timestamp_seconds,quote,crop_asset_src,source_asset_id,source_sha256,quote_prefix,quote_suffix,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			highlightID, sourceNoteID, canonical.ID, kind, color, req.Page, string(rectsBytes), req.TimestampSeconds, req.Quote, req.CropAssetSrc, sourceAssetID, sourceSHA, req.QuotePrefix, req.QuoteSuffix, now,
		); err != nil {
			return normalizeNoteWriteError(err)
		}

		summary := parsedDoc.Summary()
		out = domain.CreateNoteHighlightResult{
			Highlight: domain.NoteHighlight{
				ID:               highlightID,
				SourceNoteID:     sourceNoteID,
				HighlightNoteID:  canonical.ID,
				Kind:             kind,
				Color:            color,
				Page:             req.Page,
				Rects:            rects,
				TimestampSeconds: req.TimestampSeconds,
				Quote:            req.Quote,
				CropAssetSrc:     req.CropAssetSrc,
				SourceAssetID:    sourceAssetID,
				SourceSHA256:     sourceSHA,
				QuotePrefix:      req.QuotePrefix,
				QuoteSuffix:      req.QuoteSuffix,
				SourceRevision:   highlightSourceRevision(sourceAssetID, sourceSHA, sql.NullString{String: sourceSHA, Valid: sourceAssetID != ""}),
				Label:            summary.Label,
				Excerpt:          summary.Excerpt,
				CreatedAt:        now,
			},
			Note: canonical,
		}
		return nil
	})
	return out, err
}

func (s *Store) UpdateNoteHighlight(ctx context.Context, sourceNoteID, highlightID string, req domain.UpdateNoteHighlightRequest) (domain.NoteHighlight, error) {
	sourceNoteID = strings.TrimSpace(sourceNoteID)
	highlightID = strings.TrimSpace(highlightID)
	if !domain.ValidID(sourceNoteID, domain.MaxNoteIDLength) || !domain.ValidID(highlightID, domain.MaxNoteIDLength) {
		return domain.NoteHighlight{}, domain.ErrNoteInvalid
	}
	color := strings.TrimSpace(req.Color)
	if !domain.ValidNoteHighlightColor(color) {
		return domain.NoteHighlight{}, domain.ErrNoteInvalid
	}

	var out domain.NoteHighlight
	err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx,
			`UPDATE note_highlights SET color=? WHERE id=? AND source_note_id=?`,
			color, highlightID, sourceNoteID,
		)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			return domain.ErrNoteNotFound
		}
		item, err := scanNoteHighlightRow(tx.QueryRowContext(ctx, `
			SELECT nh.id, nh.source_note_id, nh.highlight_note_id, nh.kind, nh.color, nh.page, nh.rects_json, nh.timestamp_seconds, nh.quote, nh.crop_asset_src, nh.source_asset_id, nh.source_sha256, nh.quote_prefix, nh.quote_suffix, (SELECT a.blob_sha256 FROM workspace_assets a WHERE a.id=nh.source_asset_id ORDER BY a.staged ASC, a.created_at ASC LIMIT 1), nh.created_at, hn.document_state
			FROM note_highlights nh
			INNER JOIN canvas_notes hn ON hn.id = nh.highlight_note_id
			WHERE nh.id=? AND nh.source_note_id=?
		`, highlightID, sourceNoteID))
		if err != nil {
			return err
		}
		out = item
		return nil
	})
	return out, err
}

func (s *Store) DeleteNoteHighlight(ctx context.Context, sourceNoteID, highlightID string) error {
	sourceNoteID = strings.TrimSpace(sourceNoteID)
	highlightID = strings.TrimSpace(highlightID)
	if !domain.ValidID(sourceNoteID, domain.MaxNoteIDLength) || !domain.ValidID(highlightID, domain.MaxNoteIDLength) {
		return domain.ErrNoteInvalid
	}
	return s.db.WithTx(ctx, func(tx *sql.Tx) error {
		var highlightNoteID string
		err := tx.QueryRowContext(ctx,
			`SELECT highlight_note_id FROM note_highlights WHERE id=? AND source_note_id=?`,
			highlightID, sourceNoteID,
		).Scan(&highlightNoteID)
		if errors.Is(err, sql.ErrNoRows) {
			return domain.ErrNoteNotFound
		}
		if err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `DELETE FROM note_highlights WHERE id=? AND source_note_id=?`, highlightID, sourceNoteID)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			return domain.ErrNoteNotFound
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE canvas_notes SET deleted_at=COALESCE(deleted_at, ?) WHERE id=?`,
			sqlite.NowUTC(), highlightNoteID,
		); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM note_references WHERE source_note_id=?`, highlightNoteID); err != nil {
			return err
		}
		return invalidateNoteSearchTx(ctx, tx, highlightNoteID)
	})
}

func validNoteHighlightRects(rects []domain.NoteHighlightRect) bool {
	for _, r := range rects {
		for _, v := range []float64{r.X, r.Y, r.Width, r.Height} {
			if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > 1 {
				return false
			}
		}
	}
	return true
}

func buildNoteHighlightDocument(sourceNote domain.Note, kind, highlightID string, req domain.CreateNoteHighlightRequest) (json.RawMessage, error) {
	sourceLabel := strings.TrimSpace(domain.SummarizeDocument(sourceNote.Document).Label)
	if sourceLabel == "" {
		sourceLabel = "Source"
	}
	var parts []string
	if crop := strings.TrimSpace(req.CropAssetSrc); crop != "" {
		parts = append(parts, fmt.Sprintf("![Area highlight](%s)", crop))
	} else if quote := strings.TrimSpace(req.Quote); quote != "" {
		parts = append(parts, quote)
	}
	if annotation := strings.TrimSpace(req.Annotation); annotation != "" {
		parts = append(parts, annotation)
	}
	if kind == "timestamp" {
		sourceLink := fmt.Sprintf("/cards/%s?t=%s&highlightId=%s", sourceNote.ID, strconv.FormatFloat(req.TimestampSeconds, 'f', -1, 64), highlightID)
		parts = append(parts, fmt.Sprintf("Source: [%s](%s)", sourceLabel, sourceLink))
	} else {
		sourceLink := fmt.Sprintf("/cards/%s?page=%d&highlightId=%s", sourceNote.ID, req.Page, highlightID)
		if req.Page > 0 {
			parts = append(parts, fmt.Sprintf("Source: [%s · p. %d](%s)", sourceLabel, req.Page, sourceLink))
		} else {
			parts = append(parts, fmt.Sprintf("Source: [%s](%s)", sourceLabel, sourceLink))
		}
	}

	doc, err := domain.ConvertMarkdownToDocV2(strings.Join(parts, "\n\n"))
	if err != nil {
		return nil, domain.ErrNoteInvalid
	}
	return doc, nil
}
