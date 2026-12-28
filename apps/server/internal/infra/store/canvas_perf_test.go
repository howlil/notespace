package store

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func TestGetNotesByIDsBatchAndMissing(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "batch-notes.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	n1, err := s.CreateNote(ctx, domain.CreateNoteRequest{})
	if err != nil {
		t.Fatal(err)
	}
	n2, err := s.CreateNote(ctx, domain.CreateNoteRequest{})
	if err != nil {
		t.Fatal(err)
	}

	res, err := s.GetNotesByIDs(ctx, []string{n1.ID, n2.ID, "missing-note-1", n1.ID})
	if err != nil {
		t.Fatalf("GetNotesByIDs error = %v", err)
	}
	if len(res.Notes) != 2 {
		t.Fatalf("got %d notes, want 2", len(res.Notes))
	}
	if len(res.MissingIDs) != 1 || res.MissingIDs[0] != "missing-note-1" {
		t.Fatalf("missingIds = %v, want [missing-note-1]", res.MissingIDs)
	}

	tooMany := make([]string, domain.MaxBatchGetNoteIDs+1)
	for i := range tooMany {
		tooMany[i] = domain.NewUUIDv4()
	}
	if _, err := s.GetNotesByIDs(ctx, tooMany); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("exceeding MaxBatchGetNoteIDs error = %v, want ErrNoteInvalid", err)
	}
}

func TestUpdateCanvasMinimalAndDiffOnlyNoteGeometrySync(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-perf.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	ws, err := s.CreateWorkspaceWithID(ctx, "ws-perf", "Perf Board", nil)
	if err != nil {
		t.Fatal(err)
	}
	noteCanvasData, _ := json.Marshal(map[string]any{
		"elements": []any{
			map[string]any{
				"id":     "el-note-1",
				"type":   "rectangle",
				"x":      100,
				"y":      120,
				"width":  320,
				"height": 200,
				"customData": map[string]any{
					"notespaceNote": map[string]any{
						"noteId":     "note-1",
						"instanceId": "inst-1",
						"compact":    false,
					},
				},
			},
		},
		"appState": map[string]any{},
		"files":    map[string]any{},
	})
	created, err := s.CreateNoteInstance(ctx, ws.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "req-1",
		ClientNoteID:          "note-1",
		ClientInstanceID:      "inst-1",
		ElementID:             "el-note-1",
		ExpectedCanvasVersion: ws.CanvasVersion,
		X:                     100,
		Y:                     120,
		Width:                 320,
		Height:                200,
		Canvas: domain.CanvasSnapshot{
			Format:  "excalidraw",
			Version: 1,
			Data:    noteCanvasData,
		},
	})
	if err != nil {
		t.Fatalf("CreateNoteInstance error = %v", err)
	}

	// Build initial search index so canvas_note_search_meta has a row for note-1.
	if _, err := s.Search(ctx, "Perf"); err != nil {
		t.Fatalf("Search error = %v", err)
	}
	var metaBefore int
	if err := s.db.ReadPool().QueryRowContext(ctx, `SELECT COUNT(*) FROM canvas_note_search_meta WHERE note_id=?`, created.Note.ID).Scan(&metaBefore); err != nil {
		t.Fatal(err)
	}
	if metaBefore != 1 {
		t.Fatalf("metaBefore = %d, want 1", metaBefore)
	}

	var instUpdatedBefore string
	if err := s.db.ReadPool().QueryRowContext(ctx, `SELECT updated_at FROM canvas_note_instances WHERE id=?`, created.Instance.ID).Scan(&instUpdatedBefore); err != nil {
		t.Fatal(err)
	}

	// Add an unrelated shape while keeping note-1 geometry identical, using minimal ACK.
	updatedCanvasData, _ := json.Marshal(map[string]any{
		"elements": []any{
			map[string]any{
				"id":     "el-note-1",
				"type":   "rectangle",
				"x":      100,
				"y":      120,
				"width":  320,
				"height": 200,
				"customData": map[string]any{
					"notespaceNote": map[string]any{
						"noteId":     "note-1",
						"instanceId": "inst-1",
						"compact":    false,
					},
				},
			},
			map[string]any{
				"id":     "shape-1",
				"type":   "rectangle",
				"x":      500,
				"y":      500,
				"width":  120,
				"height": 80,
			},
		},
		"appState": map[string]any{},
		"files":    map[string]any{},
	})
	ack, err := s.UpdateCanvasMinimal(ctx, ws.ID, domain.CanvasUpdate{
		Version: created.Canvas.Version,
		Canvas: domain.CanvasSnapshot{
			Format:  "excalidraw",
			Version: 1,
			Data:    updatedCanvasData,
		},
	})
	if err != nil {
		t.Fatalf("UpdateCanvasMinimal error = %v", err)
	}
	if ack.Version != created.Canvas.Version+1 {
		t.Fatalf("ack.Version = %d, want %d", ack.Version, created.Canvas.Version+1)
	}
	if len(ack.Canvas.Data) != 0 {
		t.Fatalf("minimal ack unexpectedly returned full canvas data")
	}

	// Unchanged note instance row should not be rewritten and its search meta should remain intact.
	var instUpdatedAfter string
	if err := s.db.ReadPool().QueryRowContext(ctx, `SELECT updated_at FROM canvas_note_instances WHERE id=?`, created.Instance.ID).Scan(&instUpdatedAfter); err != nil {
		t.Fatal(err)
	}
	if instUpdatedAfter != instUpdatedBefore {
		t.Fatalf("unchanged note instance updated_at changed: %q -> %q", instUpdatedBefore, instUpdatedAfter)
	}
	var metaAfter int
	if err := s.db.ReadPool().QueryRowContext(ctx, `SELECT COUNT(*) FROM canvas_note_search_meta WHERE note_id=?`, created.Note.ID).Scan(&metaAfter); err != nil {
		t.Fatal(err)
	}
	if metaAfter != 1 {
		t.Fatalf("metaAfter = %d, want 1 (FTS meta should not be invalidated when note membership is unchanged)", metaAfter)
	}

	// Stale version still returns ErrWorkspaceConflict on minimal ACK path.
	if _, err := s.UpdateCanvasMinimal(ctx, ws.ID, domain.CanvasUpdate{
		Version: created.Canvas.Version,
		Canvas: domain.CanvasSnapshot{
			Format:  "excalidraw",
			Version: 1,
			Data:    updatedCanvasData,
		},
	}); !errors.Is(err, domain.ErrWorkspaceConflict) {
		t.Fatalf("stale UpdateCanvasMinimal error = %v, want ErrWorkspaceConflict", err)
	}
}
