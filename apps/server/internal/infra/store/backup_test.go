package store

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/domain/archive"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// --- merged from library_backup_test.go ---

func TestWorkspaceTrashRestoresIdentityAndAssets(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "trash.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	parent, err := store.CreateWorkspace(ctx, "Distributed Systems")
	if err != nil {
		t.Fatal(err)
	}
	workspace, err := store.CreateWorkspace(ctx, "Consensus", &parent.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "diagram", WorkspaceID: workspace.ID, MimeType: "image/png", Data: []byte("png")}); err != nil {
		t.Fatal(err)
	}

	if err := store.TrashWorkspace(ctx, workspace.ID, workspace.Version); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetWorkspace(ctx, workspace.ID); !errors.Is(err, domain.ErrWorkspaceNotFound) {
		t.Fatalf("trashed workspace get error = %v, want not found", err)
	}
	var storedPayload []byte
	if err := store.db.Writer().QueryRowContext(ctx, `SELECT payload FROM workspace_trash WHERE id=?`, workspace.ID).Scan(&storedPayload); err != nil {
		t.Fatal(err)
	}
	if json.Valid(storedPayload) {
		t.Fatal("new trash payload is JSON/Base64; want binary compressed envelope")
	}
	trash, err := store.ListTrash(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(trash) != 1 || trash[0].ID != workspace.ID {
		t.Fatalf("trash = %+v", trash)
	}

	restored, err := store.RestoreTrashedWorkspace(ctx, workspace.ID)
	if err != nil {
		t.Fatal(err)
	}
	if restored.ID != workspace.ID || restored.ParentID == nil || *restored.ParentID != parent.ID || restored.Title != workspace.Title || restored.RestoredToRoot {
		t.Fatalf("restored workspace = %+v", restored)
	}
	storedAsset, err := store.GetAsset(ctx, workspace.ID, "diagram")
	if err != nil || string(storedAsset.Data) != "png" {
		t.Fatalf("restored asset = %+v err=%v", storedAsset, err)
	}
}

func archiveManifest(t *testing.T, data []byte) []byte {
	t.Helper()
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range reader.File {
		if file.Name != archive.ManifestPath {
			continue
		}
		stream, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(stream)
		_ = stream.Close()
		if err != nil {
			t.Fatal(err)
		}
		return body
	}
	t.Fatal("manifest missing")
	return nil
}

func rewriteArchiveManifest(t *testing.T, data []byte, mutate func(*archive.Manifest)) []byte {
	t.Helper()
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	var output bytes.Buffer
	writer := zip.NewWriter(&output)
	for _, file := range reader.File {
		stream, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(stream)
		_ = stream.Close()
		if err != nil {
			t.Fatal(err)
		}
		if file.Name == archive.ManifestPath {
			var manifest archive.Manifest
			if err := json.Unmarshal(body, &manifest); err != nil {
				t.Fatal(err)
			}
			mutate(&manifest)
			body, err = json.Marshal(manifest)
			if err != nil {
				t.Fatal(err)
			}
		}
		header := file.FileHeader
		target, err := writer.CreateHeader(&header)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := target.Write(body); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return output.Bytes()
}

func TestFullLibraryArchiveRestoreRoundTrip(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "backup.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	parent, err := store.CreateWorkspace(ctx, "Backend")
	if err != nil {
		t.Fatal(err)
	}
	workspace, err := store.CreateWorkspace(ctx, "Postgres", &parent.ID)
	if err != nil {
		t.Fatal(err)
	}
	assetBytes := []byte("schema-bytes")
	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "schema", WorkspaceID: workspace.ID, MimeType: "image/png", Data: assetBytes}); err != nil {
		t.Fatal(err)
	}

	backup, err := store.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}
	manifest := archiveManifest(t, backup)
	var decoded archive.Manifest
	if err := json.Unmarshal(manifest, &decoded); err != nil {
		t.Fatalf("decode archive manifest: %v", err)
	}
	if decoded.Version != archive.Version || decoded.SchemaVersion != archive.SchemaVersion || len(decoded.Blobs) != 1 {
		t.Fatalf("archive manifest missing v3/checksum metadata: %s", manifest)
	}
	if decoded.Blobs[0].SHA256 == "" || decoded.Blobs[0].Size != int64(len(assetBytes)) {
		t.Fatalf("archive manifest blob metadata = %+v", decoded.Blobs[0])
	}
	if bytes.Contains(manifest, []byte(base64.StdEncoding.EncodeToString(assetBytes))) {
		t.Fatal("archive manifest contains Base64 asset payload")
	}

	extra, err := store.CreateWorkspace(ctx, "Temporary")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.RestoreBackupArchive(ctx, backup); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetWorkspace(ctx, extra.ID); !errors.Is(err, domain.ErrWorkspaceNotFound) {
		t.Fatalf("temporary workspace survived restore: %v", err)
	}
	restored, err := store.GetWorkspace(ctx, workspace.ID)
	if err != nil || restored.Title != "Postgres" || restored.ParentID == nil || *restored.ParentID != parent.ID {
		t.Fatalf("restored workspace = %+v err=%v", restored, err)
	}
	storedAsset, err := store.GetAsset(ctx, workspace.ID, "schema")
	if err != nil || string(storedAsset.Data) != string(assetBytes) {
		t.Fatalf("restored asset = %+v err=%v", storedAsset, err)
	}
}

