package archive

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func sampleBackup() domain.LibraryBackup {
	now := "2026-11-25T00:00:00Z"
	ws := domain.Workspace{
		WorkspaceSummary: domain.WorkspaceSummary{
			ID:        "ws-1",
			ParentID:  nil,
			Title:     "Architecture",
			CreatedAt: now,
			UpdatedAt: now,
			Version:   1,
		},
		Canvas: domain.CanvasSnapshot{
			Format:  "excalidraw",
			Version: 1,
			Data:    json.RawMessage(`{"elements":[],"appState":{},"files":{}}`),
		},
		CanvasVersion: 1,
	}
	return domain.LibraryBackup{
		Format:      domain.LibraryBackupFormat,
		Version:     domain.LibraryBackupVersion,
		GeneratedAt: now,
		Workspaces: []domain.WorkspaceEnvelope{{
			Project: ws,
			Assets: []domain.StoredAsset{{
				ID: "img-1", WorkspaceID: "ws-1", MimeType: "image/png", Data: []byte("png-bytes"), CreatedAt: now,
			}},
		}},
		Trash: []domain.TrashRecord{},
	}
}

func TestArchiveEncodeDecodeAndValidateRoundTrip(t *testing.T) {
	raw, err := Encode(sampleBackup())
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := Decode(raw)
	if err != nil {
		t.Fatal(err)
	}
	if err := domain.ValidateLibraryBackup(decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.Workspaces) != 1 || len(decoded.Workspaces[0].Assets) != 1 || string(decoded.Workspaces[0].Assets[0].Data) != "png-bytes" {
		t.Fatalf("decoded backup mismatch: %+v", decoded)
	}
}

func TestArchiveCarriesSourceTextsOutsideTheManifest(t *testing.T) {
	b := sampleBackup()
	b.NoteSourceTexts = []domain.NoteSourceText{{
		NoteID: "note-1", AssetID: "pdf-1", SourceSHA256: archiveHash([]byte("pdf")), PageCount: 4,
		Text: "page text", UpdatedAt: "2026-11-25T00:00:00Z",
	}}
	raw, err := Encode(b)
	if err != nil {
		t.Fatal(err)
	}
	reader, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range reader.File {
		if file.Name == ManifestPath {
			rc, err := file.Open()
			if err != nil {
				t.Fatal(err)
			}
			var buf bytes.Buffer
			_, _ = buf.ReadFrom(rc)
			_ = rc.Close()
			if bytes.Contains(buf.Bytes(), []byte("page text")) {
				t.Fatal("source text leaked into the size-limited manifest")
			}
		}
	}
	decoded, err := Decode(raw)
	if err != nil {
		t.Fatal(err)
	}
	if len(decoded.NoteSourceTexts) != 1 || !reflect.DeepEqual(decoded.NoteSourceTexts[0], b.NoteSourceTexts[0]) {
		t.Fatalf("source texts = %+v, want %+v", decoded.NoteSourceTexts, b.NoteSourceTexts)
	}

	// Archives written before the entry existed still decode, with no source texts.
	plain, err := Encode(sampleBackup())
	if err != nil {
		t.Fatal(err)
	}
	decoded, err = Decode(plain)
	if err != nil || decoded.NoteSourceTexts != nil {
		t.Fatalf("plain decode = %+v err=%v", decoded.NoteSourceTexts, err)
	}
}

func TestArchiveDecodeRejectsMalformedSourceTexts(t *testing.T) {
	plain, err := Encode(sampleBackup())
	if err != nil {
		t.Fatal(err)
	}
	reader, err := zip.NewReader(bytes.NewReader(plain), int64(len(plain)))
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	for _, file := range reader.File {
		if err := w.Copy(file); err != nil {
			t.Fatal(err)
		}
	}
	f, err := w.Create(SourceTextsPath)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.Write([]byte("{not json"))
	_ = w.Close()

	if _, err := Decode(buf.Bytes()); !errors.Is(err, domain.ErrBackupInvalid) {
		t.Fatalf("error = %v, want ErrBackupInvalid", err)
	}
}

