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

// --- merged from assets_search_test.go ---

func TestWorkspaceAssetPersistsAcrossReopen(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "notespace.db")
	store, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	workspace, err := store.CreateWorkspace(ctx, "Asset durability")
	if err != nil {
		t.Fatal(err)
	}
	want := []byte("image-bytes")
	if _, err := store.PutAsset(ctx, domain.StoredAsset{ID: "image-1", WorkspaceID: workspace.ID, MimeType: "image/png", Data: want}); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	store, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	got, err := store.GetAsset(ctx, workspace.ID, "image-1")
	if err != nil {
		t.Fatal(err)
	}
	if string(got.Data) != string(want) || got.MimeType != "image/png" {
		t.Fatalf("asset mismatch: %#v", got)
	}
}

func TestIndexedSearchFindsWorkspaceTitle(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "search-input.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Raft consensus workspace")
	if err != nil {
		t.Fatal(err)
	}
	results, err := store.Search(ctx, "consensus")
	if err != nil {
		t.Fatal(err)
	}
	for _, result := range results {
		if result.Type == "workspace" && result.WorkspaceID == workspace.ID {
			return
		}
	}
	t.Fatalf("expected workspace search result, got %#v", results)
}

func TestWorkspaceExistsAndAssetPutAvoidHydratedReadback(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "asset-fast-path.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Asset fast path")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutAsset(ctx, domain.StoredAsset{
		ID: "image-missing", WorkspaceID: "missing", MimeType: "image/png", Data: []byte("payload"),
	}); !errors.Is(err, domain.ErrWorkspaceNotFound) {
		t.Fatalf("missing workspace put error = %v, want ErrWorkspaceNotFound", err)
	}

	stored, err := store.PutAsset(ctx, domain.StoredAsset{
		ID: "image-fast", WorkspaceID: workspace.ID, MimeType: "image/png", Data: []byte("payload"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if stored.ID != "image-fast" || stored.WorkspaceID != workspace.ID || stored.CreatedAt == "" || string(stored.Data) != "payload" {
		t.Fatalf("put result = %#v", stored)
	}
}

func TestIndexedSearchFindsCanvasNoteContent(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-note-search.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Canvas note search")
	if err != nil {
		t.Fatal(err)
	}
	canvasData := json.RawMessage(`{"elements":[{"id":"note-element","isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-indexed","instanceId":"instance-indexed"}}}],"appState":{},"files":{}}`)
	created, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "request-indexed",
		ClientNoteID:          "note-indexed",
		ClientInstanceID:      "instance-indexed",
		ElementID:             "note-element",
		ExpectedCanvasVersion: workspace.CanvasVersion,
		Document:              mdDoc("Indexed canvas note content"),
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: canvasData},
		X:                     0, Y: 0, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	results, err := store.Search(ctx, "indexed")
	if err != nil {
		t.Fatal(err)
	}
	for _, result := range results {
		if result.Type == "note" && result.NoteID == created.Note.ID {
			if result.WorkspaceID != workspace.ID || result.InstanceID != created.Instance.ID || !strings.Contains(strings.ToLower(result.Excerpt), "indexed canvas note content") {
				t.Fatalf("note search result = %#v", result)
			}
			return
		}
	}
	t.Fatalf("expected indexed canvas note result, got %#v", results)
}
func TestIndexedSearchReindexesUpdatedNoteContent(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-note-update-search.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Canvas note reindex")
	if err != nil {
		t.Fatal(err)
	}
	canvasData := json.RawMessage(`{"elements":[{"id":"note-element","isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-reindex","instanceId":"instance-reindex"}}}],"appState":{},"files":{}}`)
	created, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "request-reindex",
		ClientNoteID:          "note-reindex",
		ClientInstanceID:      "instance-reindex",
		ElementID:             "note-element",
		ExpectedCanvasVersion: workspace.CanvasVersion,
		Document:              mdDoc("Initial body"),
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: canvasData},
		X:                     0, Y: 0, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	// First search builds the projection for the new Note.
	if _, err := store.Search(ctx, "Initial"); err != nil {
		t.Fatal(err)
	}
	// Content update bumps revision; the next search must reindex and find it.
	updated, err := store.UpdateNote(ctx, created.Note.ID, domain.UpdateNoteRequest{
		ExpectedRevision: created.Note.Revision,
		Document:         mdDoc("Freshly updated body"),
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = updated
	results, err := store.Search(ctx, "Freshly")
	if err != nil {
		t.Fatal(err)
	}
	noteHits := 0
	for _, result := range results {
		if result.Type == "note" && result.NoteID == created.Note.ID {
			noteHits++
			if !strings.Contains(strings.ToLower(result.Excerpt), "freshly updated body") {
				t.Fatalf("stale note search excerpt = %#v", result)
			}
		}
	}
	if noteHits != 1 {
		t.Fatalf("updated note search hits = %d, want 1 (%#v)", noteHits, results)
	}
	staleResults, err := store.Search(ctx, "Initial")
	if err != nil {
		t.Fatal(err)
	}
	for _, result := range staleResults {
		if result.Type == "note" && result.NoteID == created.Note.ID {
			t.Fatalf("stale content still indexed after update: %#v", result)
		}
	}
}

func TestIndexedSearchHandlesWorkspaceRenameMoveAndInstanceDelete(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-note-move-delete-search.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	initialParent, err := store.CreateWorkspace(ctx, "Systems")
	if err != nil {
		t.Fatal(err)
	}
	movedParent, err := store.CreateWorkspace(ctx, "Storage")
	if err != nil {
		t.Fatal(err)
	}
	workspace, err := store.CreateWorkspace(ctx, "Original title", &initialParent.ID)
	if err != nil {
		t.Fatal(err)
	}
	canvasData := json.RawMessage(`{"elements":[{"id":"note-element","isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-move","instanceId":"instance-move"}}}],"appState":{},"files":{}}`)
	created, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "request-move",
		ClientNoteID:          "note-move",
		ClientInstanceID:      "instance-move",
		ElementID:             "note-element",
		ExpectedCanvasVersion: workspace.CanvasVersion,
		Document:              mdDoc("Distributed consensus invariant"),
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: canvasData},
		X:                     0, Y: 0, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Search(ctx, "consensus"); err != nil {
		t.Fatal(err)
	}

	renamed, err := store.RenameWorkspace(ctx, workspace.ID, "Renamed workspace", &workspace.Title)
	if err != nil {
		t.Fatal(err)
	}
	afterRename, err := store.Search(ctx, "consensus")
	if err != nil {
		t.Fatal(err)
	}
	foundRenamed := false
	for _, result := range afterRename {
		if result.Type == "note" && result.NoteID == created.Note.ID {
			foundRenamed = true
			if result.WorkspaceTitle != renamed.Title {
				t.Fatalf("note workspace title after rename = %q, want %q", result.WorkspaceTitle, renamed.Title)
			}
		}
	}
	if !foundRenamed {
		t.Fatalf("note vanished from search after workspace rename: %#v", afterRename)
	}

	moved, err := store.MoveWorkspaceParent(ctx, workspace.ID, &movedParent.ID, domain.OptionalString{Set: true, Value: &initialParent.ID})
	if err != nil {
		t.Fatal(err)
	}
	afterMove, err := store.Search(ctx, "consensus")
	if err != nil {
		t.Fatal(err)
	}
	foundMoved := false
	for _, result := range afterMove {
		if result.Type == "note" && result.NoteID == created.Note.ID {
			foundMoved = true
			if result.ParentID == nil || *result.ParentID != movedParent.ID || result.ParentTitle != movedParent.Title {
				t.Fatalf("note parent after move = (%v, %q), want (%q, %q)", result.ParentID, result.ParentTitle, movedParent.ID, movedParent.Title)
			}
		}
	}
	if !foundMoved {
		t.Fatalf("note vanished from search after workspace move: %#v", afterMove)
	}

	emptyCanvas := domain.CanvasSnapshot{
		Format:  "excalidraw",
		Version: 1,
		Data:    json.RawMessage(`{"elements":[{"id":"note-element","isDeleted":true,"customData":{"notespaceNote":{"noteId":"note-move","instanceId":"instance-move"}}}],"appState":{},"files":{}}`),
	}
	if _, err := store.DeleteNoteInstance(ctx, workspace.ID, created.Instance.ID, domain.DeleteNoteInstanceRequest{
		ExpectedCanvasVersion: moved.CanvasVersion,
		Canvas:                emptyCanvas,
	}); err != nil {
		t.Fatal(err)
	}
	for _, attempt := range []string{"first", "second"} {
		afterDelete, err := store.Search(ctx, "consensus")
		if err != nil {
			t.Fatal(err)
		}
		deleteHits := 0
		for _, result := range afterDelete {
			if result.Type == "note" && result.NoteID == created.Note.ID {
				deleteHits++
				if result.InstanceID != "" || result.WorkspaceID != "" {
					t.Fatalf("deleted note instance still returned by %s search: %#v", attempt, result)
				}
			}
		}
		if deleteHits != 1 {
			t.Fatalf("unplaced note hits on %s search after deleting last instance = %d, want 1 (%#v)", attempt, deleteHits, afterDelete)
		}
	}
}

func TestIndexedSearchExcludesMarkdownSyntaxAndReferenceIDs(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-note-clean-search.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	workspace, err := store.CreateWorkspace(ctx, "Clean Index Workspace")
	if err != nil {
		t.Fatal(err)
	}
	canvasData := json.RawMessage(`{"elements":[{"id":"el-clean","isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-clean","instanceId":"inst-clean"}}}],"appState":{},"files":{}}`)
	doc := mdDoc("# Quarterly Architecture Review ^550e8400-e29b-41d4-a716-446655440000\n\n" +
		"Ship [vector search](https://internal.example/hiddenpath) ^660e8400-e29b-41d4-a716-446655440001\n\n" +
		"> [!warning]\n> Keep latency predictable\n\n" +
		"![Topology diagram](/api/workspaces/w1/assets/asset-secret)")
	if _, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "req-clean",
		ClientNoteID:          "note-clean",
		ClientInstanceID:      "inst-clean",
		ElementID:             "el-clean",
		ExpectedCanvasVersion: workspace.CanvasVersion,
		Document:              doc,
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: canvasData},
		X:                     0, Y: 0, Width: 320, Height: 180,
	}); err != nil {
		t.Fatal(err)
	}
	for _, noise := range []string{"warning", "https", "550e8400", "660e8400", "hiddenpath", "asset", "Canvas"} {
		results, err := store.Search(ctx, noise)
		if err != nil {
			t.Fatalf("search(%q) error: %v", noise, err)
		}
		for _, r := range results {
			if r.Type == "note" && r.NoteID == "note-clean" {
				t.Fatalf("noise query %q falsely matched note: %#v", noise, r)
			}
		}
	}

	results, err := store.Search(ctx, "vector")
	if err != nil {
		t.Fatal(err)
	}
	var hit *domain.SearchResult
	for i := range results {
		if results[i].Type == "note" && results[i].NoteID == "note-clean" {
			hit = &results[i]
			break
		}
	}
	if hit == nil {
		t.Fatalf("expected note match for 'vector', got %#v", results)
	}
	wantExcerpt := "Quarterly Architecture Review\nShip vector search\nKeep latency predictable\nTopology diagram"
	if hit.Excerpt != wantExcerpt {
		t.Fatalf("Excerpt = %q, want %q", hit.Excerpt, wantExcerpt)
	}

	var storedNoteTitle string
	if err := store.db.Writer().QueryRowContext(ctx, `SELECT note_title FROM workspace_search WHERE type='note' AND note_id='note-clean'`).Scan(&storedNoteTitle); err != nil {
		t.Fatal(err)
	}
	if storedNoteTitle != "Quarterly Architecture Review" {
		t.Fatalf("workspace_search.note_title = %q, want %q", storedNoteTitle, "Quarterly Architecture Review")
	}
}