func tamperFirstBlob(t *testing.T, data []byte) []byte {
	t.Helper()
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	var output bytes.Buffer
	writer := zip.NewWriter(&output)
	tampered := false
	for _, file := range reader.File {
		stream, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(stream)
		_ = stream.Close()
		if err != nil {
			t.Fatal(err)
		}
		header := file.FileHeader
		target, err := writer.CreateHeader(&header)
		if err != nil {
			t.Fatal(err)
		}
		if !tampered && strings.HasPrefix(file.Name, "blobs/") {
			body = append([]byte("tampered-"), body...)
			tampered = true
		}
		if _, err := target.Write(body); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if !tampered {
		t.Fatal("no blob to tamper")
	}
	return output.Bytes()
}

func tamperFirstAssetMime(t *testing.T, data []byte, mimeType string) []byte {
	t.Helper()
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	var output bytes.Buffer
	writer := zip.NewWriter(&output)
	tampered := false
	for _, file := range reader.File {
		stream, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(stream)
		_ = stream.Close()
		if err != nil {
			t.Fatal(err)
		}
		if !tampered && file.Name == archive.ManifestPath {
			var manifest archive.Manifest
			if err := json.Unmarshal(body, &manifest); err != nil {
				t.Fatal(err)
			}
			if len(manifest.Workspaces) == 0 || len(manifest.Workspaces[0].Assets) == 0 {
				t.Fatal("archive has no workspace asset")
			}
			manifest.Workspaces[0].Assets[0].MimeType = mimeType
			body, err = json.Marshal(manifest)
			if err != nil {
				t.Fatal(err)
			}
			tampered = true
		}
		header := file.FileHeader
		target, err := writer.CreateHeader(&header)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := target.Write(body); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if !tampered {
		t.Fatal("manifest not found")
	}
	return output.Bytes()
}

func TestArchiveRestoreRejectsNonImageAssetWithoutReplacingLibrary(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "invalid-asset-archive.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Keep archive library")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "image", WorkspaceID: workspace.ID, MimeType: "image/png", Data: []byte("original")}); err != nil {
		t.Fatal(err)
	}
	backup, err := store.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.RestoreBackupArchive(ctx, tamperFirstAssetMime(t, backup, "text/html")); !errors.Is(err, domain.ErrBackupInvalid) {
		t.Fatalf("invalid asset archive restore error = %v, want invalid", err)
	}
	if _, err := store.GetWorkspace(ctx, workspace.ID); err != nil {
		t.Fatalf("existing library changed after rejected archive: %v", err)
	}
}

func TestArchiveRestoreRejectsTamperedAsset(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "tamper.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Checksum")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "image", WorkspaceID: workspace.ID, MimeType: "image/png", Data: []byte("original")}); err != nil {
		t.Fatal(err)
	}
	backup, err := store.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.RestoreBackupArchive(ctx, tamperFirstBlob(t, backup)); !errors.Is(err, domain.ErrBackupInvalid) {
		t.Fatalf("tampered restore error = %v, want invalid", err)
	}
	if _, err := store.GetWorkspace(ctx, workspace.ID); err != nil {
		t.Fatalf("existing library changed after rejected archive: %v", err)
	}
}