func TestValidateLibraryBackupRejectsSourceTextForUnknownNote(t *testing.T) {
	b := sampleBackup()
	b.NoteSourceTexts = []domain.NoteSourceText{{
		NoteID: "missing-note", AssetID: "pdf-1", SourceSHA256: archiveHash([]byte("pdf")), Text: "x", UpdatedAt: "2026-11-25T00:00:00Z",
	}}
	if err := domain.ValidateLibraryBackup(b); !errors.Is(err, domain.ErrBackupInvalid) {
		t.Fatalf("error = %v, want ErrBackupInvalid", err)
	}
}

func TestArchiveDecodeRejectsUnsafeEntryPaths(t *testing.T) {
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	f, err := w.Create("../evil.txt")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.Write([]byte("nope"))
	_ = w.Close()

	if _, err := Decode(buf.Bytes()); !errors.Is(err, domain.ErrBackupInvalid) {
		t.Fatalf("error = %v, want ErrBackupInvalid", err)
	}
}

func TestValidateLibraryBackupRejectsMissingParentAndCycles(t *testing.T) {
	b := sampleBackup()
	missing := "missing-parent"
	b.Workspaces[0].Project.ParentID = &missing
	if err := domain.ValidateLibraryBackup(b); !errors.Is(err, domain.ErrBackupInvalid) {
		t.Fatalf("missing parent error = %v, want ErrBackupInvalid", err)
	}

	b = sampleBackup()
	ws2 := b.Workspaces[0]
	ws2.Project.ID = "ws-2"
	ws2.Assets = nil
	p1 := "ws-2"
	p2 := "ws-1"
	b.Workspaces[0].Project.ParentID = &p1
	ws2.Project.ParentID = &p2
	b.Workspaces = append(b.Workspaces, ws2)
	if err := domain.ValidateLibraryBackup(b); !errors.Is(err, domain.ErrBackupInvalid) {
		t.Fatalf("cycle error = %v, want ErrBackupInvalid", err)
	}
}

func docV2(t *testing.T, md string) json.RawMessage {
	t.Helper()
	raw, err := domain.ConvertMarkdownToDocV2(md)
	if err != nil {
		t.Fatalf("ConvertMarkdownToDocV2(%q): %v", md, err)
	}
	return raw
}

func TestArchiveV6RoundTripWithTagsAndNoteTags(t *testing.T) {
	now := "2026-11-26T00:00:00Z"
	b := sampleBackup()
	b.Notes = []domain.Note{{
		ID:            "note-1",
		SchemaVersion: domain.NoteSchemaVersion,
		Revision:      1,
		Document:      docV2(t, "# Hello"),
		CreatedAt:     now,
		UpdatedAt:     now,
	}}
	b.Tags = []domain.Tag{{
		ID:            "tag-1",
		Name:          "Design",
		NormalizedKey: "design",
		CreatedAt:     now,
		UpdatedAt:     now,
	}}
	b.NoteTags = []domain.NoteTag{{
		NoteID:    "note-1",
		TagID:     "tag-1",
		CreatedAt: now,
	}}

	raw, err := Encode(b)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := Decode(raw)
	if err != nil {
		t.Fatal(err)
	}
	if err := domain.ValidateLibraryBackup(decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.Tags) != 1 || decoded.Tags[0].NormalizedKey != "design" {
		t.Fatalf("decoded tags = %+v", decoded.Tags)
	}
	if len(decoded.NoteTags) != 1 || decoded.NoteTags[0].NoteID != "note-1" || decoded.NoteTags[0].TagID != "tag-1" {
		t.Fatalf("decoded noteTags = %+v", decoded.NoteTags)
	}
}

