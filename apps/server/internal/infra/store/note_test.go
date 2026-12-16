package store

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/howlil/notespace/apps/server/internal/domain"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

// --- merged from canvas_note_test.go ---

func mdDoc(text string) json.RawMessage {
	raw, err := domain.ConvertMarkdownToDocV2(text)
	if err != nil {
		panic(err)
	}
	return raw
}

func TestCanvasNoteCompactModeFollowsCanonicalScene(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-note-compact.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	workspace, err := store.CreateWorkspace(ctx, "Compact note")
	if err != nil {
		t.Fatal(err)
	}
	created, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "compact-request",
		ClientNoteID:          "compact-note",
		ClientInstanceID:      "compact-instance",
		ElementID:             "compact-element",
		ExpectedCanvasVersion: workspace.CanvasVersion,
		Document:              domain.EmptyDocV2(),
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: compactNoteScene(false)},
		X:                     40,
		Y:                     64,
		Width:                 320,
		Height:                180,
	})
	if err != nil {
		t.Fatal(err)
	}

	canvas := domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: compactNoteScene(true)}
	if _, err := store.UpdateCanvas(ctx, workspace.ID, domain.CanvasUpdate{Canvas: canvas, Version: created.Canvas.Version}); err != nil {
		t.Fatal(err)
	}
	var compact int
	if err := store.db.Writer().QueryRowContext(ctx, `SELECT compact FROM canvas_note_instances WHERE workspace_id=? AND id=?`, workspace.ID, created.Instance.ID).Scan(&compact); err != nil {
		t.Fatal(err)
	}
	if compact != 1 {
		t.Fatalf("compact mode was not synchronized from Canvas scene: %d", compact)
	}
}

func compactNoteScene(compact bool) json.RawMessage {
	data, _ := json.Marshal(map[string]any{
		"elements": []any{map[string]any{
			"id": "compact-element", "x": 40, "y": 64, "width": 320, "height": 180,
			"customData": map[string]any{"notespaceNote": map[string]any{
				"noteId": "compact-note", "instanceId": "compact-instance", "compact": compact,
			}},
		}},
		"appState": map[string]any{}, "files": map[string]any{},
	})
	return data
}

func TestNormalizeNoteWriteErrorDoesNotMislabelInfrastructure(t *testing.T) {
	// A generic infrastructure failure must NOT be mislabeled as a user-facing
	// conflict; it must be wrapped and preserved so the transport can return 500.
	infra := errors.New("disk I/O error")
	err := normalizeNoteWriteError(infra)
	if errors.Is(err, domain.ErrNoteConflict) {
		t.Fatalf("infra error mapped to conflict: %v", err)
	}
	if !errors.Is(err, infra) {
		t.Fatalf("infra error cause lost: %v", err)
	}
	// nil stays nil.
	if err := normalizeNoteWriteError(nil); err != nil {
		t.Fatalf("nil error mapped to %v", err)
	}
}