func TestArchiveRestoreRejectsDomainInvalidWorkspaceWithoutReplacingLibrary(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "invalid-domain-backup.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Keep me")
	if err != nil {
		t.Fatal(err)
	}

	backupBytes, err := store.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}
	invalidArchive := rewriteArchiveManifest(t, backupBytes, func(manifest *archive.Manifest) {
		manifest.Workspaces[0].Project.Title = "   "
	})

	if err := store.RestoreBackupArchive(ctx, invalidArchive); !errors.Is(err, domain.ErrBackupInvalid) {
		t.Fatalf("domain-invalid restore error = %v, want invalid", err)
	}
	if _, err := store.GetWorkspace(ctx, workspace.ID); err != nil {
		t.Fatalf("existing library changed after domain-invalid restore: %v", err)
	}
}

func TestCanvasNotesRoundTripThroughArchive(t *testing.T) {
	for _, tc := range []struct {
		name     string
		document json.RawMessage
	}{
		{"doc_v2", mdDoc("# Round trip\n\n- [x] done\n  **tetap utuh**  ")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assertCanvasNoteBackupRoundTrip(t, tc.document)
		})
	}
}

func assertCanvasNoteBackupRoundTrip(t *testing.T, document json.RawMessage) {
	t.Helper()
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "notes-backup.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Canvas Note backup")
	if err != nil {
		t.Fatal(err)
	}
	created, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "backup-request", ClientNoteID: "backup-note", ClientInstanceID: "backup-instance",
		ElementID: "backup-element", ExpectedCanvasVersion: workspace.CanvasVersion, Document: document,
		Canvas: backupNoteCanvas("backup-element", "backup-note", "backup-instance"), X: 10, Y: 20, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	archive, err := store.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}

	restored, err := Open(ctx, filepath.Join(t.TempDir(), "restored-notes-backup.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	if err := restored.RestoreBackupArchive(ctx, archive); err != nil {
		t.Fatal(err)
	}
	got, err := restored.GetNote(ctx, created.Note.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != created.Note.ID || string(got.Document) != string(document) || got.Revision != created.Note.Revision {
		t.Fatalf("restored note = %+v", got)
	}
	var instanceCount int
	if err := restored.db.Writer().QueryRowContext(ctx, `SELECT COUNT(*) FROM canvas_note_instances WHERE workspace_id=? AND id=?`, workspace.ID, created.Instance.ID).Scan(&instanceCount); err != nil {
		t.Fatal(err)
	}
	if instanceCount != 1 {
		t.Fatalf("restored note instance count = %d, want 1", instanceCount)
	}
}

func TestArchiveRestoreRejectsOrphanTrashNoteInstanceEvenWithoutNotes(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "orphan-trash-note.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	workspace, err := store.CreateWorkspace(ctx, "Trash with note")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.TrashWorkspace(ctx, workspace.ID, workspace.Version); err != nil {
		t.Fatal(err)
	}
	backupBytes, err := store.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}

	tampered := rewriteArchiveManifest(t, backupBytes, func(manifest *archive.Manifest) {
		manifest.Notes = nil
		manifest.Trash[0].Payload.NoteInstances = []domain.NoteInstance{{
			ID: "orphan-inst", NoteID: "missing-note", WorkspaceID: workspace.ID, ElementID: "orphan-el",
			Width: 200, Height: 120, CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z",
		}}
	})
	if err := store.RestoreBackupArchive(ctx, tampered); !errors.Is(err, domain.ErrBackupInvalid) {
		t.Fatalf("orphan trash note instance restore error = %v, want invalid", err)
	}
}