func TestArchiveDecodesV5ManifestWithoutTags(t *testing.T) {
	now := "2026-11-25T00:00:00Z"
	manifest := Manifest{
		Format:        domain.LibraryBackupFormat,
		Version:       5,
		SchemaVersion: 17,
		GeneratedAt:   now,
		Workspaces: []WorkspaceEnvelope{{
			Project: sampleBackup().Workspaces[0].Project,
			Assets:  []Asset{},
		}},
		Trash: []TrashRecord{},
		Blobs: []Blob{},
	}
	raw, err := writeArchive(manifest, map[string][]byte{})
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := Decode(raw)
	if err != nil {
		t.Fatalf("Decode v5 failed: %v", err)
	}
	if err := domain.ValidateLibraryBackup(decoded); err != nil {
		t.Fatalf("Validate v5 failed: %v", err)
	}
	if len(decoded.Workspaces) != 1 || len(decoded.Tags) != 0 || len(decoded.NoteTags) != 0 {
		t.Fatalf("unexpected v5 decoded backup: %+v", decoded)
	}
}

func TestArchiveV7RoundTripWithMapCanvasNoteKindAndTrashGroup(t *testing.T) {
	now := "2026-11-27T00:00:00Z"
	b := sampleBackup()
	b.Notes = []domain.Note{{
		ID:            "note-journal",
		SchemaVersion: domain.NoteSchemaVersion,
		Kind:          domain.NoteKindJournal,
		Revision:      1,
		Document:      docV2(t, "# Journal"),
		CreatedAt:     now,
		UpdatedAt:     now,
	}}
	b.MapCanvas = &domain.CanvasState{
		Canvas: domain.CanvasSnapshot{
			Format:  "excalidraw",
			Version: 1,
			Data:    json.RawMessage(`{"elements":[{"id":"tile-1","type":"rectangle"}],"appState":{},"files":{}}`),
		},
		Version:   2,
		UpdatedAt: now,
	}
	trashed := b.Workspaces[0]
	trashed.Project.ID = "ws-trashed"
	trashed.Assets = nil
	b.Trash = []domain.TrashRecord{{
		ID:           "ws-trashed",
		ParentID:     nil,
		Title:        "Trashed",
		DeletedAt:    now,
		TrashGroupID: "ws-trashed",
		Payload:      trashed,
	}}

	raw, err := Encode(b)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := Decode(raw)
	if err != nil {
		t.Fatal(err)
	}
	if err := domain.ValidateLibraryBackup(decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.Notes) != 1 || decoded.Notes[0].Kind != domain.NoteKindJournal {
		t.Fatalf("decoded note kind = %+v, want journal", decoded.Notes)
	}
	if decoded.MapCanvas == nil || decoded.MapCanvas.Version != 2 {
		t.Fatalf("decoded mapCanvas = %+v, want version 2", decoded.MapCanvas)
	}
	if len(decoded.Trash) != 1 || decoded.Trash[0].TrashGroupID != "ws-trashed" {
		t.Fatalf("decoded trash = %+v, want trashGroupId ws-trashed", decoded.Trash)
	}
}

func TestArchiveV6ImportNormalizesNoteKind(t *testing.T) {
	now := "2026-11-26T00:00:00Z"
	manifest := Manifest{
		Format:        domain.LibraryBackupFormat,
		Version:       6,
		SchemaVersion: 18,
		GeneratedAt:   now,
		Notes: []domain.Note{{
			ID:            "note-legacy-kind",
			SchemaVersion: domain.NoteSchemaVersion,
			Revision:      1,
			Document:      docV2(t, "Plain"),
			CreatedAt:     now,
			UpdatedAt:     now,
		}},
		Workspaces: []WorkspaceEnvelope{{
			Project: sampleBackup().Workspaces[0].Project,
			Assets:  []Asset{},
		}},
		Trash: []TrashRecord{},
		Blobs: []Blob{},
	}
	raw, err := writeArchive(manifest, map[string][]byte{})
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := Decode(raw)
	if err != nil {
		t.Fatalf("Decode v6 failed: %v", err)
	}
	if err := domain.ValidateLibraryBackup(decoded); err != nil {
		t.Fatalf("Validate v6 failed: %v", err)
	}
	if len(decoded.Notes) != 1 || decoded.Notes[0].Kind != domain.NoteKindNote {
		t.Fatalf("decoded v6 note kind = %+v, want %q", decoded.Notes, domain.NoteKindNote)
	}
	if decoded.MapCanvas != nil {
		t.Fatalf("decoded v6 mapCanvas = %+v, want nil", decoded.MapCanvas)
	}
}