func TestListNotesAndGetNoteInfoSQLite(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-note-summary-info.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	wsA, err := store.CreateWorkspace(ctx, "Alpha Canvas")
	if err != nil {
		t.Fatal(err)
	}
	wsB, err := store.CreateWorkspace(ctx, "Beta Canvas")
	if err != nil {
		t.Fatal(err)
	}
	wsTrashed, err := store.CreateWorkspace(ctx, "Soon Trashed")
	if err != nil {
		t.Fatal(err)
	}

	makeScene := func(items ...[3]string) domain.CanvasSnapshot {
		elements := make([]any, 0, len(items))
		for _, item := range items {
			elements = append(elements, map[string]any{
				"id": item[0], "isDeleted": false, "x": 10, "y": 20, "width": 320, "height": 180,
				"customData": map[string]any{"notespaceNote": map[string]any{
					"noteId": item[1], "instanceId": item[2],
				}},
			})
		}
		data, _ := json.Marshal(map[string]any{"elements": elements, "appState": map[string]any{}, "files": map[string]any{}})
		return domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: data}
	}

	// Target note placed twice in wsA and once in wsB.
	longBody := strings.Repeat("word ", 70)
	targetDoc := mdDoc("# Target Design ^target-blk-1\n\n" + longBody)
	resA1, err := store.CreateNoteInstance(ctx, wsA.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-a1", ClientNoteID: "note-target", ClientInstanceID: "inst-a1", ElementID: "el-a1",
		ExpectedCanvasVersion: wsA.CanvasVersion, Document: targetDoc,
		Canvas: makeScene([3]string{"el-a1", "note-target", "inst-a1"}),
		X:      10, Y: 20, Width: 320, Height: 180, Compact: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	resA2, err := store.CreateNoteInstance(ctx, wsA.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-a2", ClientNoteID: "note-target", ExistingNoteID: "note-target", ClientInstanceID: "inst-a2", ElementID: "el-a2",
		ExpectedCanvasVersion: resA1.Canvas.Version,
		Canvas:                makeScene([3]string{"el-a1", "note-target", "inst-a1"}, [3]string{"el-a2", "note-target", "inst-a2"}),
		X:                     400, Y: 20, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	resB1, err := store.CreateNoteInstance(ctx, wsB.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-b1", ClientNoteID: "note-target", ExistingNoteID: "note-target", ClientInstanceID: "inst-b1", ElementID: "el-b1",
		ExpectedCanvasVersion: wsB.CanvasVersion,
		Canvas:                makeScene([3]string{"el-b1", "note-target", "inst-b1"}),
		X:                     10, Y: 20, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Referencing note placed in wsB with duplicate links + embed + blockRef to note-target.
	refDoc := mdDoc("Referencing Note [link1](/workspaces/" + wsA.ID + "?noteId=note-target)[link2](/workspaces/" + wsB.ID + "?noteId=note-target&blockId=target-blk-1)\n\n" +
		"![Embedded Note](/workspaces/" + wsA.ID + "?noteId=note-target)\n\n" +
		"[Block reference](/workspaces/" + wsA.ID + "?noteId=note-target&blockId=target-blk-1)")
	if _, err := store.CreateNoteInstance(ctx, wsB.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-ref", ClientNoteID: "note-ref", ClientInstanceID: "inst-ref", ElementID: "el-ref",
		ExpectedCanvasVersion: resB1.Canvas.Version, Document: refDoc,
		Canvas: makeScene([3]string{"el-b1", "note-target", "inst-b1"}, [3]string{"el-ref", "note-ref", "inst-ref"}),
		X:      420, Y: 20, Width: 320, Height: 180,
	}); err != nil {
		t.Fatal(err)
	}

	// Note placed only in wsTrashed (which also links to note-target), then wsTrashed is trashed.
	trashedNoteDoc := mdDoc("[Orphaned Backlink](/workspaces/" + wsA.ID + "?noteId=note-target)")
	if _, err := store.CreateNoteInstance(ctx, wsTrashed.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-trashed", ClientNoteID: "note-unplaced-after-trash", ClientInstanceID: "inst-trashed", ElementID: "el-trashed",
		ExpectedCanvasVersion: wsTrashed.CanvasVersion, Document: trashedNoteDoc,
		Canvas: makeScene([3]string{"el-trashed", "note-unplaced-after-trash", "inst-trashed"}),
		X:      10, Y: 20, Width: 320, Height: 180,
	}); err != nil {
		t.Fatal(err)
	}
	trashedLatest, err := store.GetWorkspace(ctx, wsTrashed.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.TrashWorkspace(ctx, wsTrashed.ID, trashedLatest.Version); err != nil {
		t.Fatal(err)
	}

	// Empty toggle note (non-empty by IsEmptyDocument) and blank note.
	if _, err := store.CreateNoteInstance(ctx, wsA.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-toggle", ClientNoteID: "note-toggle", ClientInstanceID: "inst-toggle", ElementID: "el-toggle",
		ExpectedCanvasVersion: resA2.Canvas.Version,
		Document:              mdDoc("<details>\n<summary></summary>\n\n</details>"),
		Canvas:                makeScene([3]string{"el-a1", "note-target", "inst-a1"}, [3]string{"el-a2", "note-target", "inst-a2"}, [3]string{"el-toggle", "note-toggle", "inst-toggle"}),
		X:                     780, Y: 20, Width: 320, Height: 180,
	}); err != nil {
		t.Fatal(err)
	}

	// Verify ListNotes summary fields.
	allRes, err := store.ListNotes(ctx, domain.NoteListQuery{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	all := allRes.Notes
	byID := map[string]domain.NoteSummary{}
	for _, s := range all {
		byID[s.ID] = s
	}
	targetSummary := byID["note-target"]
	if targetSummary.Label != "Target Design" || targetSummary.PlacementCount != 3 || len(targetSummary.WorkspaceIDs) != 2 || targetSummary.IsEmpty {
		t.Fatalf("target summary = %+v", targetSummary)
	}
	if utf8.RuneCountInString(targetSummary.Excerpt) > domain.MaxExcerptRunes {
		t.Fatalf("excerpt exceeded max runes: %d", utf8.RuneCountInString(targetSummary.Excerpt))
	}
	if byID["note-toggle"].IsEmpty {
		t.Fatalf("note-toggle should not be empty: %+v", byID["note-toggle"])
	}

	// Unplaced filter returns note-unplaced-after-trash (its workspace is trashed).
	unplacedRes, err := store.ListNotes(ctx, domain.NoteListQuery{Unplaced: true, Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	unplaced := unplacedRes.Notes
	if len(unplaced) != 1 || unplaced[0].ID != "note-unplaced-after-trash" || unplaced[0].PlacementCount != 0 || len(unplaced[0].WorkspaceIDs) != 0 {
		t.Fatalf("unplaced notes = %+v", unplaced)
	}

	// Placed filter, title sort, and pagination.
	placedRes, err := store.ListNotes(ctx, domain.NoteListQuery{Placed: "placed", Sort: "title", Limit: 1, Offset: 0})
	if err != nil {
		t.Fatal(err)
	}
	if placedRes.Total != 3 || !placedRes.HasMore || len(placedRes.Notes) != 1 {
		t.Fatalf("placed page 0 = %+v", placedRes)
	}

	// Clean query filter does not match JSON metadata or blockId.
	noiseRes, err := store.ListNotes(ctx, domain.NoteListQuery{Query: "paragraph", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(noiseRes.Notes) != 0 {
		t.Fatalf("noise query matched notes: %+v", noiseRes.Notes)
	}
	matchedRes, err := store.ListNotes(ctx, domain.NoteListQuery{Query: "target design", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(matchedRes.Notes) != 1 || matchedRes.Notes[0].ID != "note-target" {
		t.Fatalf("query match = %+v", matchedRes.Notes)
	}

	// Verify GetNoteInfo placements + backlinks.
	info, err := store.GetNoteInfo(ctx, "note-target")
	if err != nil {
		t.Fatal(err)
	}
	if info.NoteID != "note-target" || len(info.Placements) != 3 {
		t.Fatalf("info placements = %+v", info)
	}
	// Backlinks: 4 occurrences from note-ref (1 link + 1 embed + 2 distinct-block blockRefs) + 1 link from note-unplaced-after-trash.
	if len(info.Backlinks) != 5 {
		t.Fatalf("backlinks len = %d, want 5: %+v", len(info.Backlinks), info.Backlinks)
	}
	seenBacklinks := map[string]domain.NoteBacklinkInfo{}
	blockRefSourceBlocks := map[string]bool{}
	for _, bl := range info.Backlinks {
		seenBacklinks[bl.NoteID+":"+bl.Kind] = bl
		if bl.NoteID == "note-ref" && bl.Kind == domain.BacklinkKindBlockRef {
			blockRefSourceBlocks[bl.SourceBlockID] = true
		}
	}
	if len(blockRefSourceBlocks) != 2 {
		t.Fatalf("expected 2 distinct source blocks for note-ref blockRef backlinks, got %+v", info.Backlinks)
	}
	for _, kind := range []string{domain.BacklinkKindLink, domain.BacklinkKindEmbed, domain.BacklinkKindBlockRef} {
		bl, ok := seenBacklinks["note-ref:"+kind]
		if !ok || bl.WorkspaceID != wsB.ID || bl.WorkspaceTitle != "Beta Canvas" {
			t.Fatalf("missing/wrong note-ref %s backlink: %+v", kind, bl)
		}
	}
	unplacedBL, ok := seenBacklinks["note-unplaced-after-trash:link"]
	if !ok || unplacedBL.Label != "Orphaned Backlink" || unplacedBL.WorkspaceID != "" || unplacedBL.WorkspaceTitle != "" {
		t.Fatalf("unplaced backlink = %+v", unplacedBL)
	}

	if _, err := store.GetNoteInfo(ctx, "does-not-exist"); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("missing note info error = %v, want ErrNotFound", err)
	}
}

// --- merged from canvas_note_delete_test.go ---

func TestDeleteEmptyNoteRefusesPlacedOrContentfulNotesAndClearsUndoneOrphans(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-note-delete.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	workspace, err := store.CreateWorkspace(ctx, "Delete empty note")
	if err != nil {
		t.Fatal(err)
	}
	created, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "empty-request",
		ClientNoteID:          "empty-note",
		ClientInstanceID:      "empty-instance",
		ElementID:             "empty-element",
		ExpectedCanvasVersion: workspace.CanvasVersion,
		Document:              domain.EmptyDocV2(),
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: noteDeleteScene("empty-element", "empty-note", "empty-instance", false)},
		X:                     40, Y: 64, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}

	if err := store.DeleteEmptyNote(ctx, "empty-note"); !errors.Is(err, domain.ErrNoteInUse) {
		t.Fatalf("placed empty note delete = %v, want ErrNoteInUse", err)
	}

	// Undo removes the element from the Canvas but leaves its instance row behind.
	undone, err := store.UpdateCanvas(ctx, workspace.ID, domain.CanvasUpdate{
		Canvas:  domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: noteDeleteScene("empty-element", "empty-note", "empty-instance", true)},
		Version: created.Canvas.Version,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteEmptyNote(ctx, "empty-note"); err != nil {
		t.Fatalf("undone empty note delete = %v", err)
	}
	if _, err := store.GetNote(ctx, "empty-note"); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("deleted note lookup = %v, want ErrNotFound", err)
	}
	var orphans int
	if err := store.db.Writer().QueryRowContext(ctx, `SELECT COUNT(*) FROM canvas_note_instances WHERE id=?`, created.Instance.ID).Scan(&orphans); err != nil {
		t.Fatal(err)
	}
	if orphans != 0 {
		t.Fatalf("orphan instance rows after delete = %d, want 0", orphans)
	}
	if undone.Version <= created.Canvas.Version {
		t.Fatalf("undo did not advance Canvas version: %+v", undone)
	}

	contentful, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "contentful-request",
		ClientNoteID:          "contentful-note",
		ClientInstanceID:      "contentful-instance",
		ElementID:             "contentful-element",
		ExpectedCanvasVersion: undone.Version,
		Document:              mdDoc("kept"),
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: noteDeleteScene("contentful-element", "contentful-note", "contentful-instance", true)},
		X:                     40, Y: 64, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteEmptyNote(ctx, contentful.Note.ID); !errors.Is(err, domain.ErrNoteNotEmpty) {
		t.Fatalf("contentful note delete = %v, want ErrNotEmpty", err)
	}
	if err := store.DeleteEmptyNote(ctx, "missing-note"); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("missing note delete = %v, want ErrNotFound", err)
	}
}

func noteDeleteScene(elementID, noteID, instanceID string, deleted bool) json.RawMessage {
	data, _ := json.Marshal(map[string]any{
		"elements": []any{map[string]any{
			"id": elementID, "isDeleted": deleted, "x": 40, "y": 64, "width": 320, "height": 180,
			"customData": map[string]any{"notespaceNote": map[string]any{"noteId": noteID, "instanceId": instanceID}},
		}},
		"appState": map[string]any{}, "files": map[string]any{},
	})
	return data
}

// --- merged from canvas_note_trash_test.go ---

func TestCanvasNoteTrashLifecycle(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-note-trash.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	workspace, err := store.CreateWorkspace(ctx, "Trash lifecycle")
	if err != nil {
		t.Fatal(err)
	}
	created, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "trash-request", ClientNoteID: "trash-note", ClientInstanceID: "trash-instance",
		ElementID: "trash-element", ExpectedCanvasVersion: workspace.CanvasVersion,
		Document: mdDoc("zebrafinch research"),
		Canvas:   domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: noteDeleteScene("trash-element", "trash-note", "trash-instance", false)},
		X:        40, Y: 64, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}

	searchHits := func() int {
		results, err := store.Search(ctx, "zebrafinch")
		if err != nil {
			t.Fatal(err)
		}
		return len(results)
	}
	if searchHits() == 0 {
		t.Fatal("active note is not searchable")
	}

	if err := store.TrashNote(ctx, "trash-note"); err != nil {
		t.Fatalf("trash placed contentful note = %v", err)
	}
	if err := store.TrashNote(ctx, "trash-note"); !errors.Is(err, domain.ErrNoteTrashed) {
		t.Fatalf("second trash = %v, want ErrNoteTrashed", err)
	}
	if err := store.TrashNote(ctx, "missing-note"); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("trash missing note = %v, want ErrNotFound", err)
	}

	trashed, err := store.GetNote(ctx, "trash-note")
	if err != nil || trashed.DeletedAt == "" || trashed.Revision != created.Note.Revision {
		t.Fatalf("trashed note = %+v, %v; want readable with deletedAt and unchanged revision", trashed, err)
	}
	if _, err := store.UpdateNote(ctx, "trash-note", domain.UpdateNoteRequest{Document: created.Note.Document, ExpectedRevision: trashed.Revision}); !errors.Is(err, domain.ErrNoteTrashed) {
		t.Fatalf("update trashed note = %v, want ErrNoteTrashed", err)
	}
	if _, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "again-request", ClientNoteID: "again-note", ClientInstanceID: "again-instance",
		ExistingNoteID: "trash-note", ElementID: "again-element", ExpectedCanvasVersion: created.Canvas.Version,
		Canvas: domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: noteDeleteScene("again-element", "trash-note", "again-instance", false)},
		X:      40, Y: 64, Width: 320, Height: 180,
	}); !errors.Is(err, domain.ErrNoteTrashed) {
		t.Fatalf("place trashed note = %v, want ErrNoteTrashed", err)
	}

	listed, err := store.ListNotes(ctx, domain.NoteListQuery{Limit: 50})
	if err != nil || len(listed.Notes) != 0 {
		t.Fatalf("library list with only a trashed note = %+v, %v; want empty", listed, err)
	}
	if hits := searchHits(); hits != 0 {
		t.Fatalf("trashed note search hits = %d, want 0", hits)
	}
	items, err := store.ListTrashedNotes(ctx)
	if err != nil || len(items) != 1 || items[0].ID != "trash-note" || items[0].PlacementCount != 1 || items[0].Label != "zebrafinch research" {
		t.Fatalf("trashed notes = %+v, %v", items, err)
	}

	if err := store.DeleteEmptyNote(ctx, "trash-note"); !errors.Is(err, domain.ErrNoteNotEmpty) {
		t.Fatalf("guarded delete of trashed contentful note = %v, want ErrNotEmpty", err)
	}

	archive, err := store.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}

	if err := store.RestoreTrashedNote(ctx, "trash-note"); err != nil {
		t.Fatalf("restore = %v", err)
	}
	restored, err := store.GetNote(ctx, "trash-note")
	if err != nil || restored.DeletedAt != "" {
		t.Fatalf("note after restore = %+v, %v", restored, err)
	}
	if err := store.RestoreTrashedNote(ctx, "trash-note"); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("restore active note = %v, want ErrNotFound", err)
	}
	if err := store.DeleteTrashedNote(ctx, "trash-note"); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("permanent delete of active note = %v, want ErrNotFound", err)
	}
	if hits := searchHits(); hits == 0 {
		t.Fatal("restored note is not searchable again")
	}
	if _, err := store.UpdateNote(ctx, "trash-note", domain.UpdateNoteRequest{Document: created.Note.Document, ExpectedRevision: restored.Revision}); err != nil {
		t.Fatalf("update restored note = %v", err)
	}

	// The archive taken while the note was trashed keeps it trashed after restore.
	if err := store.RestoreBackupArchive(ctx, archive); err != nil {
		t.Fatal(err)
	}
	fromBackup, err := store.GetNote(ctx, "trash-note")
	if err != nil || fromBackup.DeletedAt == "" {
		t.Fatalf("note after backup restore = %+v, %v; want still trashed", fromBackup, err)
	}

	if err := store.DeleteTrashedNote(ctx, "trash-note"); err != nil {
		t.Fatalf("permanent delete = %v", err)
	}
	if _, err := store.GetNote(ctx, "trash-note"); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("note after permanent delete = %v, want ErrNotFound", err)
	}
}