func TestArchiveRestoreAcceptsLegacyV2AndScrubsRetiredArtifacts(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "v2-archive-source.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	active, err := store.CreateWorkspace(ctx, "Active V2")
	if err != nil {
		t.Fatal(err)
	}
	trashed, err := store.CreateWorkspace(ctx, "Trashed V2")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.TrashWorkspace(ctx, trashed.ID, trashed.Version); err != nil {
		t.Fatal(err)
	}
	backupBytes, err := store.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}

	retiredCanvas := json.RawMessage(`{"elements":[{"id":"retired-art","isDeleted":false,"customData":{"notespaceNoteArtifact":{"noteId":"old"}}},{"id":"keep-rect","isDeleted":false}],"appState":{},"files":{}}`)
	// Inject v2 header, schemaVersion 15, retired top-level JSON fields, and retired Canvas artifacts.
	reader, err := zip.NewReader(bytes.NewReader(backupBytes), int64(len(backupBytes)))
	if err != nil {
		t.Fatal(err)
	}
	var output bytes.Buffer
	writer := zip.NewWriter(&output)
	for _, file := range reader.File {
		stream, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(stream)
		_ = stream.Close()
		if err != nil {
			t.Fatal(err)
		}
		if file.Name == archive.ManifestPath {
			var raw map[string]any
			if err := json.Unmarshal(body, &raw); err != nil {
				t.Fatal(err)
			}
			raw["version"] = 2
			raw["schemaVersion"] = 15
			raw["studySessions"] = []any{}
			raw["captures"] = []any{}
			raw["categories"] = []map[string]any{
				{"id": "legacy", "title": "Uncategorized", "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z"},
			}
			workspaces := raw["workspaces"].([]any)
			wsProject := workspaces[0].(map[string]any)["project"].(map[string]any)
			wsProject["categoryId"] = "legacy"
			wsProject["canvas"].(map[string]any)["data"] = retiredCanvas
			wsProject["splitRatio"] = 0.5
			trash := raw["trash"].([]any)
			trash[0].(map[string]any)["categoryId"] = "legacy"
			trProject := trash[0].(map[string]any)["payload"].(map[string]any)["project"].(map[string]any)
			trProject["categoryId"] = "legacy"
			trProject["canvas"].(map[string]any)["data"] = retiredCanvas
			body, err = json.Marshal(raw)
			if err != nil {
				t.Fatal(err)
			}
		}
		header := file.FileHeader
		target, err := writer.CreateHeader(&header)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := target.Write(body); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}

	restoredStore, err := Open(ctx, filepath.Join(t.TempDir(), "v2-archive-restored.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer restoredStore.Close()
	if err := restoredStore.RestoreBackupArchive(ctx, output.Bytes()); err != nil {
		t.Fatal(err)
	}

	gotActive, err := restoredStore.GetWorkspace(ctx, active.ID)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(gotActive.Canvas.Data), "notespaceNoteArtifact") || !strings.Contains(string(gotActive.Canvas.Data), `"keep-rect"`) {
		t.Fatalf("unexpected active canvas after v2 restore: %s", gotActive.Canvas.Data)
	}
	gotTrashed, err := restoredStore.RestoreTrashedWorkspace(ctx, trashed.ID)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(gotTrashed.Canvas.Data), "notespaceNoteArtifact") || !strings.Contains(string(gotTrashed.Canvas.Data), `"keep-rect"`) {
		t.Fatalf("unexpected trashed canvas after v2 restore: %s", gotTrashed.Canvas.Data)
	}
}

func backupNoteCanvas(elementID, noteID, instanceID string) domain.CanvasSnapshot {
	data, _ := json.Marshal(map[string]any{
		"elements": []any{map[string]any{
			"id": elementID,
			"customData": map[string]any{
				"notespaceNote": map[string]string{"noteId": noteID, "instanceId": instanceID},
			},
		}},
		"appState": map[string]any{},
		"files":    map[string]any{},
	})
	return domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: data}
}

func TestTrashedWorkspaceRestoresAndExportsAfterPlacedNoteDeleted(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "trash-deleted-note.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Workspace with note")
	if err != nil {
		t.Fatal(err)
	}
	document := mdDoc("temporary note")
	created, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "req-trash-note",
		ClientNoteID:          "note-deleted-while-trashed",
		ClientInstanceID:      "inst-deleted-while-trashed",
		ElementID:             "el-deleted-while-trashed",
		ExpectedCanvasVersion: workspace.CanvasVersion,
		Document:              document,
		Canvas:                backupNoteCanvas("el-deleted-while-trashed", "note-deleted-while-trashed", "inst-deleted-while-trashed"),
		X:                     10, Y: 20, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}

	current, err := store.GetWorkspace(ctx, workspace.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.TrashWorkspace(ctx, workspace.ID, current.Version); err != nil {
		t.Fatal(err)
	}

	// While the workspace is in Trash, the canonical Note is moved to Note Trash and permanently deleted.
	if err := store.TrashNote(ctx, created.Note.ID); err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteTrashedNote(ctx, created.Note.ID); err != nil {
		t.Fatal(err)
	}

	// Exporting and restoring a full backup while the trashed workspace references a deleted Note must succeed.
	archive, err := store.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatalf("export backup after deleting note in trashed workspace: %v", err)
	}
	if err := store.RestoreBackupArchive(ctx, archive); err != nil {
		t.Fatalf("restore backup after deleting note in trashed workspace: %v", err)
	}

	// Restoring the trashed workspace must succeed and skip the orphaned instance row without a foreign-key failure.
	restored, err := store.RestoreTrashedWorkspace(ctx, workspace.ID)
	if err != nil {
		t.Fatalf("restore trashed workspace after placed note was deleted: %v", err)
	}
	if restored.ID != workspace.ID {
		t.Fatalf("restored workspace ID = %q, want %q", restored.ID, workspace.ID)
	}
	var instanceCount int
	if err := store.db.Writer().QueryRowContext(ctx, `SELECT COUNT(*) FROM canvas_note_instances WHERE workspace_id=?`, workspace.ID).Scan(&instanceCount); err != nil {
		t.Fatal(err)
	}
	if instanceCount != 0 {
		t.Fatalf("orphan instance count = %d, want 0", instanceCount)
	}
}

