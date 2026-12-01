package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/store"
)

func TestMapCanvasReadWriteAndOptimisticConcurrency(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "map-canvas.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	api := newAPI(st)

	// Fresh database returns empty Excalidraw map canvas at version 1.
	initialRes := call(t, api, http.MethodGet, "/api/map/canvas", nil)
	expect(t, initialRes, http.StatusOK)
	var initial domain.CanvasState
	if err := json.Unmarshal(initialRes.Body.Bytes(), &initial); err != nil {
		t.Fatal(err)
	}
	if initial.Version != 1 || initial.Canvas.Format != "excalidraw" {
		t.Fatalf("initial map canvas = %+v", initial)
	}

	// Valid scene update advances version to 2 and persists across GET.
	scene := domain.CanvasSnapshot{
		Format:  "excalidraw",
		Version: 1,
		Data:    json.RawMessage(`{"elements":[{"id":"map-tile-1","type":"rectangle","x":120,"y":80,"width":280,"height":204,"customData":{"notespaceWorkspaceShortcut":{"targetWorkspaceId":"ws-1"}}}],"appState":{},"files":{}}`),
	}
	updatedRes := call(t, api, http.MethodPatch, "/api/map/canvas", domain.CanvasUpdate{
		Canvas:  scene,
		Version: 1,
	})
	expect(t, updatedRes, http.StatusOK)
	var updated domain.CanvasState
	if err := json.Unmarshal(updatedRes.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if updated.Version != 2 || !strings.Contains(string(updated.Canvas.Data), "map-tile-1") {
		t.Fatalf("updated map canvas = %+v", updated)
	}

	// Stale version returns 409 Conflict.
	expect(t, call(t, api, http.MethodPatch, "/api/map/canvas", domain.CanvasUpdate{
		Canvas:  scene,
		Version: 1,
	}), http.StatusConflict)

	// Invalid format returns 400 Bad Request.
	expect(t, call(t, api, http.MethodPatch, "/api/map/canvas", domain.CanvasUpdate{
		Canvas:  domain.CanvasSnapshot{Format: "unknown", Version: 1, Data: json.RawMessage(`{}`)},
		Version: 2,
	}), http.StatusBadRequest)

	// GET returns persisted scene and version 2.
	fetchedRes := call(t, api, http.MethodGet, "/api/map/canvas", nil)
	expect(t, fetchedRes, http.StatusOK)
	var fetched domain.CanvasState
	if err := json.Unmarshal(fetchedRes.Body.Bytes(), &fetched); err != nil {
		t.Fatal(err)
	}
	if fetched.Version != 2 || !strings.Contains(string(fetched.Canvas.Data), "ws-1") {
		t.Fatalf("fetched map canvas = %+v", fetched)
	}
}

func TestBackupV7RoundTripPreservesMapCanvasNoteKindAndTrashGroup(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "backup-v7.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	api := newAPI(st)

	// Create a card with kind=source.
	noteRes := call(t, api, http.MethodPost, "/api/notes", map[string]any{
		"kind":     "source",
		"document": map[string]any{"type": "markdown", "text": "# Paper"},
	})
	expect(t, noteRes, http.StatusCreated)
	var createdNote domain.Note
	if err := json.Unmarshal(noteRes.Body.Bytes(), &createdNote); err != nil {
		t.Fatal(err)
	}
	if createdNote.Kind != domain.NoteKindSource {
		t.Fatalf("created note kind = %q, want source", createdNote.Kind)
	}

	// Reject invalid note kind.
	expect(t, call(t, api, http.MethodPost, "/api/notes", map[string]any{
		"kind":     "invalid-kind",
		"document": map[string]any{"type": "markdown", "text": "Bad"},
	}), http.StatusBadRequest)

	// Save map canvas.
	expect(t, call(t, api, http.MethodPatch, "/api/map/canvas", domain.CanvasUpdate{
		Version: 1,
		Canvas: domain.CanvasSnapshot{
			Format:  "excalidraw",
			Version: 1,
			Data:    json.RawMessage(`{"elements":[{"id":"map-1","type":"rectangle"}],"appState":{},"files":{}}`),
		},
	}), http.StatusOK)

	// Create parent + child workspace and cascade-trash them.
	parent := decodeWorkspace(t, call(t, api, http.MethodPost, "/api/workspaces", map[string]string{"title": "Root"}))
	child := decodeWorkspace(t, call(t, api, http.MethodPost, "/api/workspaces", map[string]any{"title": "Sub", "parentId": parent.ID}))
	expect(t, deleteWorkspaceRequest(t, api, "/api/workspaces/"+parent.ID), http.StatusNoContent)

	// Export backup v7.
	backupRes := call(t, api, http.MethodGet, "/api/backup", nil)
	expect(t, backupRes, http.StatusOK)
	zipBytes := backupRes.Body.Bytes()

	// Restore into a fresh store and verify everything round-trips.
	st2, err := store.Open(ctx, filepath.Join(t.TempDir(), "restored-v7.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	if err := st2.RestoreBackupArchive(ctx, zipBytes); err != nil {
		t.Fatalf("RestoreBackupArchive failed: %v", err)
	}

	gotNote, err := st2.GetNote(ctx, createdNote.ID)
	if err != nil || gotNote.Kind != domain.NoteKindSource {
		t.Fatalf("restored note = %+v, err=%v", gotNote, err)
	}
	gotMap, err := st2.GetMapCanvasState(ctx)
	if err != nil || gotMap.Version != 2 || !strings.Contains(string(gotMap.Canvas.Data), "map-1") {
		t.Fatalf("restored map canvas = %+v, err=%v", gotMap, err)
	}
	trashItems, err := st2.ListTrash(ctx)
	if err != nil || len(trashItems) != 2 {
		t.Fatalf("restored trash = %+v, err=%v", trashItems, err)
	}
	restoredParent, err := st2.RestoreTrashedWorkspace(ctx, parent.ID)
	if err != nil || restoredParent.ID != parent.ID {
		t.Fatalf("restored parent from trash = %+v, err=%v", restoredParent, err)
	}
	restoredChild, err := st2.GetWorkspace(ctx, child.ID)
	if err != nil || restoredChild.ParentID == nil || *restoredChild.ParentID != parent.ID {
		t.Fatalf("restored child = %+v, err=%v", restoredChild, err)
	}
}
