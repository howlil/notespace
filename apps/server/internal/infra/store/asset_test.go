package store

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/howlil/notespace/apps/server/internal/domain"
	"path/filepath"
	"testing"
)

// --- merged from asset_lifecycle_test.go ---

func TestPutAssetRejectsNonImageMimeAtStorageBoundary(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "invalid-asset.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Asset validation")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "html", WorkspaceID: workspace.ID, MimeType: "text/html", Data: []byte("<html>")}); !errors.Is(err, domain.ErrAssetInvalid) {
		t.Fatalf("non-image storage error = %v, want invalid", err)
	}
	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "svg", WorkspaceID: workspace.ID, MimeType: "image/svg+xml", Data: []byte("<svg/>")}); !errors.Is(err, domain.ErrAssetInvalid) {
		t.Fatalf("SVG storage error = %v, want invalid (SVG can run script in the same origin)", err)
	}
}

func TestCanvasNoteImageAssetFollowsCanonicalDocument(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-note-asset.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Canvas note image")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "note-image", WorkspaceID: workspace.ID, MimeType: "image/png", Data: []byte("png")}); err != nil {
		t.Fatal(err)
	}
	canvasData := json.RawMessage(`{"elements":[{"id":"note-image-element","isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-image-doc","instanceId":"note-image-instance"}}}],"appState":{},"files":{}}`)
	document := mdDoc("![photo](/api/workspaces/" + workspace.ID + "/assets/note-image)")
	created, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "note-image-request", ClientNoteID: "note-image-doc", ClientInstanceID: "note-image-instance", ElementID: "note-image-element",
		ExpectedCanvasVersion: workspace.CanvasVersion, Document: document,
		Canvas: domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: canvasData}, X: 0, Y: 0, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetAsset(ctx, workspace.ID, "note-image"); err != nil {
		t.Fatalf("note image asset was not retained after create: %v", err)
	}
	emptyCanvas := domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: json.RawMessage(`{"elements":[],"appState":{},"files":{}}`)}
	if _, err := store.DeleteNoteInstance(ctx, workspace.ID, created.Instance.ID, domain.DeleteNoteInstanceRequest{
		ExpectedCanvasVersion: created.Canvas.Version,
		Canvas:                emptyCanvas,
	}); err != nil {
		t.Fatalf("delete note instance: %v", err)
	}
	if _, err := store.GetAsset(ctx, workspace.ID, "note-image"); err != nil {
		t.Fatalf("note image asset was deleted when removing an instance even though the canonical Note still references it: %v", err)
	}
	if _, err := store.UpdateNote(ctx, created.Note.ID, domain.UpdateNoteRequest{Document: domain.EmptyDocV2(), ExpectedRevision: created.Note.Revision}); err != nil {
		t.Fatal(err)
	}
	// Retained while referenced by note_revisions so Undo and Revision Restore never 404.
	if _, err := store.GetAsset(ctx, workspace.ID, "note-image"); err != nil {
		t.Fatalf("note image asset should survive edit while referenced by note_revisions: %v", err)
	}
	if err := store.TrashNote(ctx, created.Note.ID); err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteTrashedNote(ctx, created.Note.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetAsset(ctx, workspace.ID, "note-image"); !errors.Is(err, domain.ErrAssetNotFound) {
		t.Fatalf("permanently deleted note image asset still exists: %v", err)
	}
}