// --- merged from library_archive_validation_test.go ---

func validationArchive(t *testing.T, names []string, manifest []byte) []byte {
	t.Helper()
	var output bytes.Buffer
	writer := zip.NewWriter(&output)
	for _, name := range names {
		entry, err := writer.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write(manifest); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return output.Bytes()
}

func deceptiveBlobArchive(t *testing.T, method uint16) []byte {
	t.Helper()
	const declaredSize = 1 << 30
	path := "blobs/" + strings.Repeat("a", 64)
	manifest, err := json.Marshal(archive.Manifest{
		Format: domain.LibraryBackupFormat, Version: archive.Version, SchemaVersion: archive.SchemaVersion,
		Blobs: []archive.Blob{{Path: path, SHA256: strings.Repeat("a", 64), Size: declaredSize}},
	})
	if err != nil {
		t.Fatal(err)
	}
	var output bytes.Buffer
	writer := zip.NewWriter(&output)
	entry, err := writer.Create(archive.ManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := entry.Write(manifest); err != nil {
		t.Fatal(err)
	}
	body := []byte("small actual entry")
	blob, err := writer.CreateRaw(&zip.FileHeader{Name: path, Method: method, UncompressedSize64: declaredSize, CompressedSize64: uint64(len(body)), CRC32: crc32.ChecksumIEEE(body)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := blob.Write(body); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return output.Bytes()
}

func TestArchiveValidationPreservesExistingSQLiteLibrary(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "validation.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	saved, err := store.CreateWorkspace(ctx, "Keep existing library")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "image", WorkspaceID: saved.ID, MimeType: "image/png", Data: []byte("original")}); err != nil {
		t.Fatal(err)
	}
	before, err := store.SnapshotLibrary(ctx)
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := json.Marshal(archive.Manifest{Format: domain.LibraryBackupFormat, Version: archive.Version, SchemaVersion: archive.SchemaVersion})
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name    string
		data    []byte
		message string
	}{
		{"invalid ZIP", []byte("not a ZIP"), "invalid ZIP backup"},
		{"expanded store blob", deceptiveBlobArchive(t, zip.Store), "backup expands beyond round-trip bound"},
		{"compressed blob", deceptiveBlobArchive(t, zip.Deflate), "blob entry mismatch"},
		{"unsafe relative", validationArchive(t, []string{"../outside"}, manifest), "unsafe backup entry"},
		{"unsafe absolute", validationArchive(t, []string{"/outside"}, manifest), "unsafe backup entry"},
		{"unsafe Windows", validationArchive(t, []string{`folder\outside`}, manifest), "unsafe backup entry"},
		{"duplicate", validationArchive(t, []string{archive.ManifestPath, archive.ManifestPath}, manifest), "duplicate backup entry"},
		{"missing manifest", validationArchive(t, []string{"other"}, manifest), "backup manifest missing"},
		{"oversized compressed manifest", validationArchive(t, []string{archive.ManifestPath}, bytes.Repeat([]byte(" "), archive.MaxManifestBytes+1)), "backup entry exceeds size limit"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := store.RestoreBackupArchive(ctx, tc.data)
			if !errors.Is(err, domain.ErrBackupInvalid) || !strings.Contains(err.Error(), tc.message) {
				t.Fatalf("restore error = %v; want invalid: %s", err, tc.message)
			}
			after, err := store.SnapshotLibrary(ctx)
			if err != nil {
				t.Fatal(err)
			}
			before.GeneratedAt, after.GeneratedAt = "", ""
			if !reflect.DeepEqual(before, after) {
				prior, _ := json.Marshal(before)
				current, _ := json.Marshal(after)
				t.Fatalf("rejected archive changed library:\nbefore %s\nafter %s", prior, current)
			}
		})
	}
}

// --- merged from library_rollback_test.go ---

func TestRestoreRollsBackAfterBorrowedAssetQueryFails(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "rollback.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	saved, err := store.CreateWorkspace(ctx, "Backup workspace")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "image", WorkspaceID: saved.ID, MimeType: "image/png", Data: []byte("png")}); err != nil {
		t.Fatal(err)
	}
	noteResult, err := store.CreateNoteInstance(ctx, saved.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "req-rollback-note",
		ClientNoteID:          "note-rollback",
		ClientInstanceID:      "instance-rollback",
		ElementID:             "el-rollback",
		ExpectedCanvasVersion: 1,
		Document:              mdDoc("Keep on rollback"),
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: json.RawMessage(`{"elements":[{"id":"el-rollback","isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-rollback","instanceId":"instance-rollback"}}}],"appState":{},"files":{}}`)},
		Width:                 240,
		Height:                120,
	})
	if err != nil {
		t.Fatal(err)
	}
	backupArchive, err := store.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}
	current, err := store.CreateWorkspace(ctx, "Keep current workspace")
	if err != nil {
		t.Fatal(err)
	}

	// Fail after restore has deleted the library and inserted Categories/Notes/Workspaces.
	if _, err := store.db.Writer().ExecContext(ctx, `CREATE TRIGGER reject_restore_asset BEFORE INSERT ON workspace_assets BEGIN SELECT RAISE(ABORT, 'injected asset restore failure'); END`); err != nil {
		t.Fatal(err)
	}
	if err := store.RestoreBackupArchive(ctx, backupArchive); err == nil || !strings.Contains(err.Error(), "injected asset restore failure") {
		t.Fatalf("restore error = %v; want the injected mid-write failure", err)
	}
	savedLatest, err := store.GetWorkspace(ctx, saved.ID)
	if err != nil || savedLatest.Title != saved.Title || savedLatest.CanvasVersion != noteResult.Canvas.Version {
		t.Fatalf("saved workspace after rollback = %+v, %v", savedLatest, err)
	}
	currentLatest, err := store.GetWorkspace(ctx, current.ID)
	if err != nil || currentLatest.Title != current.Title || currentLatest.Version != current.Version {
		t.Fatalf("current workspace after rollback = %+v, %v; want %+v", currentLatest, err, current)
	}
	gotAsset, err := store.GetAsset(ctx, saved.ID, "image")
	if err != nil || string(gotAsset.Data) != "png" {
		t.Fatalf("asset after rollback = %+v, %v", gotAsset, err)
	}
	gotNote, err := store.GetNote(ctx, noteResult.Note.ID)
	if err != nil || gotNote.ID != noteResult.Note.ID {
		t.Fatalf("note after rollback = %+v, %v", gotNote, err)
	}
}