func assertSearchHasNote(t *testing.T, results []domain.SearchResult, noteID string, want bool) {
	t.Helper()
	found := false
	for _, r := range results {
		if r.Type == "note" && r.NoteID == noteID {
			found = true
			break
		}
	}
	if found != want {
		t.Fatalf("search noteID=%q found=%v, want %v (%#v)", noteID, found, want, results)
	}
}

func assertSearchHasWorkspace(t *testing.T, results []domain.SearchResult, workspaceID string, want bool) {
	t.Helper()
	found := false
	for _, r := range results {
		if r.Type == "workspace" && r.WorkspaceID == workspaceID {
			found = true
			break
		}
	}
	if found != want {
		t.Fatalf("search workspaceID=%q found=%v, want %v (%#v)", workspaceID, found, want, results)
	}
}

func TestIndexedSearchFindsNoteTranscriptAndReindexesEdits(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "transcript-search.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	note, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Lecture Recording\n\nMedia source overview"),
	})
	if err != nil {
		t.Fatal(err)
	}
	// Warm the index before adding transcript segments.
	warm, err := st.Search(ctx, "Lecture")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, warm, note.ID, true)

	if _, err := st.PutNoteTranscript(ctx, note.ID, domain.NoteTranscript{
		Status:   domain.TranscriptStatusReady,
		Source:   domain.TranscriptSourceManual,
		Language: "en",
		Segments: []domain.TranscriptSegment{
			{StartSeconds: 0, EndSeconds: 5, Text: "Discussion of Bayesian epistemology in distributed protocols"},
		},
	}); err != nil {
		t.Fatal(err)
	}

	hits, err := st.Search(ctx, "epistemology")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, hits, note.ID, true)

	// Updating transcript segments must invalidate staleness and drop old terms.
	if _, err := st.PutNoteTranscript(ctx, note.ID, domain.NoteTranscript{
		Status:   domain.TranscriptStatusReady,
		Source:   domain.TranscriptSourceManual,
		Language: "en",
		Segments: []domain.TranscriptSegment{
			{StartSeconds: 0, EndSeconds: 6, Text: "Discussion of computational phenomenology instead"},
		},
	}); err != nil {
		t.Fatal(err)
	}

	newHits, err := st.Search(ctx, "phenomenology")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, newHits, note.ID, true)

	oldHits, err := st.Search(ctx, "epistemology")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, oldHits, note.ID, false)
}