func TestListNotesKindFilter(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "notes-kind-filter.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	for _, tc := range []struct {
		kind string
		text string
	}{
		{kind: domain.NoteKindNote, text: "Plain note"},
		{kind: domain.NoteKindJournal, text: "Daily journal"},
		{kind: domain.NoteKindSource, text: "PDF source"},
		{kind: domain.NoteKindHighlight, text: "Key highlight"},
	} {
		if _, err := store.CreateNote(ctx, domain.CreateNoteRequest{
			Kind:     tc.kind,
			Document: mdDoc(tc.text),
		}); err != nil {
			t.Fatalf("CreateNote(%q): %v", tc.kind, err)
		}
	}

	for _, kind := range []string{domain.NoteKindJournal, domain.NoteKindSource, domain.NoteKindHighlight} {
		res, err := store.ListNotes(ctx, domain.NoteListQuery{Kind: kind, Limit: 50})
		if err != nil {
			t.Fatalf("ListNotes(Kind=%q): %v", kind, err)
		}
		if res.Total != 1 || len(res.Notes) != 1 || res.Notes[0].Kind != kind {
			t.Fatalf("ListNotes(Kind=%q) = %+v, want 1 note of kind %q", kind, res, kind)
		}
	}

	allRes, err := store.ListNotes(ctx, domain.NoteListQuery{Kind: "all", Limit: 50})
	if err != nil {
		t.Fatalf("ListNotes(Kind=all): %v", err)
	}
	if allRes.Total != 4 || len(allRes.Notes) != 4 {
		t.Fatalf("ListNotes(Kind=all) = %+v, want 4 notes", allRes)
	}

	if _, err := store.ListNotes(ctx, domain.NoteListQuery{Kind: "invalid-kind"}); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("ListNotes(Kind=invalid-kind) error = %v, want ErrNoteInvalid", err)
	}
}

func TestNoteRevisionHistoryAndRestore(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "note-revisions.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	created, err := store.CreateNote(ctx, domain.CreateNoteRequest{
		Document: mdDoc("# Initial Title\nFirst body"),
	})
	if err != nil {
		t.Fatalf("CreateNote: %v", err)
	}

	revisions, err := store.ListNoteRevisions(ctx, created.ID)
	if err != nil {
		t.Fatalf("ListNoteRevisions(empty): %v", err)
	}
	if len(revisions) != 0 {
		t.Fatalf("initial revisions = %d, want 0", len(revisions))
	}

	updated1, err := store.UpdateNote(ctx, created.ID, domain.UpdateNoteRequest{
		Document:         mdDoc("# Second Title\nSecond body"),
		ExpectedRevision: created.Revision,
	})
	if err != nil {
		t.Fatalf("UpdateNote 1: %v", err)
	}
	updated2, err := store.UpdateNote(ctx, created.ID, domain.UpdateNoteRequest{
		Document:         mdDoc("# Third Title\nThird body"),
		ExpectedRevision: updated1.Revision,
	})
	if err != nil {
		t.Fatalf("UpdateNote 2: %v", err)
	}

	revisions, err = store.ListNoteRevisions(ctx, created.ID)
	if err != nil {
		t.Fatalf("ListNoteRevisions: %v", err)
	}
	if len(revisions) != 2 {
		t.Fatalf("revisions len = %d, want 2", len(revisions))
	}
	if revisions[0].Revision != 2 || revisions[0].Label != "Second Title" {
		t.Fatalf("revisions[0] = %+v, want revision 2 / Second Title", revisions[0])
	}
	if revisions[1].Revision != 1 || revisions[1].Label != "Initial Title" {
		t.Fatalf("revisions[1] = %+v, want revision 1 / Initial Title", revisions[1])
	}

	restored, err := store.RestoreNoteRevision(ctx, created.ID, revisions[1].ID)
	if err != nil {
		t.Fatalf("RestoreNoteRevision: %v", err)
	}
	if restored.Revision != updated2.Revision+1 {
		t.Fatalf("restored revision = %d, want %d", restored.Revision, updated2.Revision+1)
	}
	if string(restored.Document) != string(created.Document) {
		t.Fatalf("restored document = %s, want %s", restored.Document, created.Document)
	}

	afterRestore, err := store.ListNoteRevisions(ctx, created.ID)
	if err != nil {
		t.Fatalf("ListNoteRevisions after restore: %v", err)
	}
	if len(afterRestore) != 3 {
		t.Fatalf("revisions len after restore = %d, want 3", len(afterRestore))
	}
	if afterRestore[0].Revision != updated2.Revision || afterRestore[0].Label != "Third Title" {
		t.Fatalf("pre-restore snapshot = %+v, want revision %d / Third Title", afterRestore[0], updated2.Revision)
	}

	// Restore is reversible: restoring the pre-restore snapshot brings back Third Title.
	reverted, err := store.RestoreNoteRevision(ctx, created.ID, afterRestore[0].ID)
	if err != nil {
		t.Fatalf("RestoreNoteRevision (reverse): %v", err)
	}
	if string(reverted.Document) != string(updated2.Document) {
		t.Fatalf("reverted document = %s, want %s", reverted.Document, updated2.Document)
	}
}