func TestCanvasNoteImageSurvivesOriginWorkspaceTrashAndPermanentDelete(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "shared-note-asset.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	origin, err := store.CreateWorkspace(ctx, "Origin workspace")
	if err != nil {
		t.Fatal(err)
	}
	linked, err := store.CreateWorkspace(ctx, "Linked workspace")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "shared-img", WorkspaceID: origin.ID, MimeType: "image/png", Data: []byte("shared-png")}); err != nil {
		t.Fatal(err)
	}
	document := mdDoc("![shared](/api/workspaces/" + origin.ID + "/assets/shared-img)")
	originCanvas := json.RawMessage(`{"elements":[{"id":"el-origin","isDeleted":false,"customData":{"notespaceNote":{"noteId":"shared-note","instanceId":"inst-origin"}}}],"appState":{},"files":{}}`)
	created, err := store.CreateNoteInstance(ctx, origin.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-origin", ClientNoteID: "shared-note", ClientInstanceID: "inst-origin", ElementID: "el-origin",
		ExpectedCanvasVersion: origin.CanvasVersion, Document: document,
		Canvas: domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: originCanvas}, X: 0, Y: 0, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	linkedCanvas := json.RawMessage(`{"elements":[{"id":"el-linked","isDeleted":false,"customData":{"notespaceNote":{"noteId":"shared-note","instanceId":"inst-linked"}}}],"appState":{},"files":{}}`)
	if _, err := store.CreateNoteInstance(ctx, linked.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-linked", ClientNoteID: "unused", ClientInstanceID: "inst-linked", ExistingNoteID: created.Note.ID, ElementID: "el-linked",
		ExpectedCanvasVersion: linked.CanvasVersion,
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: linkedCanvas}, X: 0, Y: 0, Width: 320, Height: 180,
	}); err != nil {
		t.Fatal(err)
	}

	originLatest, err := store.GetWorkspace(ctx, origin.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.TrashWorkspace(ctx, origin.ID, originLatest.Version); err != nil {
		t.Fatal(err)
	}
	// While origin is in Trash, the Note image referenced via origin.ID must remain readable.
	gotWhileTrashed, err := store.GetAsset(ctx, origin.ID, "shared-img")
	if err != nil || string(gotWhileTrashed.Data) != "shared-png" {
		t.Fatalf("note image while origin workspace in Trash = %+v, err=%v", gotWhileTrashed, err)
	}

	// Permanently deleting the trashed origin workspace re-homes the shared Note asset so linked workspaces keep it.
	if err := store.DeleteTrashedWorkspace(ctx, origin.ID); err != nil {
		t.Fatal(err)
	}
	gotAfterPurge, err := store.GetAsset(ctx, origin.ID, "shared-img")
	if err != nil || string(gotAfterPurge.Data) != "shared-png" {
		t.Fatalf("note image after origin workspace permanently deleted = %+v, err=%v", gotAfterPurge, err)
	}
}

func TestCanvasFileIDOwnsAssetBlob(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-asset.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Canvas image")
	if err != nil {
		t.Fatal(err)
	}
	canvas := domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: json.RawMessage(`{"elements":[{"id":"el-1","type":"image","fileId":"file-1"}],"appState":{},"files":{}}`)}
	state, err := store.UpdateCanvas(ctx, workspace.ID, domain.CanvasUpdate{Canvas: canvas, Version: workspace.CanvasVersion})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "file-1", WorkspaceID: workspace.ID, MimeType: "image/png", Data: []byte("canvas-image")}); err != nil {
		t.Fatal(err)
	}

	emptyCanvas := domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: json.RawMessage(`{"elements":[],"appState":{},"files":{}}`)}
	if _, err := store.UpdateCanvas(ctx, workspace.ID, domain.CanvasUpdate{Canvas: emptyCanvas, Version: state.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetAsset(ctx, workspace.ID, "file-1"); !errors.Is(err, domain.ErrAssetNotFound) {
		t.Fatalf("removed canvas image blob still exists: %v", err)
	}
}

func TestEraserIconAssetCanBeReinsertedAfterCanvasDeletionTombstone(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "eraser-icon-tombstone.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Diagram icons")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "eraser-icon-docker", WorkspaceID: workspace.ID, MimeType: "image/webp", Data: []byte("RIFFxxxxWEBPVP8 ")}); err != nil {
		t.Fatal(err)
	}
	withIcon := domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: json.RawMessage(`{"elements":[{"id":"icon-1","type":"image","fileId":"eraser-icon-docker"}],"appState":{},"files":{}}`)}
	state, err := store.UpdateCanvas(ctx, workspace.ID, domain.CanvasUpdate{Canvas: withIcon, Version: workspace.CanvasVersion})
	if err != nil {
		t.Fatal(err)
	}

	emptyCanvas := domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: json.RawMessage(`{"elements":[],"appState":{},"files":{}}`)}
	if _, err := store.UpdateCanvas(ctx, workspace.ID, domain.CanvasUpdate{Canvas: emptyCanvas, Version: state.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetAsset(ctx, workspace.ID, "eraser-icon-docker"); !errors.Is(err, domain.ErrAssetNotFound) {
		t.Fatalf("expected removed icon asset to be cleaned up, got err=%v", err)
	}

	// Re-inserting a diagram with the same deterministic catalog icon ID must clear the tombstone and succeed.
	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "eraser-icon-docker", WorkspaceID: workspace.ID, MimeType: "image/webp", Data: []byte("RIFFxxxxWEBPVP8 ")}); err != nil {
		t.Fatalf("re-uploading deterministic eraser-icon asset after canvas removal failed: %v", err)
	}
}

// --- merged from asset_validation_test.go ---

func TestPutAssetAtomicallyRejectsMissingWorkspace(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "asset-missing-ws.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	_, err = store.PutAsset(ctx, domain.StoredAsset{
		ID:          "asset-1",
		WorkspaceID: "missing-workspace",
		MimeType:    "image/png",
		Data:        []byte("png"),
	})
	if !errors.Is(err, domain.ErrWorkspaceNotFound) {
		t.Fatalf("PutAsset missing workspace error = %v, want ErrWorkspaceNotFound", err)
	}
}