func TestIndexedSearchFindsTagNamesAndCardPropertyValues(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "tag-prop-search.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	note, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindNote,
		Document: mdDoc("# Storage Engine Design\n\nNotes on B-tree latching"),
	})
	if err != nil {
		t.Fatal(err)
	}
	// Warm the search projection prior to tag & property mutations.
	if _, err := st.Search(ctx, "latching"); err != nil {
		t.Fatal(err)
	}

	tag, err := st.CreateTag(ctx, "DatabaseKernel")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AssignNoteTag(ctx, note.ID, tag.ID); err != nil {
		t.Fatal(err)
	}

	tagHits, err := st.Search(ctx, "DatabaseKernel")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, tagHits, note.ID, true)

	statusProp, err := st.CreateTagProperty(ctx, tag.ID, domain.CreateTagPropertyRequest{
		Name: "Status",
		Kind: "select",
		Options: []domain.TagPropertyOption{
			{ID: "opt-blocked", Label: "BlockedQuorum", Color: "red"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	ownerProp, err := st.CreateTagProperty(ctx, tag.ID, domain.CreateTagPropertyRequest{
		Name: "Maintainer",
		Kind: "text",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutCardPropertyValue(ctx, note.ID, statusProp.ID, json.RawMessage(`"opt-blocked"`)); err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutCardPropertyValue(ctx, note.ID, ownerProp.ID, json.RawMessage(`"KeplerVance"`)); err != nil {
		t.Fatal(err)
	}

	for _, term := range []string{"BlockedQuorum", "KeplerVance"} {
		hits, err := st.Search(ctx, term)
		if err != nil {
			t.Fatal(err)
		}
		assertSearchHasNote(t, hits, note.ID, true)
	}

	// Rename tag & update property text to verify staleness detection refreshes FTS.
	if _, err := st.RenameTag(ctx, tag.ID, "StorageSubsystem"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutCardPropertyValue(ctx, note.ID, ownerProp.ID, json.RawMessage(`"LovelaceAda"`)); err != nil {
		t.Fatal(err)
	}
	renamedHits, err := st.Search(ctx, "StorageSubsystem")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, renamedHits, note.ID, true)

	updatedPropHits, err := st.Search(ctx, "LovelaceAda")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, updatedPropHits, note.ID, true)

	staleOwnerHits, err := st.Search(ctx, "KeplerVance")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, staleOwnerHits, note.ID, false)

	if err := st.RemoveNoteTag(ctx, note.ID, tag.ID); err != nil {
		t.Fatal(err)
	}
	removedHits, err := st.Search(ctx, "StorageSubsystem")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, removedHits, note.ID, false)
}

func TestIndexedSearchFindsCanvasElementsMindmapFramesConnectionsAndCodeBlocks(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "canvas-elements-search.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ws, err := st.CreateWorkspace(ctx, "Systems Architecture Board")
	if err != nil {
		t.Fatal(err)
	}
	// Warm the search projection before editing the canvas.
	warm, err := st.Search(ctx, "Architecture")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasWorkspace(t, warm, ws.ID, true)

	updatedCanvas := domain.CanvasSnapshot{
		Format:  "excalidraw",
		Version: 1,
		Data: json.RawMessage(`{
			"elements": [
				{
					"id": "el-text",
					"type": "text",
					"isDeleted": false,
					"text": "CanvasTextCallout"
				},
				{
					"id": "el-deleted-text",
					"type": "text",
					"isDeleted": true,
					"text": "DeletedGhostToken"
				},
				{
					"id": "el-frame",
					"type": "frame",
					"isDeleted": false,
					"name": "ReplicationFrameZone"
				},
				{
					"id": "el-mindmap",
					"type": "rectangle",
					"isDeleted": false,
					"customData": {
						"notespaceMindmap": {
							"version": 1,
							"mindmapId": "mm-1",
							"parentId": null,
							"label": "MindmapRootQuasar",
							"order": 0
						}
					}
				},
				{
					"id": "el-conn-nested",
					"type": "arrow",
					"isDeleted": false,
					"customData": {
						"notespaceConnection": {
							"label": "AsyncReplicationEdge"
						}
					}
				},
				{
					"id": "el-conn-flat",
					"type": "arrow",
					"isDeleted": false,
					"customData": {
						"notespaceConnectionLabel": "SyncCheckpointEdge"
					}
				},
				{
					"id": "el-code",
					"type": "rectangle",
					"isDeleted": false,
					"customData": {
						"notespaceCodeBlock": {
							"version": 1,
							"code": "func computeEigenQuorum() int { return 7 }",
							"language": "go",
							"languageLocked": true,
							"theme": "auto",
							"lineNumbers": true,
							"heightMode": "auto"
						}
					}
				}
			],
			"appState": {},
			"files": {}
		}`),
	}

	state, err := st.UpdateCanvas(ctx, ws.ID, domain.CanvasUpdate{
		Canvas:  updatedCanvas,
		Version: ws.CanvasVersion,
	})
	if err != nil {
		t.Fatal(err)
	}

	for _, term := range []string{
		"CanvasTextCallout",
		"ReplicationFrameZone",
		"MindmapRootQuasar",
		"AsyncReplicationEdge",
		"SyncCheckpointEdge",
		"computeEigenQuorum",
	} {
		hits, err := st.Search(ctx, term)
		if err != nil {
			t.Fatalf("Search(%q): %v", term, err)
		}
		assertSearchHasWorkspace(t, hits, ws.ID, true)
	}

	deletedHits, err := st.Search(ctx, "DeletedGhostToken")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasWorkspace(t, deletedHits, ws.ID, false)

	// Subsequent canvas edit drops old canvas tokens cleanly.
	if _, err := st.UpdateCanvas(ctx, ws.ID, domain.CanvasUpdate{
		Canvas: domain.CanvasSnapshot{
			Format:  "excalidraw",
			Version: 1,
			Data:    json.RawMessage(`{"elements":[{"id":"el-text-2","type":"text","isDeleted":false,"text":"ReplacedCanvasNote"}],"appState":{},"files":{}}`),
		},
		Version: state.Version,
	}); err != nil {
		t.Fatal(err)
	}

	afterHits, err := st.Search(ctx, "ReplacedCanvasNote")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasWorkspace(t, afterHits, ws.ID, true)

	staleHits, err := st.Search(ctx, "MindmapRootQuasar")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasWorkspace(t, staleHits, ws.ID, false)
}

func TestExtractCanvasSearchContentHandlesNativeMindmapEnvelopes(t *testing.T) {
	wrapped := `{
		"format": "excalidraw",
		"version": 1,
		"data": {
			"elements": [],
			"appState": {},
			"files": {},
			"notespaceMindmaps": [
				{
					"id": "mm-wrapped",
					"version": 1,
					"rootId": "n-1",
					"x": 0,
					"y": 0,
					"layout": "right",
					"edgeStyle": "bezier",
					"nodes": [
						{"id": "n-1", "parentId": null, "text": "  WrappedRootTopic  ", "order": 0},
						{"id": "n-2", "parentId": "n-1", "text": "   ", "order": 1},
						{"id": "n-3", "parentId": "n-1", "text": "WrappedLeafIdea", "note": "HiddenNodeDetail", "order": 2}
					]
				}
			]
		}
	}`
	if got, want := extractCanvasSearchContent(wrapped), "WrappedRootTopic\nWrappedLeafIdea\nHiddenNodeDetail"; got != want {
		t.Fatalf("wrapped extractCanvasSearchContent() = %q, want %q", got, want)
	}

	unwrapped := `{
		"elements": [
			{
				"id": "el-legacy-mm",
				"type": "rectangle",
				"isDeleted": false,
				"customData": {
					"notespaceMindmap": {"label": "LegacyNodeLabel"}
				}
			}
		],
		"appState": {},
		"files": {},
		"notespaceMindmaps": [
			{
				"id": "mm-flat",
				"version": 1,
				"rootId": "n-10",
				"nodes": [
					{"id": "n-10", "parentId": null, "text": "FlatNativeRoot", "order": 0},
					{"id": "n-11", "parentId": "n-10", "text": "", "order": 1},
					{"id": "n-12", "parentId": "n-10", "text": "\tFlatNativeChild\n", "order": 2}
				]
			}
		]
	}`
	if got, want := extractCanvasSearchContent(unwrapped), "LegacyNodeLabel\nFlatNativeRoot\nFlatNativeChild"; got != want {
		t.Fatalf("unwrapped extractCanvasSearchContent() = %q, want %q", got, want)
	}
}

func TestIndexedSearchAndElementCountSupportNativeMindmaps(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "native-mindmap-search.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ws, err := st.CreateWorkspace(ctx, "Research Canvas")
	if err != nil {
		t.Fatal(err)
	}
	// Warm the search projection prior to canvas update.
	if _, err := st.Search(ctx, "Research"); err != nil {
		t.Fatal(err)
	}

	nativeOnlyCanvas := domain.CanvasSnapshot{
		Format:  "excalidraw",
		Version: 1,
		Data: json.RawMessage(`{
			"elements": [],
			"appState": {},
			"files": {},
			"notespaceMindmaps": [
				{
					"id": "mm-native-1",
					"version": 1,
					"rootId": "node-1",
					"x": 40,
					"y": 60,
					"layout": "balanced",
					"edgeStyle": "bezier",
					"nodes": [
						{"id": "node-1", "parentId": null, "text": "  DistributedConsensusMap  ", "order": 0},
						{"id": "node-2", "parentId": "node-1", "text": "   ", "order": 1},
						{"id": "node-3", "parentId": "node-1", "text": "PaxosQuorumBranch", "order": 2, "noteId": "note-42"}
					]
				}
			]
		}`),
	}
	state, err := st.UpdateCanvas(ctx, ws.ID, domain.CanvasUpdate{
		Canvas:  nativeOnlyCanvas,
		Version: ws.CanvasVersion,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Verify element_count >= 1 and workspace reports HasCanvas == true even with 0 Excalidraw elements.
	var elementCount int
	if err := st.db.Writer().QueryRowContext(ctx, `SELECT element_count FROM workspace_canvas WHERE workspace_id=?`, ws.ID).Scan(&elementCount); err != nil {
		t.Fatal(err)
	}
	if elementCount != 1 {
		t.Fatalf("workspace_canvas.element_count = %d, want 1", elementCount)
	}
	page, err := st.ListWorkspaces(ctx, domain.WorkspaceQuery{})
	if err != nil {
		t.Fatal(err)
	}
	foundCanvasFlag := false
	for _, item := range page.Items {
		if item.ID == ws.ID {
			foundCanvasFlag = true
			if !item.HasCanvas {
				t.Fatalf("workspace with only a native mindmap reported HasCanvas=false: %#v", item)
			}
		}
	}
	if !foundCanvasFlag {
		t.Fatalf("workspace %q missing from ListWorkspaces", ws.ID)
	}

	// Verify top-level notespaceMindmaps survived persistence intact.
	reloaded, err := st.GetWorkspace(ctx, ws.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(reloaded.Canvas.Data), `"notespaceMindmaps"`) || !strings.Contains(string(reloaded.Canvas.Data), `"PaxosQuorumBranch"`) {
		t.Fatalf("reloaded canvas lost notespaceMindmaps: %s", reloaded.Canvas.Data)
	}

	// Verify FTS finds native mindmap node text.
	for _, term := range []string{"DistributedConsensusMap", "PaxosQuorumBranch"} {
		hits, err := st.Search(ctx, term)
		if err != nil {
			t.Fatalf("Search(%q): %v", term, err)
		}
		assertSearchHasWorkspace(t, hits, ws.ID, true)
	}

	// Update native mindmap text alongside a legacy Excalidraw mindmap node and verify both index while old terms drop.
	bothCanvas := domain.CanvasSnapshot{
		Format:  "excalidraw",
		Version: 1,
		Data: json.RawMessage(`{
			"elements": [
				{
					"id": "el-legacy",
					"type": "rectangle",
					"isDeleted": false,
					"customData": {
						"notespaceMindmap": {
							"version": 1,
							"mindmapId": "mm-legacy",
							"parentId": null,
							"label": "LegacyMindmapFallback",
							"order": 0
						}
					}
				}
			],
			"appState": {},
			"files": {},
			"notespaceMindmaps": [
				{
					"id": "mm-native-1",
					"version": 1,
					"rootId": "node-1",
					"x": 40,
					"y": 60,
					"layout": "right",
					"edgeStyle": "elbow",
					"nodes": [
						{"id": "node-1", "parentId": null, "text": "RaftLogCompaction", "order": 0}
					]
				}
			]
		}`),
	}
	if _, err := st.UpdateCanvas(ctx, ws.ID, domain.CanvasUpdate{
		Canvas:  bothCanvas,
		Version: state.Version,
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.db.Writer().QueryRowContext(ctx, `SELECT element_count FROM workspace_canvas WHERE workspace_id=?`, ws.ID).Scan(&elementCount); err != nil {
		t.Fatal(err)
	}
	if elementCount != 2 {
		t.Fatalf("workspace_canvas.element_count (1 element + 1 native mindmap) = %d, want 2", elementCount)
	}

	for _, term := range []string{"LegacyMindmapFallback", "RaftLogCompaction"} {
		hits, err := st.Search(ctx, term)
		if err != nil {
			t.Fatalf("Search(%q): %v", term, err)
		}
		assertSearchHasWorkspace(t, hits, ws.ID, true)
	}
	staleHits, err := st.Search(ctx, "PaxosQuorumBranch")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasWorkspace(t, staleHits, ws.ID, false)
}

func TestIndexedSearchDeduplicatesMultiWhiteboardNoteWithPlacementCount(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "search-dedupe.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ws1, err := st.CreateWorkspace(ctx, "Board Alpha")
	if err != nil {
		t.Fatal(err)
	}
	ws2, err := st.CreateWorkspace(ctx, "Board Beta")
	if err != nil {
		t.Fatal(err)
	}
	ws3, err := st.CreateWorkspace(ctx, "Board Gamma")
	if err != nil {
		t.Fatal(err)
	}

	scene1 := json.RawMessage(`{"elements":[{"id":"el-1","isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-multi","instanceId":"inst-1"}}}],"appState":{},"files":{}}`)
	created, err := st.CreateNoteInstance(ctx, ws1.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "req-m1",
		ClientNoteID:          "note-multi",
		ClientInstanceID:      "inst-1",
		ElementID:             "el-1",
		ExpectedCanvasVersion: ws1.CanvasVersion,
		Document:              mdDoc("# Deduplicated Quorum Card\n\nShared across three boards"),
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: scene1},
		X:                     0, Y: 0, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	scene2 := json.RawMessage(`{"elements":[{"id":"el-2","isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-multi","instanceId":"inst-2"}}}],"appState":{},"files":{}}`)
	if _, err := st.CreateNoteInstance(ctx, ws2.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "req-m2",
		ExistingNoteID:        created.Note.ID,
		ClientInstanceID:      "inst-2",
		ElementID:             "el-2",
		ExpectedCanvasVersion: ws2.CanvasVersion,
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: scene2},
		X:                     0, Y: 0, Width: 320, Height: 180,
	}); err != nil {
		t.Fatal(err)
	}
	scene3 := json.RawMessage(`{"elements":[{"id":"el-3","isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-multi","instanceId":"inst-3"}}}],"appState":{},"files":{}}`)
	if _, err := st.CreateNoteInstance(ctx, ws3.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "req-m3",
		ExistingNoteID:        created.Note.ID,
		ClientInstanceID:      "inst-3",
		ElementID:             "el-3",
		ExpectedCanvasVersion: ws3.CanvasVersion,
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: scene3},
		X:                     0, Y: 0, Width: 320, Height: 180,
	}); err != nil {
		t.Fatal(err)
	}

	hits, err := st.Search(ctx, "Deduplicated")
	if err != nil {
		t.Fatal(err)
	}
	var noteHits []domain.SearchResult
	for _, h := range hits {
		if h.Type == "note" && h.NoteID == created.Note.ID {
			noteHits = append(noteHits, h)
		}
	}
	if len(noteHits) != 1 {
		t.Fatalf("noteHits len = %d (%+v), want 1 deduplicated hit", len(noteHits), noteHits)
	}
	if noteHits[0].PlacementCount != 3 || noteHits[0].WorkspaceID == "" || noteHits[0].WorkspaceTitle == "" {
		t.Fatalf("deduplicated hit = %+v, want placementCount=3 and primary workspace info", noteHits[0])
	}

	// Workspace search hits remain intact.
	wsHits, err := st.Search(ctx, "Board")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasWorkspace(t, wsHits, ws1.ID, true)
	assertSearchHasWorkspace(t, wsHits, ws2.ID, true)
	assertSearchHasWorkspace(t, wsHits, ws3.ID, true)
}

func TestSearchResultCarriesTitleAndBoundedSnippetAroundTheMatch(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "search-snippet.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	workspace, err := store.CreateWorkspace(ctx, "Snippet board")
	if err != nil {
		t.Fatal(err)
	}
	body := "# Opening heading\n\n" + strings.Repeat("filler sentence that says nothing useful. ", 80) + "The zeppelin appears only here. " + strings.Repeat("closing filler words go on. ", 80)
	canvasData := json.RawMessage(`{"elements":[{"id":"note-element","isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-long","instanceId":"instance-long"}}}],"appState":{},"files":{}}`)
	created, err := store.CreateNoteInstance(ctx, workspace.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "request-long", ClientNoteID: "note-long", ClientInstanceID: "instance-long", ElementID: "note-element",
		ExpectedCanvasVersion: workspace.CanvasVersion, Document: mdDoc(body),
		Canvas: domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: canvasData},
		X:      0, Y: 0, Width: 320, Height: 180,
	})
	if err != nil {
		t.Fatal(err)
	}
	results, err := store.Search(ctx, "zeppelin")
	if err != nil {
		t.Fatal(err)
	}
	for _, result := range results {
		if result.Type != "note" || result.NoteID != created.Note.ID {
			continue
		}
		if result.Title != "Opening heading" {
			t.Fatalf("Title = %q, want the Card title", result.Title)
		}
		if n := utf8.RuneCountInString(result.Excerpt); n > domain.MaxExcerptRunes+2 {
			t.Fatalf("Excerpt is %d runes: a result must carry a bounded snippet, not the whole Card", n)
		}
		if !strings.Contains(result.Excerpt, "zeppelin") {
			t.Fatalf("Excerpt = %q, want the window around the match", result.Excerpt)
		}
		return
	}
	t.Fatalf("expected the long Card among %#v", results)
}