func TestArchiveV11RoundTripWithTagHierarchyAndViewCardOrder(t *testing.T) {
	now := "2026-12-03T00:00:00Z"
	parentTagID := "tag-parent"
	b := sampleBackup()
	b.Tags = []domain.Tag{
		{
			ID:            "tag-child",
			ParentID:      &parentTagID,
			Name:          "Backend",
			NormalizedKey: "backend",
			CreatedAt:     now,
			UpdatedAt:     now,
		},
		{
			ID:            parentTagID,
			ParentID:      nil,
			Name:          "Engineering",
			NormalizedKey: "engineering",
			CreatedAt:     now,
			UpdatedAt:     now,
		},
	}
	b.TagViews = []domain.TagView{{
		ID:            "view-1",
		TagID:         parentTagID,
		Name:          "Kanban",
		Kind:          "kanban",
		Filter:        json.RawMessage(`{"conjunction":"and","rules":[]}`),
		Sort:          json.RawMessage(`[]`),
		HiddenColumns: []string{},
		CardOrder:     map[string][]string{"opt-todo": {"note-a", "note-b"}},
		SortOrder:     0,
		CreatedAt:     now,
		UpdatedAt:     now,
	}}

	raw, err := Encode(b)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := Decode(raw)
	if err != nil {
		t.Fatal(err)
	}
	if err := domain.ValidateLibraryBackup(decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.Tags) != 2 || decoded.Tags[0].ParentID == nil || *decoded.Tags[0].ParentID != parentTagID {
		t.Fatalf("decoded tags = %+v", decoded.Tags)
	}
	if len(decoded.TagViews) != 1 || len(decoded.TagViews[0].CardOrder["opt-todo"]) != 2 {
		t.Fatalf("decoded tagViews = %+v", decoded.TagViews)
	}

	// Reject tag parent cycle in backup validation.
	childID := "tag-child"
	decoded.Tags[1].ParentID = &childID
	if err := domain.ValidateLibraryBackup(decoded); !errors.Is(err, domain.ErrBackupInvalid) {
		t.Fatalf("tag cycle validation err = %v, want ErrBackupInvalid", err)
	}
}

func TestArchiveDecodesV10ManifestWithoutParentIDOrCardOrder(t *testing.T) {
	now := "2026-12-01T00:00:00Z"
	manifest := Manifest{
		Format:        domain.LibraryBackupFormat,
		Version:       10,
		SchemaVersion: 22,
		GeneratedAt:   now,
		Tags: []domain.Tag{{
			ID:            "tag-v10",
			Name:          "LegacyTag",
			NormalizedKey: "legacytag",
			CreatedAt:     now,
			UpdatedAt:     now,
		}},
		TagViews: []domain.TagView{{
			ID:            "view-v10",
			TagID:         "tag-v10",
			Name:          "Table",
			Kind:          "table",
			Filter:        json.RawMessage(`{"conjunction":"and","rules":[]}`),
			Sort:          json.RawMessage(`[]`),
			HiddenColumns: []string{},
			SortOrder:     0,
			CreatedAt:     now,
			UpdatedAt:     now,
		}},
		Workspaces: []WorkspaceEnvelope{{
			Project: sampleBackup().Workspaces[0].Project,
			Assets:  []Asset{},
		}},
		Trash: []TrashRecord{},
		Blobs: []Blob{},
	}
	raw, err := writeArchive(manifest, map[string][]byte{})
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := Decode(raw)
	if err != nil {
		t.Fatalf("Decode v10 failed: %v", err)
	}
	if err := domain.ValidateLibraryBackup(decoded); err != nil {
		t.Fatalf("Validate v10 failed: %v", err)
	}
	if decoded.Tags[0].ParentID != nil {
		t.Fatalf("v10 tag parentId = %v, want nil", decoded.Tags[0].ParentID)
	}
	if decoded.TagViews[0].CardOrder == nil || len(decoded.TagViews[0].CardOrder) != 0 {
		t.Fatalf("v10 view cardOrder = %+v, want empty non-nil map", decoded.TagViews[0].CardOrder)
	}
}