func TestPutNoteAssetResolvesWorkspaceForUnplacedAndPlacedNotes(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "put-note-asset.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// No workspaces yet -> ErrWorkspaceNotFound when note exists? Wait: note can exist without workspace, or create workspace first.
	// Create two workspaces: ws1 (earliest) and ws2.
	ws1, err := st.CreateWorkspace(ctx, "Earliest Workspace")
	if err != nil {
		t.Fatal(err)
	}
	ws2, err := st.CreateWorkspace(ctx, "Placed Workspace")
	if err != nil {
		t.Fatal(err)
	}

	// Standalone unplaced note -> falls back to earliest surviving workspace (ws1).
	unplaced, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: mdDoc("# Unplaced"),
	})
	if err != nil {
		t.Fatal(err)
	}
	storedUnplaced, err := st.PutNoteAsset(ctx, unplaced.ID, domain.StoredAsset{
		ID:       "img-unplaced",
		MimeType: "image/png",
		Data:     []byte("unplaced-png"),
	})
	if err != nil {
		t.Fatalf("PutNoteAsset unplaced: %v", err)
	}
	if storedUnplaced.WorkspaceID != ws1.ID {
		t.Fatalf("unplaced WorkspaceID = %q, want %q", storedUnplaced.WorkspaceID, ws1.ID)
	}
	gotUnplaced, err := st.GetAsset(ctx, storedUnplaced.WorkspaceID, "img-unplaced")
	if err != nil || string(gotUnplaced.Data) != "unplaced-png" {
		t.Fatalf("GetAsset unplaced = %+v, err=%v", gotUnplaced, err)
	}

	// Placed note in ws2 -> resolves to ws2.
	canvasData := json.RawMessage(`{"elements":[{"id":"el-1","isDeleted":false,"customData":{"notespaceNote":{"noteId":"placed-note","instanceId":"inst-1"}}}],"appState":{},"files":{}}`)
	created, err := st.CreateNoteInstance(ctx, ws2.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "req-placed",
		ClientNoteID:          "placed-note",
		ClientInstanceID:      "inst-1",
		ElementID:             "el-1",
		ExpectedCanvasVersion: ws2.CanvasVersion,
		Document:              mdDoc("# Placed"),
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: canvasData},
		X:                     0,
		Y:                     0,
		Width:                 320,
		Height:                180,
	})
	if err != nil {
		t.Fatal(err)
	}
	storedPlaced, err := st.PutNoteAsset(ctx, created.Note.ID, domain.StoredAsset{
		ID:       "img-placed",
		MimeType: "image/webp",
		Data:     []byte("placed-webp"),
	})
	if err != nil {
		t.Fatalf("PutNoteAsset placed: %v", err)
	}
	if storedPlaced.WorkspaceID != ws2.ID {
		t.Fatalf("placed WorkspaceID = %q, want %q", storedPlaced.WorkspaceID, ws2.ID)
	}

	// Missing note -> ErrNoteNotFound; trashed note -> ErrNoteTrashed.
	if _, err := st.PutNoteAsset(ctx, "missing-note", domain.StoredAsset{ID: "img-x", MimeType: "image/png", Data: []byte("x")}); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("missing note error = %v, want ErrNoteNotFound", err)
	}
	if err := st.TrashNote(ctx, unplaced.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutNoteAsset(ctx, unplaced.ID, domain.StoredAsset{ID: "img-trashed", MimeType: "image/png", Data: []byte("x")}); !errors.Is(err, domain.ErrNoteTrashed) {
		t.Fatalf("trashed note error = %v, want ErrNoteTrashed", err)
	}
}

func TestPutNoteAssetAutoCreatesDefaultWorkspaceWhenEmpty(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "empty-lib-note-asset.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	note, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: mdDoc("# Standalone Card"),
	})
	if err != nil {
		t.Fatal(err)
	}
	stored, err := st.PutNoteAsset(ctx, note.ID, domain.StoredAsset{
		ID:       "standalone-img",
		MimeType: "image/png",
		Data:     []byte("standalone-png"),
	})
	if err != nil {
		t.Fatalf("PutNoteAsset on empty workspace library failed: %v", err)
	}
	if stored.WorkspaceID == "" {
		t.Fatal("expected auto-created workspace ID")
	}
	got, err := st.GetAsset(ctx, stored.WorkspaceID, "standalone-img")
	if err != nil || string(got.Data) != "standalone-png" {
		t.Fatalf("GetAsset after auto-workspace = %+v, err=%v", got, err)
	}
}