func TestNoteHighlightsCRUDAndCascade(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "note-highlights.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	source, err := store.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Paper Title\nSource body"),
	})
	if err != nil {
		t.Fatalf("CreateNote source: %v", err)
	}

	emptyList, err := store.ListNoteHighlights(ctx, source.ID)
	if err != nil {
		t.Fatalf("ListNoteHighlights empty: %v", err)
	}
	if len(emptyList) != 0 {
		t.Fatalf("emptyList len = %d, want 0", len(emptyList))
	}

	// Text highlight (default color -> yellow)
	textRes, err := store.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{
		Kind:       "text",
		Page:       3,
		Rects:      []domain.NoteHighlightRect{{X: 0.1, Y: 0.2, Width: 0.5, Height: 0.04}},
		Quote:      "Important claim",
		Annotation: "Check methodology",
	})
	if err != nil {
		t.Fatalf("CreateNoteHighlight text: %v", err)
	}
	if textRes.Highlight.Color != "yellow" {
		t.Fatalf("default color = %q, want yellow", textRes.Highlight.Color)
	}
	if textRes.Note.Kind != domain.NoteKindHighlight || textRes.Note.Revision != 1 {
		t.Fatalf("highlight note = %+v, want kind=highlight revision=1", textRes.Note)
	}
	if !domain.IsDocV2(textRes.Note.Document) ||
		strings.Contains(string(textRes.Note.Document), `"type":"blockquote"`) ||
		!strings.Contains(string(textRes.Note.Document), `"type":"paragraph"`) ||
		!strings.Contains(string(textRes.Note.Document), "Important claim") ||
		!strings.Contains(string(textRes.Note.Document), "Check methodology") ||
		!strings.Contains(string(textRes.Note.Document), `"Paper Title · p. 3"`) ||
		!strings.Contains(string(textRes.Note.Document), "/cards/"+source.ID+"?page=3&highlightId="+textRes.Highlight.ID) {
		t.Fatalf("unexpected text highlight document: %s", textRes.Note.Document)
	}

	// Area highlight
	areaRes, err := store.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{
		Kind:         "area",
		Color:        "blue",
		Page:         1,
		Rects:        []domain.NoteHighlightRect{{X: 0.2, Y: 0.3, Width: 0.4, Height: 0.2}},
		CropAssetSrc: "/api/notes/src/assets/crop.png",
	})
	if err != nil {
		t.Fatalf("CreateNoteHighlight area: %v", err)
	}
	if !domain.IsDocV2(areaRes.Note.Document) ||
		!strings.Contains(string(areaRes.Note.Document), `"type":"imageBlock"`) ||
		!strings.Contains(string(areaRes.Note.Document), `"/api/notes/src/assets/crop.png"`) ||
		!strings.Contains(string(areaRes.Note.Document), `"Paper Title · p. 1"`) ||
		!strings.Contains(string(areaRes.Note.Document), "/cards/"+source.ID+"?page=1&highlightId="+areaRes.Highlight.ID) {
		t.Fatalf("unexpected area highlight document: %s", areaRes.Note.Document)
	}

	// Timestamp highlight
	tsRes, err := store.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{
		Kind:             "timestamp",
		Color:            "green",
		TimestampSeconds: 42.5,
		Quote:            "Key moment",
	})
	if err != nil {
		t.Fatalf("CreateNoteHighlight timestamp: %v", err)
	}
	if !domain.IsDocV2(tsRes.Note.Document) ||
		!strings.Contains(string(tsRes.Note.Document), "/cards/"+source.ID+"?t=42.5&highlightId="+tsRes.Highlight.ID) {
		t.Fatalf("unexpected timestamp highlight document: %s", tsRes.Note.Document)
	}

	// Validation checks
	if _, err := store.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{Kind: "bogus"}); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("invalid kind err = %v, want ErrNoteInvalid", err)
	}
	if _, err := store.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{Kind: "text", Color: "crimson"}); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("invalid color err = %v, want ErrNoteInvalid", err)
	}
	if _, err := store.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{
		Kind:  "text",
		Rects: []domain.NoteHighlightRect{{X: 1.5, Y: 0.1, Width: 0.2, Height: 0.2}},
	}); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("invalid rect err = %v, want ErrNoteInvalid", err)
	}
	if _, err := store.CreateNoteHighlight(ctx, "missing-note", domain.CreateNoteHighlightRequest{Kind: "text"}); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("missing source err = %v, want ErrNoteNotFound", err)
	}

	// Ordering: page 0 (ts 42.5), page 1 (area), page 3 (text)
	list, err := store.ListNoteHighlights(ctx, source.ID)
	if err != nil {
		t.Fatalf("ListNoteHighlights: %v", err)
	}
	if len(list) != 3 {
		t.Fatalf("list len = %d, want 3", len(list))
	}
	if list[0].ID != tsRes.Highlight.ID || list[1].ID != areaRes.Highlight.ID || list[2].ID != textRes.Highlight.ID {
		t.Fatalf("unexpected order: %+v", list)
	}
	if list[2].Label == "" || list[2].Excerpt == "" {
		t.Fatalf("expected derived Label and Excerpt, got %+v", list[2])
	}

	// Delete one highlight
	if err := store.DeleteNoteHighlight(ctx, source.ID, areaRes.Highlight.ID); err != nil {
		t.Fatalf("DeleteNoteHighlight: %v", err)
	}
	if err := store.DeleteNoteHighlight(ctx, source.ID, areaRes.Highlight.ID); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("repeat DeleteNoteHighlight err = %v, want ErrNoteNotFound", err)
	}

	// Cascade on source note deletion
	if err := store.TrashNote(ctx, source.ID); err != nil {
		t.Fatalf("TrashNote: %v", err)
	}
	if _, err := store.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{Kind: "text"}); !errors.Is(err, domain.ErrNoteTrashed) {
		t.Fatalf("trashed source err = %v, want ErrNoteTrashed", err)
	}
	if err := store.DeleteTrashedNote(ctx, source.ID); err != nil {
		t.Fatalf("DeleteTrashedNote: %v", err)
	}

	var remaining int
	if err := store.db.ReadPool().QueryRowContext(ctx, `SELECT COUNT(*) FROM note_highlights WHERE source_note_id=?`, source.ID).Scan(&remaining); err != nil {
		t.Fatalf("count remaining highlights: %v", err)
	}
	if remaining != 0 {
		t.Fatalf("remaining highlights after cascade = %d, want 0", remaining)
	}
}

func TestUpdateNoteHighlight(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "note-highlights-update.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	source, err := store.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# PDF Manual\nDetails"),
	})
	if err != nil {
		t.Fatalf("CreateNote source: %v", err)
	}

	otherSource, err := store.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Other Source"),
	})
	if err != nil {
		t.Fatalf("CreateNote otherSource: %v", err)
	}

	created, err := store.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{
		Kind:  "text",
		Color: "yellow",
		Page:  4,
		Rects: []domain.NoteHighlightRect{{X: 0.1, Y: 0.25, Width: 0.4, Height: 0.05}},
		Quote: "Deep link highlight",
	})
	if err != nil {
		t.Fatalf("CreateNoteHighlight: %v", err)
	}
	wantLink := "/cards/" + source.ID + "?page=4&highlightId=" + created.Highlight.ID
	if !strings.Contains(string(created.Note.Document), `"PDF Manual · p. 4"`) || !strings.Contains(string(created.Note.Document), wantLink) {
		t.Fatalf("highlight document missing deep link %q: %s", wantLink, created.Note.Document)
	}

	// Page 0 omits "· p. 0" while keeping highlightId in link
	pageZero, err := store.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{
		Kind:  "text",
		Quote: "No page number",
	})
	if err != nil {
		t.Fatalf("CreateNoteHighlight page 0: %v", err)
	}
	wantZeroLink := "/cards/" + source.ID + "?page=0&highlightId=" + pageZero.Highlight.ID
	if !strings.Contains(string(pageZero.Note.Document), `"PDF Manual"`) || strings.Contains(string(pageZero.Note.Document), "p. 0") || !strings.Contains(string(pageZero.Note.Document), wantZeroLink) {
		t.Fatalf("page 0 highlight document missing %q: %s", wantZeroLink, pageZero.Note.Document)
	}

	// Valid color update
	updated, err := store.UpdateNoteHighlight(ctx, source.ID, created.Highlight.ID, domain.UpdateNoteHighlightRequest{
		Color: "purple",
	})
	if err != nil {
		t.Fatalf("UpdateNoteHighlight: %v", err)
	}
	if updated.ID != created.Highlight.ID ||
		updated.SourceNoteID != source.ID ||
		updated.HighlightNoteID != created.Highlight.HighlightNoteID ||
		updated.Color != "purple" ||
		updated.Page != 4 ||
		len(updated.Rects) != 1 ||
		updated.Quote != "Deep link highlight" ||
		updated.Label == "" ||
		updated.Excerpt == "" {
		t.Fatalf("unexpected updated highlight: %+v", updated)
	}

	// Verify persisted via ListNoteHighlights
	list, err := store.ListNoteHighlights(ctx, source.ID)
	if err != nil {
		t.Fatalf("ListNoteHighlights: %v", err)
	}
	foundUpdated := false
	for _, item := range list {
		if item.ID == created.Highlight.ID {
			foundUpdated = true
			if item.Color != "purple" {
				t.Fatalf("persisted color = %q, want purple", item.Color)
			}
		}
	}
	if !foundUpdated {
		t.Fatalf("updated highlight %q not found in list: %+v", created.Highlight.ID, list)
	}

	// Invalid color
	if _, err := store.UpdateNoteHighlight(ctx, source.ID, created.Highlight.ID, domain.UpdateNoteHighlightRequest{Color: "crimson"}); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("invalid color err = %v, want ErrNoteInvalid", err)
	}
	if _, err := store.UpdateNoteHighlight(ctx, source.ID, created.Highlight.ID, domain.UpdateNoteHighlightRequest{Color: ""}); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("empty color err = %v, want ErrNoteInvalid", err)
	}

	// Invalid IDs
	if _, err := store.UpdateNoteHighlight(ctx, "", created.Highlight.ID, domain.UpdateNoteHighlightRequest{Color: "blue"}); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("invalid sourceNoteID err = %v, want ErrNoteInvalid", err)
	}
	if _, err := store.UpdateNoteHighlight(ctx, source.ID, "", domain.UpdateNoteHighlightRequest{Color: "blue"}); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("invalid highlightID err = %v, want ErrNoteInvalid", err)
	}

	// Missing highlight ID or mismatched source note ID
	if _, err := store.UpdateNoteHighlight(ctx, source.ID, "missing-highlight", domain.UpdateNoteHighlightRequest{Color: "blue"}); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("missing highlight err = %v, want ErrNoteNotFound", err)
	}
	if _, err := store.UpdateNoteHighlight(ctx, otherSource.ID, created.Highlight.ID, domain.UpdateNoteHighlightRequest{Color: "blue"}); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("wrong source note err = %v, want ErrNoteNotFound", err)
	}
}