func TestStreamingBackupPreservesNoteRevisionsAndExternalizedMedia(t *testing.T) {
	ctx := context.Background()
	st1, err := Open(ctx, filepath.Join(t.TempDir(), "src.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st1.Close()

	ws, err := st1.CreateWorkspace(ctx, "Media Board")
	if err != nil {
		t.Fatal(err)
	}
	// > 256 KiB payload triggers externalized disk storage.
	largePayload := bytes.Repeat([]byte("PDFDATA!"), 40*1024) // 320 KiB
	stored, err := st1.PutAsset(ctx, domain.StoredAsset{
		ID:          "large-pdf",
		WorkspaceID: ws.ID,
		MimeType:    "application/pdf",
		Data:        largePayload,
	})
	if err != nil {
		t.Fatal(err)
	}
	if stored.BlobSHA256 == "" {
		t.Fatal("expected large PDF to be externalized to disk")
	}
	note, err := st1.CreateNote(ctx, domain.CreateNoteRequest{
		Document: mdDoc("# V1\n\n[pdf: Sample](/api/workspaces/" + ws.ID + "/assets/large-pdf)"),
	})
	if err != nil {
		t.Fatal(err)
	}
	updated, err := st1.UpdateNote(ctx, note.ID, domain.UpdateNoteRequest{
		Document:         mdDoc("# V2 updated"),
		ExpectedRevision: note.Revision,
	})
	if err != nil {
		t.Fatal(err)
	}

	zipPath := filepath.Join(t.TempDir(), "stream.zip")
	fOut, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := st1.ExportBackupArchiveTo(ctx, fOut); err != nil {
		_ = fOut.Close()
		t.Fatalf("ExportBackupArchiveTo: %v", err)
	}
	info, err := fOut.Stat()
	if err != nil {
		_ = fOut.Close()
		t.Fatal(err)
	}
	_ = fOut.Close()

	st2, err := Open(ctx, filepath.Join(t.TempDir(), "dst.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()

	fIn, err := os.Open(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	defer fIn.Close()
	if err := st2.RestoreBackupArchiveFromFile(ctx, fIn, info.Size()); err != nil {
		t.Fatalf("RestoreBackupArchiveFromFile: %v", err)
	}

	revs, err := st2.ListNoteRevisions(ctx, updated.ID)
	if err != nil {
		t.Fatalf("ListNoteRevisions after restore: %v", err)
	}
	if len(revs) != 1 || revs[0].Revision != 1 {
		t.Fatalf("restored revisions = %+v, want 1 revision at rev 1", revs)
	}
	gotAsset, err := st2.GetAsset(ctx, ws.ID, "large-pdf")
	if err != nil || !bytes.Equal(gotAsset.Data, largePayload) {
		t.Fatalf("restored externalized media mismatch: err=%v len=%d", err, len(gotAsset.Data))
	}
}

func TestBackupRoundTripPreservesTagHierarchyAndViewCardOrder(t *testing.T) {
	ctx := context.Background()
	st1, err := Open(ctx, filepath.Join(t.TempDir(), "src-tags.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st1.Close()

	parentTag, err := st1.CreateTag(ctx, "ZetaRoot")
	if err != nil {
		t.Fatal(err)
	}
	// Alphabetically earlier than parent so topological restore ordering is exercised!
	childTag, err := st1.CreateTag(ctx, "AlphaChild", &parentTag.ID)
	if err != nil {
		t.Fatal(err)
	}
	note1, err := st1.CreateNote(ctx, domain.CreateNoteRequest{Document: mdDoc("# Card 1")})
	if err != nil {
		t.Fatal(err)
	}
	note2, err := st1.CreateNote(ctx, domain.CreateNoteRequest{Document: mdDoc("# Card 2")})
	if err != nil {
		t.Fatal(err)
	}
	if err := st1.AssignNoteTag(ctx, note1.ID, parentTag.ID); err != nil {
		t.Fatal(err)
	}
	if err := st1.AssignNoteTag(ctx, note2.ID, childTag.ID); err != nil {
		t.Fatal(err)
	}
	view, err := st1.CreateTagView(ctx, parentTag.ID, domain.CreateTagViewRequest{
		Name:      "Ordered Board",
		Kind:      "kanban",
		CardOrder: map[string][]string{"col-a": {note2.ID, note1.ID}},
	})
	if err != nil {
		t.Fatal(err)
	}

	zipBytes, err := st1.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}

	st2, err := Open(ctx, filepath.Join(t.TempDir(), "dst-tags.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	if err := st2.RestoreBackupArchive(ctx, zipBytes); err != nil {
		t.Fatalf("RestoreBackupArchive: %v", err)
	}

	tags, err := st2.ListTags(ctx)
	if err != nil {
		t.Fatal(err)
	}
	tagByID := map[string]domain.Tag{}
	for _, tg := range tags {
		tagByID[tg.ID] = tg
	}
	if tagByID[childTag.ID].ParentID == nil || *tagByID[childTag.ID].ParentID != parentTag.ID {
		t.Fatalf("restored childTag parentId = %+v, want %q", tagByID[childTag.ID].ParentID, parentTag.ID)
	}
	db, err := st2.GetTagDatabase(ctx, parentTag.ID)
	if err != nil {
		t.Fatal(err)
	}
	foundOrder := false
	for _, vw := range db.Views {
		if vw.ID == view.ID {
			if reflect.DeepEqual(vw.CardOrder["col-a"], []string{note2.ID, note1.ID}) {
				foundOrder = true
			}
		}
	}
	if !foundOrder {
		t.Fatalf("restored views missing cardOrder: %+v", db.Views)
	}
}