func TestUpdateCanvasReconcilesNoteInstancesUndoRedoAndTrash(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-reconcile.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ws, err := st.CreateWorkspace(ctx, "Reconcile Board")
	if err != nil {
		t.Fatal(err)
	}

	type sceneItem struct {
		elementID  string
		noteID     string
		instanceID string
		deleted    bool
		compact    *bool
		x, y, w, h float64
	}
	buildScene := func(items ...sceneItem) domain.CanvasSnapshot {
		elements := make([]any, 0, len(items))
		for _, it := range items {
			ref := map[string]any{
				"noteId":     it.noteID,
				"instanceId": it.instanceID,
			}
			if it.compact != nil {
				ref["compact"] = *it.compact
			}
			elements = append(elements, map[string]any{
				"id":        it.elementID,
				"isDeleted": it.deleted,
				"x":         it.x,
				"y":         it.y,
				"width":     it.w,
				"height":    it.h,
				"customData": map[string]any{
					"notespaceNote": ref,
				},
			})
		}
		data, _ := json.Marshal(map[string]any{
			"elements": elements,
			"appState": map[string]any{},
			"files":    map[string]any{},
		})
		return domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: data}
	}

	itemA := sceneItem{elementID: "el-a", noteID: "note-a", instanceID: "inst-a", x: 10, y: 20, w: 320, h: 180}
	itemB := sceneItem{elementID: "el-b", noteID: "note-b", instanceID: "inst-b", x: 400, y: 20, w: 320, h: 180}
	itemC := sceneItem{elementID: "el-c", noteID: "note-c", instanceID: "inst-c", x: 780, y: 20, w: 320, h: 180}
	itemD := sceneItem{elementID: "el-d", noteID: "note-d", instanceID: "inst-d", x: 1160, y: 20, w: 320, h: 180}

	resA, err := st.CreateNoteInstance(ctx, ws.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-a", ClientNoteID: itemA.noteID, ClientInstanceID: itemA.instanceID, ElementID: itemA.elementID,
		ExpectedCanvasVersion: ws.CanvasVersion, Document: mdDoc("# Active Alpha\n\nquicksilver payload"),
		Canvas: buildScene(itemA), X: itemA.x, Y: itemA.y, Width: itemA.w, Height: itemA.h,
	})
	if err != nil {
		t.Fatal(err)
	}
	resB, err := st.CreateNoteInstance(ctx, ws.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-b", ClientNoteID: itemB.noteID, ClientInstanceID: itemB.instanceID, ElementID: itemB.elementID,
		ExpectedCanvasVersion: resA.Canvas.Version, Document: mdDoc("# Active Beta\n\nsteady anchor"),
		Canvas: buildScene(itemA, itemB), X: itemB.x, Y: itemB.y, Width: itemB.w, Height: itemB.h,
	})
	if err != nil {
		t.Fatal(err)
	}
	resC, err := st.CreateNoteInstance(ctx, ws.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-c", ClientNoteID: itemC.noteID, ClientInstanceID: itemC.instanceID, ElementID: itemC.elementID,
		ExpectedCanvasVersion: resB.Canvas.Version, Document: mdDoc("# Soon Trashed\n\nvanishing card"),
		Canvas: buildScene(itemA, itemB, itemC), X: itemC.x, Y: itemC.y, Width: itemC.w, Height: itemC.h,
	})
	if err != nil {
		t.Fatal(err)
	}
	resD, err := st.CreateNoteInstance(ctx, ws.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-d", ClientNoteID: itemD.noteID, ClientInstanceID: itemD.instanceID, ElementID: itemD.elementID,
		ExpectedCanvasVersion: resC.Canvas.Version, Document: mdDoc("# Soon Purged\n\npermanently gone"),
		Canvas: buildScene(itemA, itemB, itemC, itemD), X: itemD.x, Y: itemD.y, Width: itemD.w, Height: itemD.h,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Warm search index so note-a is indexed as placed in ws.
	initialHits, err := st.Search(ctx, "quicksilver")
	if err != nil {
		t.Fatal(err)
	}
	if len(initialHits) != 1 || initialHits[0].NoteID != itemA.noteID || initialHits[0].WorkspaceID != ws.ID || initialHits[0].InstanceID != itemA.instanceID {
		t.Fatalf("initial search hits = %+v, want placed note-a", initialHits)
	}

	// Trash note-c (element still live on canvas -> PlacementCount stays 1), and trash+purge note-d.
	if err := st.TrashNote(ctx, itemC.noteID); err != nil {
		t.Fatal(err)
	}
	if err := st.TrashNote(ctx, itemD.noteID); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteTrashedNote(ctx, itemD.noteID); err != nil {
		t.Fatal(err)
	}

	trashedBefore, err := st.ListTrashedNotes(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(trashedBefore) != 1 || trashedBefore[0].ID != itemC.noteID || trashedBefore[0].PlacementCount != 1 {
		t.Fatalf("trashed notes before canvas delete = %+v, want note-c with placementCount=1", trashedBefore)
	}

	// Canvas Undo / delete marks note-a and note-c elements as isDeleted: true (note-d already purged).
	itemADeleted := itemA
	itemADeleted.deleted = true
	itemCDeleted := itemC
	itemCDeleted.deleted = true
	itemDDeleted := itemD
	itemDDeleted.deleted = true

	afterUndo, err := st.UpdateCanvas(ctx, ws.ID, domain.CanvasUpdate{
		Canvas:  buildScene(itemADeleted, itemB, itemCDeleted, itemDDeleted),
		Version: resD.Canvas.Version,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Verify canvas_note_instances pruned note-a and note-c while keeping note-b.
	var instCount int
	if err := st.db.ReadPool().QueryRowContext(ctx, `SELECT COUNT(*) FROM canvas_note_instances WHERE workspace_id=?`, ws.ID).Scan(&instCount); err != nil {
		t.Fatal(err)
	}
	if instCount != 1 {
		t.Fatalf("canvas_note_instances count after undo = %d, want 1", instCount)
	}

	// ListNotes reports note-a with PlacementCount 0 and returns it under Unplaced.
	allNotes, err := st.ListNotes(ctx, domain.NoteListQuery{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	summaryByID := map[string]domain.NoteSummary{}
	for _, n := range allNotes.Notes {
		summaryByID[n.ID] = n
	}
	if sA, ok := summaryByID[itemA.noteID]; !ok || sA.PlacementCount != 0 || len(sA.WorkspaceIDs) != 0 {
		t.Fatalf("note-a summary after undo = %+v (ok=%v), want placementCount=0", sA, ok)
	}
	if sB, ok := summaryByID[itemB.noteID]; !ok || sB.PlacementCount != 1 {
		t.Fatalf("note-b summary after undo = %+v (ok=%v), want placementCount=1", sB, ok)
	}

	unplaced, err := st.ListNotes(ctx, domain.NoteListQuery{Unplaced: true, Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(unplaced.Notes) != 1 || unplaced.Notes[0].ID != itemA.noteID {
		t.Fatalf("unplaced notes after undo = %+v, want [note-a]", unplaced.Notes)
	}

	// GetNoteInfo for note-a has 0 placements.
	infoAfterUndo, err := st.GetNoteInfo(ctx, itemA.noteID)
	if err != nil {
		t.Fatal(err)
	}
	if len(infoAfterUndo.Placements) != 0 {
		t.Fatalf("note-a placements after undo = %+v, want empty", infoAfterUndo.Placements)
	}

	// ListTrashedNotes now reports note-c with PlacementCount 0.
	trashedAfterUndo, err := st.ListTrashedNotes(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(trashedAfterUndo) != 1 || trashedAfterUndo[0].ID != itemC.noteID || trashedAfterUndo[0].PlacementCount != 0 {
		t.Fatalf("trashed notes after undo = %+v, want note-c placementCount=0", trashedAfterUndo)
	}

	// Search must have invalidated note-a's meta BEFORE pruning and now report note-a as unplaced.
	searchAfterUndo, err := st.Search(ctx, "quicksilver")
	if err != nil {
		t.Fatal(err)
	}
	if len(searchAfterUndo) != 1 || searchAfterUndo[0].NoteID != itemA.noteID || searchAfterUndo[0].WorkspaceID != "" || searchAfterUndo[0].InstanceID != "" {
		t.Fatalf("search after undo = %+v, want unplaced note-a", searchAfterUndo)
	}

	// Canvas Redo restores note-a, note-c (trashed), and note-d (deleted) elements back to isDeleted: false.
	compactTrue := true
	itemARedo := itemA
	itemARedo.x = 120
	itemARedo.y = 140
	itemARedo.compact = &compactTrue

	if _, err := st.UpdateCanvas(ctx, ws.ID, domain.CanvasUpdate{
		Canvas:  buildScene(itemARedo, itemB, itemC, itemD),
		Version: afterUndo.Version,
	}); err != nil {
		t.Fatal(err)
	}

	// Active note-a placement is restored with updated geometry and compact flag.
	infoAfterRedo, err := st.GetNoteInfo(ctx, itemA.noteID)
	if err != nil {
		t.Fatal(err)
	}
	if len(infoAfterRedo.Placements) != 1 || infoAfterRedo.Placements[0].InstanceID != itemA.instanceID || !infoAfterRedo.Placements[0].Compact {
		t.Fatalf("note-a placements after redo = %+v, want restored compact placement", infoAfterRedo.Placements)
	}
	searchAfterRedo, err := st.Search(ctx, "quicksilver")
	if err != nil {
		t.Fatal(err)
	}
	if len(searchAfterRedo) != 1 || searchAfterRedo[0].WorkspaceID != ws.ID || searchAfterRedo[0].InstanceID != itemA.instanceID {
		t.Fatalf("search after redo = %+v, want placed note-a in ws", searchAfterRedo)
	}

	// Trashed note-c and permanently deleted note-d must NOT have placement rows re-inserted.
	trashedAfterRedo, err := st.ListTrashedNotes(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(trashedAfterRedo) != 1 || trashedAfterRedo[0].ID != itemC.noteID || trashedAfterRedo[0].PlacementCount != 0 {
		t.Fatalf("trashed notes after redo = %+v, want note-c placementCount=0", trashedAfterRedo)
	}
	var nonActiveInstances int
	if err := st.db.ReadPool().QueryRowContext(ctx, `SELECT COUNT(*) FROM canvas_note_instances WHERE note_id IN (?,?)`, itemC.noteID, itemD.noteID).Scan(&nonActiveInstances); err != nil {
		t.Fatal(err)
	}
	if nonActiveInstances != 0 {
		t.Fatalf("redo recreated instances for trashed/deleted notes = %d, want 0", nonActiveInstances)
	}
}

func TestDeleteNoteHighlightTrashesNoteAndClearsBacklinkAndSearch(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "highlight-delete-clean.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	source, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Distributed Paper\n\nMain thesis"),
	})
	if err != nil {
		t.Fatal(err)
	}

	created, err := st.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{
		Kind:       "text",
		Page:       2,
		Rects:      []domain.NoteHighlightRect{{X: 0.1, Y: 0.2, Width: 0.4, Height: 0.05}},
		Quote:      "ephemeron consensus quote",
		Annotation: "highlight annotation",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Before delete: backlink exists on source, highlight appears in ListNotes and Search.
	infoBefore, err := st.GetNoteInfo(ctx, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(infoBefore.Backlinks) != 1 || infoBefore.Backlinks[0].NoteID != created.Note.ID {
		t.Fatalf("backlinks before delete = %+v, want highlight note %q", infoBefore.Backlinks, created.Note.ID)
	}
	hitsBefore, err := st.Search(ctx, "ephemeron")
	if err != nil {
		t.Fatal(err)
	}
	if len(hitsBefore) != 1 || hitsBefore[0].NoteID != created.Note.ID {
		t.Fatalf("search before delete = %+v, want highlight note", hitsBefore)
	}

	// Delete the highlight.
	if err := st.DeleteNoteHighlight(ctx, source.ID, created.Highlight.ID); err != nil {
		t.Fatalf("DeleteNoteHighlight: %v", err)
	}

	// Linked highlight note is soft-trashed, outgoing refs cleared, backlink gone, excluded from ListNotes & Search.
	hlNote, err := st.GetNote(ctx, created.Note.ID)
	if err != nil {
		t.Fatalf("GetNote(highlight): %v", err)
	}
	if hlNote.DeletedAt == "" {
		t.Fatalf("expected highlight note to be soft-trashed, got %+v", hlNote)
	}

	infoAfter, err := st.GetNoteInfo(ctx, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(infoAfter.Backlinks) != 0 {
		t.Fatalf("backlinks after highlight delete = %+v, want empty", infoAfter.Backlinks)
	}

	var refCount int
	if err := st.db.ReadPool().QueryRowContext(ctx, `SELECT COUNT(*) FROM note_references WHERE source_note_id=?`, created.Note.ID).Scan(&refCount); err != nil {
		t.Fatal(err)
	}
	if refCount != 0 {
		t.Fatalf("highlight outgoing note_references count = %d, want 0", refCount)
	}

	listed, err := st.ListNotes(ctx, domain.NoteListQuery{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range listed.Notes {
		if n.ID == created.Note.ID {
			t.Fatalf("deleted highlight note still returned by ListNotes: %+v", n)
		}
	}

	hitsAfter, err := st.Search(ctx, "ephemeron")
	if err != nil {
		t.Fatal(err)
	}
	if len(hitsAfter) != 0 {
		t.Fatalf("search hits after highlight delete = %+v, want 0", hitsAfter)
	}
}

func TestTrashNoteClearsReferencesAndExcludesRelatedIntermediaries(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "trash-related-clean.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	board, err := st.CreateWorkspace(ctx, "Focus Board")
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateWorkspace(ctx, "Remote Board")
	if err != nil {
		t.Fatal(err)
	}

	makeScene := func(items ...[3]string) domain.CanvasSnapshot {
		elements := make([]any, 0, len(items))
		for _, item := range items {
			elements = append(elements, map[string]any{
				"id": item[0], "isDeleted": false, "x": 10, "y": 20, "width": 320, "height": 180,
				"customData": map[string]any{"notespaceNote": map[string]any{
					"noteId": item[1], "instanceId": item[2],
				}},
			})
		}
		data, _ := json.Marshal(map[string]any{"elements": elements, "appState": map[string]any{}, "files": map[string]any{}})
		return domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: data}
	}

	anchor, err := st.CreateNoteInstance(ctx, board.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-anchor", ClientNoteID: "note-anchor", ClientInstanceID: "inst-anchor", ElementID: "el-anchor",
		ExpectedCanvasVersion: board.CanvasVersion, Document: mdDoc("# Anchor"),
		Canvas: makeScene([3]string{"el-anchor", "note-anchor", "inst-anchor"}),
		X:      10, Y: 20, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	intermediary, err := st.CreateNoteInstance(ctx, board.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-inter", ClientNoteID: "note-inter", ClientInstanceID: "inst-inter", ElementID: "el-inter",
		ExpectedCanvasVersion: anchor.Canvas.Version,
		Document:              mdDoc("# Intermediary soliloquy\n\nLinks [out](/workspaces/" + other.ID + "?noteId=note-out)"),
		Canvas:                makeScene([3]string{"el-anchor", "note-anchor", "inst-anchor"}, [3]string{"el-inter", "note-inter", "inst-inter"}),
		X:                     400, Y: 20, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}

	outNote, err := st.CreateNoteInstance(ctx, other.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-out", ClientNoteID: "note-out", ClientInstanceID: "inst-out", ElementID: "el-out",
		ExpectedCanvasVersion: other.CanvasVersion, Document: mdDoc("# Outgoing Target"),
		Canvas: makeScene([3]string{"el-out", "note-out", "inst-out"}),
		X:      10, Y: 20, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	inNote, err := st.CreateNoteInstance(ctx, other.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-in", ClientNoteID: "note-in", ClientInstanceID: "inst-in", ElementID: "el-in",
		ExpectedCanvasVersion: outNote.Canvas.Version,
		Document:              mdDoc("# Incoming Source\n\nPoints to [inter](/workspaces/" + board.ID + "?noteId=note-inter)"),
		Canvas:                makeScene([3]string{"el-out", "note-out", "inst-out"}, [3]string{"el-in", "note-in", "inst-in"}),
		X:                     400, Y: 20, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	taggedPeer, err := st.CreateNoteInstance(ctx, other.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-tag", ClientNoteID: "note-tag-peer", ClientInstanceID: "inst-tag", ElementID: "el-tag",
		ExpectedCanvasVersion: inNote.Canvas.Version, Document: mdDoc("# Tagged Peer"),
		Canvas: makeScene([3]string{"el-out", "note-out", "inst-out"}, [3]string{"el-in", "note-in", "inst-in"}, [3]string{"el-tag", "note-tag-peer", "inst-tag"}),
		X:      780, Y: 20, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}

	tag, err := st.CreateTag(ctx, "BridgeTag")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.BatchUpdateNoteTags(ctx, domain.BatchNoteTagsRequest{
		NoteIDs:   []string{intermediary.Note.ID, taggedPeer.Note.ID},
		AddTagIDs: []string{tag.ID},
	}); err != nil {
		t.Fatal(err)
	}

	// Warm search index and verify pre-trash related results.
	if hits, err := st.Search(ctx, "soliloquy"); err != nil || len(hits) != 1 {
		t.Fatalf("pre-trash search = %+v, err=%v", hits, err)
	}
	relBefore, err := st.ListNotes(ctx, domain.NoteListQuery{
		Scope:          "related",
		WorkspaceID:    board.ID,
		SelectedNoteID: anchor.Note.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(relBefore.Notes) != 4 {
		t.Fatalf("related before trash = %+v, want 4 notes", relBefore.Notes)
	}

	// Trash the intermediary note.
	if err := st.TrashNote(ctx, intermediary.Note.ID); err != nil {
		t.Fatal(err)
	}

	// Outgoing references and search meta for the trashed note are cleared.
	var refCount int
	if err := st.db.ReadPool().QueryRowContext(ctx, `SELECT COUNT(*) FROM note_references WHERE source_note_id=?`, intermediary.Note.ID).Scan(&refCount); err != nil {
		t.Fatal(err)
	}
	if refCount != 0 {
		t.Fatalf("trashed note outgoing references = %d, want 0", refCount)
	}

	if hits, err := st.Search(ctx, "soliloquy"); err != nil || len(hits) != 0 {
		t.Fatalf("post-trash search = %+v, err=%v; want 0", hits, err)
	}
	var metaCount int
	if err := st.db.ReadPool().QueryRowContext(ctx, `SELECT COUNT(*) FROM canvas_note_search_meta WHERE note_id=?`, intermediary.Note.ID).Scan(&metaCount); err != nil {
		t.Fatal(err)
	}
	if metaCount != 0 {
		t.Fatalf("trashed note search meta rows = %d, want 0", metaCount)
	}

	// Neither outgoing-linked, incoming-linked, nor shared-tag peers leak through the trashed intermediary.
	relAfterTrash, err := st.ListNotes(ctx, domain.NoteListQuery{
		Scope:          "related",
		WorkspaceID:    board.ID,
		SelectedNoteID: anchor.Note.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(relAfterTrash.Notes) != 0 {
		t.Fatalf("related after trashing intermediary = %+v, want empty", relAfterTrash.Notes)
	}
	outInfoAfterTrash, err := st.GetNoteInfo(ctx, outNote.Note.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(outInfoAfterTrash.Backlinks) != 0 {
		t.Fatalf("outNote backlinks after trash = %+v, want empty", outInfoAfterTrash.Backlinks)
	}

	// RestoreTrashedNote cleanly rebuilds outgoing references, related connections, and search hits.
	if err := st.RestoreTrashedNote(ctx, intermediary.Note.ID); err != nil {
		t.Fatal(err)
	}
	outInfoRestored, err := st.GetNoteInfo(ctx, outNote.Note.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(outInfoRestored.Backlinks) != 1 || outInfoRestored.Backlinks[0].NoteID != intermediary.Note.ID {
		t.Fatalf("outNote backlinks after restore = %+v, want intermediary", outInfoRestored.Backlinks)
	}
	relAfterRestore, err := st.ListNotes(ctx, domain.NoteListQuery{
		Scope:          "related",
		WorkspaceID:    board.ID,
		SelectedNoteID: anchor.Note.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(relAfterRestore.Notes) != 4 {
		t.Fatalf("related after restore = %+v, want 4 notes", relAfterRestore.Notes)
	}
	if hits, err := st.Search(ctx, "soliloquy"); err != nil || len(hits) != 1 || hits[0].NoteID != intermediary.Note.ID {
		t.Fatalf("post-restore search = %+v, err=%v; want intermediary hit", hits, err)
	}
}

func TestCrossWhiteboardPasteCreatesDistinctNoteInstances(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "cross-wb-paste.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	wsA, err := st.CreateWorkspace(ctx, "Workspace A")
	if err != nil {
		t.Fatal(err)
	}
	wsB, err := st.CreateWorkspace(ctx, "Workspace B")
	if err != nil {
		t.Fatal(err)
	}

	sceneA := json.RawMessage(`{"elements":[{"id":"el-a","type":"rectangle","x":10,"y":20,"width":320,"height":180,"isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-shared","instanceId":"inst-shared","compact":false}}}],"appState":{},"files":{}}`)
	created, err := st.CreateNoteInstance(ctx, wsA.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "req-a",
		ClientNoteID:          "note-shared",
		ClientInstanceID:      "inst-shared",
		ElementID:             "el-a",
		ExpectedCanvasVersion: wsA.CanvasVersion,
		Document:              mdDoc("# Shared Card\n\nBody"),
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: sceneA},
		X:                     10, Y: 20, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Simulate pasting Workspace A's card into Workspace B retaining Workspace A's instanceId.
	sceneB := json.RawMessage(`{"elements":[{"id":"el-b","type":"rectangle","x":100,"y":120,"width":340,"height":200,"isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-shared","instanceId":"inst-shared","compact":false}}}],"appState":{},"files":{}}`)
	stateB1, err := st.UpdateCanvas(ctx, wsB.ID, domain.CanvasUpdate{
		Canvas:  domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: sceneB},
		Version: wsB.CanvasVersion,
	})
	if err != nil {
		t.Fatal(err)
	}

	info, err := st.GetNoteInfo(ctx, created.Note.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(info.Placements) != 2 {
		t.Fatalf("placements len = %d (%+v), want 2", len(info.Placements), info.Placements)
	}
	byWS := map[string]domain.NotePlacementInfo{}
	for _, p := range info.Placements {
		byWS[p.WorkspaceID] = p
	}
	pA, okA := byWS[wsA.ID]
	pB, okB := byWS[wsB.ID]
	if !okA || !okB {
		t.Fatalf("expected placements in both workspaces, got %+v", info.Placements)
	}
	if pA.InstanceID != "inst-shared" {
		t.Fatalf("Workspace A instanceId changed to %q, want inst-shared", pA.InstanceID)
	}
	if pB.InstanceID == "" || pB.InstanceID == pA.InstanceID || pB.ElementID != "el-b" {
		t.Fatalf("Workspace B placement = %+v, want distinct instanceId and elementId=el-b", pB)
	}

	// Subsequent save on Workspace B (still carrying copied instanceId in JSON) must keep the same row stable.
	sceneB2 := json.RawMessage(`{"elements":[{"id":"el-b","type":"rectangle","x":220,"y":240,"width":360,"height":210,"isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-shared","instanceId":"inst-shared","compact":true}}}],"appState":{},"files":{}}`)
	if _, err := st.UpdateCanvas(ctx, wsB.ID, domain.CanvasUpdate{
		Canvas:  domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: sceneB2},
		Version: stateB1.Version,
	}); err != nil {
		t.Fatal(err)
	}
	info2, err := st.GetNoteInfo(ctx, created.Note.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(info2.Placements) != 2 {
		t.Fatalf("placements after 2nd save = %+v, want 2", info2.Placements)
	}
	for _, p := range info2.Placements {
		if p.WorkspaceID == wsB.ID {
			if p.InstanceID != pB.InstanceID || !p.Compact {
				t.Fatalf("Workspace B placement churned or lost compact on 2nd save: got %+v, want instanceId=%q compact=true", p, pB.InstanceID)
			}
		}
	}
}

func TestMultiOccurrenceBlockReferencesPreservedInBacklinksAndOutgoing(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "multi-occ-refs.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	noteB, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: json.RawMessage(`{
			"type":"doc","version":2,"content":[
				{"type":"heading","attrs":{"level":1,"blockId":"b-h1"},"content":[{"type":"text","text":"Target Note B"}]},
				{"type":"paragraph","attrs":{"blockId":"b-p1"},"content":[{"type":"text","text":"First target block"}]},
				{"type":"paragraph","attrs":{"blockId":"b-p2"},"content":[{"type":"text","text":"Second target block"}]}
			]
		}`),
	})
	if err != nil {
		t.Fatal(err)
	}

	noteA, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: json.RawMessage(`{
			"type":"doc","version":2,"content":[
				{"type":"paragraph","attrs":{"blockId":"a-p1"},"content":[
					{"type":"text","text":"First ref: "},
					{"type":"noteReference","attrs":{"targetType":"block","targetId":"` + noteB.ID + `","targetBlockId":"b-p1","label":"First"}}
				]},
				{"type":"paragraph","attrs":{"blockId":"a-p2"},"content":[
					{"type":"text","text":"Second ref: "},
					{"type":"noteReference","attrs":{"targetType":"block","targetId":"` + noteB.ID + `","targetBlockId":"b-p2","label":"Second"}}
				]}
			]
		}`),
	})
	if err != nil {
		t.Fatal(err)
	}

	infoB, err := st.GetNoteInfo(ctx, noteB.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(infoB.Backlinks) != 2 {
		t.Fatalf("noteB backlinks = %+v, want 2", infoB.Backlinks)
	}
	if infoB.Backlinks[0].SourceBlockID != "a-p1" || infoB.Backlinks[0].TargetBlockID != "b-p1" ||
		infoB.Backlinks[1].SourceBlockID != "a-p2" || infoB.Backlinks[1].TargetBlockID != "b-p2" {
		t.Fatalf("unexpected noteB backlink coordinates: %+v", infoB.Backlinks)
	}

	infoA, err := st.GetNoteInfo(ctx, noteA.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(infoA.Outgoing) != 2 {
		t.Fatalf("noteA outgoing = %+v, want 2", infoA.Outgoing)
	}
	if infoA.Outgoing[0].SourceBlockID != "a-p1" || infoA.Outgoing[0].TargetBlockID != "b-p1" ||
		infoA.Outgoing[1].SourceBlockID != "a-p2" || infoA.Outgoing[1].TargetBlockID != "b-p2" {
		t.Fatalf("unexpected noteA outgoing coordinates: %+v", infoA.Outgoing)
	}
}

func TestDuplicateNoteAndBatchTrashNotes(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "dup-batch-trash.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	target, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Document: mdDoc("# Referenced Target"),
	})
	if err != nil {
		t.Fatal(err)
	}
	origDoc := json.RawMessage(`{
		"type":"doc","version":2,"content":[
			{"type":"heading","attrs":{"level":1,"blockId":"orig-h1"},"content":[{"type":"text","text":"Design Doc"}]},
			{"type":"paragraph","attrs":{"blockId":"orig-p1"},"content":[
				{"type":"noteReference","attrs":{"targetType":"note","targetId":"` + target.ID + `","label":"Target"}}
			]}
		]
	}`)
	orig, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindNote,
		Document: origDoc,
	})
	if err != nil {
		t.Fatal(err)
	}
	tag, err := st.CreateTag(ctx, "Architecture")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AssignNoteTag(ctx, orig.ID, tag.ID); err != nil {
		t.Fatal(err)
	}
	prop, err := st.CreateTagProperty(ctx, tag.ID, domain.CreateTagPropertyRequest{
		Name: "Priority",
		Kind: "number",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutCardPropertyValue(ctx, orig.ID, prop.ID, json.RawMessage(`9`)); err != nil {
		t.Fatal(err)
	}

	dup, err := st.DuplicateNote(ctx, orig.ID)
	if err != nil {
		t.Fatalf("DuplicateNote: %v", err)
	}
	if dup.ID == orig.ID || dup.Revision != 1 {
		t.Fatalf("dup = %+v, want fresh ID and rev 1", dup)
	}
	if domain.SummarizeDocument(dup.Document).Label != "Design Doc (Copy)" {
		t.Fatalf("dup label = %q, want Design Doc (Copy)", domain.SummarizeDocument(dup.Document).Label)
	}
	if strings.Contains(string(dup.Document), "orig-h1") || strings.Contains(string(dup.Document), "orig-p1") {
		t.Fatalf("dup retained original blockIds: %s", dup.Document)
	}

	dupInfo, err := st.GetNoteInfo(ctx, dup.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(dupInfo.Tags) != 1 || dupInfo.Tags[0].ID != tag.ID {
		t.Fatalf("dup tags = %+v, want Architecture", dupInfo.Tags)
	}
	if len(dupInfo.Outgoing) != 1 || dupInfo.Outgoing[0].NoteID != target.ID {
		t.Fatalf("dup outgoing = %+v, want target", dupInfo.Outgoing)
	}
	dupProps, err := st.GetNoteProperties(ctx, dup.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(dupProps.Values) != 1 || string(dupProps.Values[0].Value) != "9" {
		t.Fatalf("dup property values = %+v, want 9", dupProps.Values)
	}

	// Duplicate must be immediately searchable via FTS.
	hits, err := st.Search(ctx, "Copy")
	if err != nil {
		t.Fatal(err)
	}
	foundDup := false
	for _, h := range hits {
		if h.Type == "note" && h.NoteID == dup.ID {
			foundDup = true
			break
		}
	}
	if !foundDup {
		t.Fatalf("duplicated note not found in search: %+v", hits)
	}

	// Atomic BatchTrashNotes fails completely if one note ID does not exist.
	if err := st.BatchTrashNotes(ctx, []string{orig.ID, "missing-note-id"}); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("BatchTrashNotes with missing ID = %v, want ErrNoteNotFound", err)
	}
	if stillActive, err := st.GetNote(ctx, orig.ID); err != nil || stillActive.DeletedAt != "" {
		t.Fatalf("orig was mutated despite rollback: %+v, err=%v", stillActive, err)
	}

	// Valid BatchTrashNotes soft-deletes both orig and dup atomically.
	if err := st.BatchTrashNotes(ctx, []string{orig.ID, dup.ID}); err != nil {
		t.Fatalf("BatchTrashNotes: %v", err)
	}
	if _, err := st.DuplicateNote(ctx, orig.ID); !errors.Is(err, domain.ErrNoteNotFound) {
		t.Fatalf("DuplicateNote on trashed note = %v, want ErrNoteNotFound", err)
	}
}

func TestListNotesQueryUsesFTSForTagsTranscriptsAndPropertiesWithShortFallback(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "list-notes-fts.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	note, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Quantum Notes\n\nBody text"),
	})
	if err != nil {
		t.Fatal(err)
	}
	tag, err := st.CreateTag(ctx, "HypergraphTheory")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AssignNoteTag(ctx, note.ID, tag.ID); err != nil {
		t.Fatal(err)
	}
	prop, err := st.CreateTagProperty(ctx, tag.ID, domain.CreateTagPropertyRequest{
		Name: "Reviewer",
		Kind: "text",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutCardPropertyValue(ctx, note.ID, prop.ID, json.RawMessage(`"NoetherEmmy"`)); err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutNoteTranscript(ctx, note.ID, domain.NoteTranscript{
		Status:   domain.TranscriptStatusReady,
		Source:   domain.TranscriptSourceManual,
		Language: "en",
		Segments: []domain.TranscriptSegment{{StartSeconds: 0, EndSeconds: 5, Text: "Symplectic manifolds and gauge fields"}},
	}); err != nil {
		t.Fatal(err)
	}

	for _, q := range []string{"HypergraphTheory", "NoetherEmmy", "Symplectic", "Q"} {
		res, err := st.ListNotes(ctx, domain.NoteListQuery{Query: q})
		if err != nil {
			t.Fatalf("ListNotes(q=%q): %v", q, err)
		}
		if res.Total != 1 || res.Notes[0].ID != note.ID {
			t.Fatalf("ListNotes(q=%q) = %+v, want note %s", q, res, note.ID)
		}
	}
}
