package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/store"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

// --- merged from note_http_test.go ---

func TestCanvasNoteCreateUpdateConflictRetryAndRemove(t *testing.T) {
	ctx := context.Background()
	store, err := store.Open(ctx, filepath.Join(t.TempDir(), "canvas-note.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	api := newAPI(store)

	workspace := decodeWorkspace(t, call(t, api, http.MethodPost, "/api/workspaces", map[string]string{"title": "Canvas notes"}))
	canvas := testNoteCanvas("element-1", "note-1", "instance-1", false)
	request := domain.CreateNoteInstanceRequest{
		ClientRequestID:       "request-1",
		ClientNoteID:          "note-1",
		ClientInstanceID:      "instance-1",
		ElementID:             "element-1",
		ExpectedCanvasVersion: workspace.CanvasVersion,
		Document:              domain.EmptyDocV2(),
		Canvas:                canvas,
		X:                     40,
		Y:                     64,
		Width:                 320,
		Height:                180,
	}

	createdResponse := call(t, api, http.MethodPost, "/api/workspaces/"+workspace.ID+"/note-instances", request)
	expect(t, createdResponse, http.StatusOK)
	var created domain.CreateNoteInstanceResult
	if err := json.Unmarshal(createdResponse.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Note.ID != request.ClientNoteID || created.Instance.ID != request.ClientInstanceID || created.Canvas.Version <= workspace.CanvasVersion {
		t.Fatalf("create result = %+v", created)
	}

	retry := call(t, api, http.MethodPost, "/api/workspaces/"+workspace.ID+"/note-instances", request)
	expect(t, retry, http.StatusOK)
	var retried domain.CreateNoteInstanceResult
	if err := json.Unmarshal(retry.Body.Bytes(), &retried); err != nil {
		t.Fatal(err)
	}
	if retried.Note.ID != created.Note.ID || retried.Instance.ID != created.Instance.ID {
		t.Fatalf("idempotent retry changed identity: first=%+v retry=%+v", created, retried)
	}

	updatedDocument := mdDoc("edited")
	updated := call(t, api, http.MethodPut, "/api/notes/"+created.Note.ID, domain.UpdateNoteRequest{Document: updatedDocument, ExpectedRevision: created.Note.Revision})
	expect(t, updated, http.StatusOK)
	var updatedNote domain.Note
	if err := json.Unmarshal(updated.Body.Bytes(), &updatedNote); err != nil {
		t.Fatal(err)
	}
	if updatedNote.Revision != created.Note.Revision+1 || string(updatedNote.Document) != string(updatedDocument) {
		t.Fatalf("updated note = %+v", updatedNote)
	}
	var searchResults []struct {
		Type       string `json:"type"`
		NoteID     string `json:"noteId"`
		InstanceID string `json:"instanceId"`
	}
	searchResponse := call(t, api, http.MethodGet, "/api/search?q=edited", nil)
	expect(t, searchResponse, http.StatusOK)
	if err := json.Unmarshal(searchResponse.Body.Bytes(), &searchResults); err != nil {
		t.Fatal(err)
	}
	if len(searchResults) == 0 || searchResults[0].Type != "note" || searchResults[0].NoteID != created.Note.ID || searchResults[0].InstanceID != created.Instance.ID {
		t.Fatalf("note search results = %+v", searchResults)
	}

	secondWorkspace := decodeWorkspace(t, call(t, api, http.MethodPost, "/api/workspaces", map[string]string{"title": "Shared note target"}))
	sharedInstance := domain.CreateNoteInstanceRequest{
		ClientRequestID:       "request-2",
		ClientNoteID:          created.Note.ID,
		ClientInstanceID:      "instance-2",
		ExistingNoteID:        created.Note.ID,
		ElementID:             "element-2",
		ExpectedCanvasVersion: secondWorkspace.CanvasVersion,
		Canvas:                testNoteCanvas("element-2", created.Note.ID, "instance-2", false),
		X:                     420,
		Y:                     64,
		Width:                 320,
		Height:                180,
	}
	sharedResponse := call(t, api, http.MethodPost, "/api/workspaces/"+secondWorkspace.ID+"/note-instances", sharedInstance)
	expect(t, sharedResponse, http.StatusOK)
	var shared domain.CreateNoteInstanceResult
	if err := json.Unmarshal(sharedResponse.Body.Bytes(), &shared); err != nil {
		t.Fatal(err)
	}
	if shared.Note.ID != created.Note.ID || shared.Instance.ID != sharedInstance.ClientInstanceID {
		t.Fatalf("linked instance changed canonical identity: %+v", shared)
	}
	expect(t, call(t, api, http.MethodPut, "/api/notes/"+created.Note.ID, domain.UpdateNoteRequest{Document: updatedDocument, ExpectedRevision: created.Note.Revision}), http.StatusConflict)

	removedCanvas := testNoteCanvas("element-1", created.Note.ID, created.Instance.ID, true)
	removed := call(t, api, http.MethodDelete, "/api/workspaces/"+workspace.ID+"/note-instances/"+created.Instance.ID, domain.DeleteNoteInstanceRequest{
		ExpectedCanvasVersion: created.Canvas.Version,
		Canvas:                removedCanvas,
	})
	expect(t, removed, http.StatusOK)
	var removedState domain.CanvasState
	if err := json.Unmarshal(removed.Body.Bytes(), &removedState); err != nil {
		t.Fatal(err)
	}
	if removedState.Version <= created.Canvas.Version {
		t.Fatalf("remove did not advance Canvas version: %+v", removedState)
	}
	expect(t, call(t, api, http.MethodGet, "/api/notes/"+created.Note.ID, nil), http.StatusOK)
	searchAfterRemove := call(t, api, http.MethodGet, "/api/search?q=edited", nil)
	expect(t, searchAfterRemove, http.StatusOK)
	if !strings.Contains(searchAfterRemove.Body.String(), `"noteId":"`+created.Note.ID+`"`) {
		t.Fatalf("unplaced note disappeared from search: %s", searchAfterRemove.Body.String())
	}
	if !strings.Contains(searchAfterRemove.Body.String(), `"instanceId":"`+shared.Instance.ID+`"`) {
		t.Fatalf("linked instance disappeared when first placement was removed: %s", searchAfterRemove.Body.String())
	}
}

func TestCanvasNoteCreateRollsBackOnUnknownWorkspace(t *testing.T) {
	ctx := context.Background()
	store, err := store.Open(ctx, filepath.Join(t.TempDir(), "canvas-note-rollback.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	api := newAPI(store)
	request := domain.CreateNoteInstanceRequest{
		ClientRequestID:       "orphan-request",
		ClientNoteID:          "orphan-note",
		ClientInstanceID:      "orphan-instance",
		ElementID:             "orphan-element",
		ExpectedCanvasVersion: 1,
		Document:              domain.EmptyDocV2(),
		Canvas:                testNoteCanvas("orphan-element", "orphan-note", "orphan-instance", false),
		X:                     40,
		Y:                     64,
		Width:                 320,
		Height:                180,
	}
	expect(t, call(t, api, http.MethodPost, "/api/workspaces/missing-workspace/note-instances", request), http.StatusConflict)
	expect(t, call(t, api, http.MethodGet, "/api/notes/orphan-note", nil), http.StatusNotFound)
}

func TestListNotesAndNoteInfoHTTPContracts(t *testing.T) {
	ctx := context.Background()
	store, err := store.Open(ctx, filepath.Join(t.TempDir(), "note-http-contracts.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	api := newAPI(store)

	ws1 := decodeWorkspace(t, call(t, api, http.MethodPost, "/api/workspaces", map[string]string{"title": "Primary Space"}))
	ws2 := decodeWorkspace(t, call(t, api, http.MethodPost, "/api/workspaces", map[string]string{"title": "Secondary Space"}))

	// Create note-1 placed in ws1.
	doc1 := mdDoc("# HTTP Target Note ^blk-h1\n\nDetailed body text")
	res1 := call(t, api, http.MethodPost, "/api/workspaces/"+ws1.ID+"/note-instances", domain.CreateNoteInstanceRequest{
		ClientRequestID: "http-req-1", ClientNoteID: "http-note-1", ClientInstanceID: "http-inst-1", ElementID: "http-el-1",
		ExpectedCanvasVersion: ws1.CanvasVersion, Document: doc1,
		Canvas: testNoteCanvas("http-el-1", "http-note-1", "http-inst-1", false),
		X:      20, Y: 30, Width: 320, Height: 180,
	})
	expect(t, res1, http.StatusOK)

	// Create note-2 in ws2 referencing note-1 via link + embed, plus self-link (must be excluded from note-2 info).
	doc2 := mdDoc("Linker Note [ref](/workspaces/" + ws1.ID + "?noteId=http-note-1&blockId=blk-h1)[self](/workspaces/" + ws2.ID + "?noteId=http-note-2)\n\n" +
		"![Embedded Note](/workspaces/" + ws1.ID + "?noteId=http-note-1)")
	res2 := call(t, api, http.MethodPost, "/api/workspaces/"+ws2.ID+"/note-instances", domain.CreateNoteInstanceRequest{
		ClientRequestID: "http-req-2", ClientNoteID: "http-note-2", ClientInstanceID: "http-inst-2", ElementID: "http-el-2",
		ExpectedCanvasVersion: ws2.CanvasVersion, Document: doc2,
		Canvas: testNoteCanvas("http-el-2", "http-note-2", "http-inst-2", false),
		X:      20, Y: 30, Width: 320, Height: 180,
	})
	expect(t, res2, http.StatusOK)

	// GET /api/notes returns both notes sorted by updated_at DESC.
	listRes := call(t, api, http.MethodGet, "/api/notes", nil)
	expect(t, listRes, http.StatusOK)
	var listPayload domain.NoteListResult
	if err := json.Unmarshal(listRes.Body.Bytes(), &listPayload); err != nil {
		t.Fatal(err)
	}
	if len(listPayload.Notes) != 2 || listPayload.Notes[0].ID != "http-note-2" || listPayload.Notes[1].ID != "http-note-1" {
		t.Fatalf("GET /api/notes = %+v", listPayload)
	}
	if listPayload.Notes[1].Label != "HTTP Target Note" || listPayload.Notes[1].PlacementCount != 1 || len(listPayload.Notes[1].WorkspaceIDs) != 1 || listPayload.Notes[1].WorkspaceIDs[0] != ws1.ID || listPayload.Notes[1].IsEmpty {
		t.Fatalf("unexpected note-1 summary: %+v", listPayload.Notes[1])
	}

	// Limit, offset, and query filtering.
	limitRes := call(t, api, http.MethodGet, "/api/notes?limit=1&offset=0&sort=title", nil)
	expect(t, limitRes, http.StatusOK)
	var limitPayload domain.NoteListResult
	if err := json.Unmarshal(limitRes.Body.Bytes(), &limitPayload); err != nil {
		t.Fatal(err)
	}
	if len(limitPayload.Notes) != 1 || limitPayload.Total != 2 || !limitPayload.HasMore || limitPayload.Notes[0].ID != "http-note-1" {
		t.Fatalf("GET /api/notes?limit=1&sort=title = %+v", limitPayload)
	}
	expect(t, call(t, api, http.MethodGet, "/api/notes?placed=invalid", nil), http.StatusBadRequest)
	expect(t, call(t, api, http.MethodGet, "/api/notes?sort=invalid", nil), http.StatusBadRequest)

	queryRes := call(t, api, http.MethodGet, "/api/notes?q=detailed", nil)
	expect(t, queryRes, http.StatusOK)
	var queryPayload domain.NoteListResult
	if err := json.Unmarshal(queryRes.Body.Bytes(), &queryPayload); err != nil {
		t.Fatal(err)
	}
	if len(queryPayload.Notes) != 1 || queryPayload.Notes[0].ID != "http-note-1" {
		t.Fatalf("GET /api/notes?q=detailed = %+v", queryPayload)
	}

	// Noise query must return empty list.
	noiseRes := call(t, api, http.MethodGet, "/api/notes?q=paragraph", nil)
	expect(t, noiseRes, http.StatusOK)
	if strings.TrimSpace(noiseRes.Body.String()) != `{"notes":[],"total":0,"hasMore":false}` {
		t.Fatalf("noise query body = %s, want {\"notes\":[],\"total\":0,\"hasMore\":false}", noiseRes.Body.String())
	}

	// Validation errors on query params.
	for _, bad := range []string{"?limit=0", "?limit=101", "?limit=abc", "?unplaced=maybe"} {
		expect(t, call(t, api, http.MethodGet, "/api/notes"+bad, nil), http.StatusBadRequest)
	}

	// GET /api/notes/{id}/info for note-1.
	infoRes := call(t, api, http.MethodGet, "/api/notes/http-note-1/info", nil)
	expect(t, infoRes, http.StatusOK)
	var info domain.NoteInfo
	if err := json.Unmarshal(infoRes.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if info.NoteID != "http-note-1" || len(info.Placements) != 1 || info.Placements[0].WorkspaceTitle != "Primary Space" || info.Placements[0].ElementID != "http-el-1" {
		t.Fatalf("note-1 info placements = %+v", info)
	}
	if len(info.Backlinks) != 2 {
		t.Fatalf("note-1 backlinks = %+v, want 2 (link + embed)", info.Backlinks)
	}
	for _, bl := range info.Backlinks {
		if bl.NoteID != "http-note-2" || bl.WorkspaceID != ws2.ID || bl.WorkspaceTitle != "Secondary Space" {
			t.Fatalf("unexpected backlink entry: %+v", bl)
		}
	}

	// Self-link is not included in note-2's backlinks; empty slices serialize as [].
	info2Res := call(t, api, http.MethodGet, "/api/notes/http-note-2/info", nil)
	expect(t, info2Res, http.StatusOK)
	if !strings.Contains(info2Res.Body.String(), `"backlinks":[]`) {
		t.Fatalf("note-2 info should serialize empty backlinks array: %s", info2Res.Body.String())
	}

	// Trash ws2 -> note-2 becomes unplaced and appears in ?unplaced=true, and note-1 backlink workspace clears.
	expect(t, deleteWorkspaceRequest(t, api, "/api/workspaces/"+ws2.ID), http.StatusNoContent)
	unplacedRes := call(t, api, http.MethodGet, "/api/notes?unplaced=true", nil)
	expect(t, unplacedRes, http.StatusOK)
	if !strings.Contains(unplacedRes.Body.String(), `"id":"http-note-2"`) || !strings.Contains(unplacedRes.Body.String(), `"workspaceIds":[]`) {
		t.Fatalf("unplaced after trash = %s", unplacedRes.Body.String())
	}

	infoAfterTrashRes := call(t, api, http.MethodGet, "/api/notes/http-note-1/info", nil)
	expect(t, infoAfterTrashRes, http.StatusOK)
	var infoAfterTrash domain.NoteInfo
	if err := json.Unmarshal(infoAfterTrashRes.Body.Bytes(), &infoAfterTrash); err != nil {
		t.Fatal(err)
	}
	if len(infoAfterTrash.Backlinks) != 2 || infoAfterTrash.Backlinks[0].WorkspaceID != "" || infoAfterTrash.Backlinks[0].WorkspaceTitle != "" {
		t.Fatalf("backlinks after workspace trash = %+v", infoAfterTrash.Backlinks)
	}

	// 404 for unknown note info.
	expect(t, call(t, api, http.MethodGet, "/api/notes/unknown-note/info", nil), http.StatusNotFound)
}

func TestUpdateNoteAcceptsOnlyMarkdownOverHTTP(t *testing.T) {
	ctx := context.Background()
	store, err := store.Open(ctx, filepath.Join(t.TempDir(), "note-http-slice4.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	api := newAPI(store)

	ws := decodeWorkspace(t, call(t, api, http.MethodPost, "/api/workspaces", map[string]string{"title": "Slice 4"}))
	createRes := call(t, api, http.MethodPost, "/api/workspaces/"+ws.ID+"/note-instances", domain.CreateNoteInstanceRequest{
		ClientRequestID: "s4-req-1", ClientNoteID: "s4-note-1", ClientInstanceID: "s4-inst-1", ElementID: "s4-el-1",
		ExpectedCanvasVersion: ws.CanvasVersion, Document: domain.EmptyDocV2(),
		Canvas: testNoteCanvas("s4-el-1", "s4-note-1", "s4-inst-1", false),
		X:      20, Y: 30, Width: 320, Height: 180,
	})
	expect(t, createRes, http.StatusOK)

	validDoc := mdDoc("<details open>\n<summary>Details</summary>\n\n<mark data-tone=\"blue\">Important</mark>\n\n</details>")
	expect(t, call(t, api, http.MethodPut, "/api/notes/s4-note-1", domain.UpdateNoteRequest{Document: validDoc, ExpectedRevision: 1}), http.StatusOK)

	for _, badDoc := range []string{
		`{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"retired rich document"}]}]}`,
		`{"type":"markdown","text":"legacy markdown"}`,
		`{"type":"doc","version":2,"content":[{"type":"paragraph","content":[{"type":"text","text":"x","marks":[{"type":"link","attrs":{"href":"javascript:alert(1)"}}]}]}]}`,
		`{"type":"doc","version":2,"content":[{"type":"paragraph","content":[{"type":"text","text":"a\u0000b"}]}]}`,
	} {
		expect(t, call(t, api, http.MethodPut, "/api/notes/s4-note-1", domain.UpdateNoteRequest{Document: json.RawMessage(badDoc), ExpectedRevision: 2}), http.StatusBadRequest)
	}
}

func mdDoc(text string) json.RawMessage {
	raw, err := domain.ConvertMarkdownToDocV2(text)
	if err != nil {
		panic(err)
	}
	return raw
}

func testNoteCanvas(elementID, noteID, instanceID string, deleted bool) domain.CanvasSnapshot {
	data, _ := json.Marshal(map[string]any{
		"elements": []any{map[string]any{
			"id":        elementID,
			"isDeleted": deleted,
			"customData": map[string]any{
				"notespaceNote": map[string]string{"noteId": noteID, "instanceId": instanceID},
			},
		}},
		"appState": map[string]any{},
		"files":    map[string]any{},
	})
	return domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: data}
}

// --- merged from note_delete_http_test.go ---

func TestDeleteNoteRequiresEmptyUnplacedNote(t *testing.T) {
	ctx := context.Background()
	store, err := store.Open(ctx, filepath.Join(t.TempDir(), "note-delete.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	api := newAPI(store)

	workspace := decodeWorkspace(t, call(t, api, http.MethodPost, "/api/workspaces", map[string]string{"title": "Delete note"}))
	created := call(t, api, http.MethodPost, "/api/workspaces/"+workspace.ID+"/note-instances", domain.CreateNoteInstanceRequest{
		ClientRequestID:       "delete-request",
		ClientNoteID:          "delete-note",
		ClientInstanceID:      "delete-instance",
		ElementID:             "delete-element",
		ExpectedCanvasVersion: workspace.CanvasVersion,
		Document:              domain.EmptyDocV2(),
		Canvas:                testNoteCanvas("delete-element", "delete-note", "delete-instance", false),
		X:                     40, Y: 64, Width: 320, Height: 180,
	})
	expect(t, created, http.StatusOK)
	var createdResult domain.CreateNoteInstanceResult
	if err := json.Unmarshal(created.Body.Bytes(), &createdResult); err != nil {
		t.Fatal(err)
	}

	placed := call(t, api, http.MethodDelete, "/api/notes/delete-note", nil)
	expect(t, placed, http.StatusConflict)
	if !strings.Contains(placed.Body.String(), `"code":"note_in_use"`) {
		t.Fatalf("placed delete body = %s", placed.Body.String())
	}

	removed := call(t, api, http.MethodDelete, "/api/workspaces/"+workspace.ID+"/note-instances/delete-instance", domain.DeleteNoteInstanceRequest{
		ExpectedCanvasVersion: createdResult.Canvas.Version,
		Canvas:                testNoteCanvas("delete-element", "delete-note", "delete-instance", true),
	})
	expect(t, removed, http.StatusOK)

	expect(t, call(t, api, http.MethodDelete, "/api/notes/delete-note", nil), http.StatusNoContent)
	expect(t, call(t, api, http.MethodGet, "/api/notes/delete-note", nil), http.StatusNotFound)
	expect(t, call(t, api, http.MethodDelete, "/api/notes/delete-note", nil), http.StatusNotFound)
}

// --- merged from note_trash_http_test.go ---

func TestNoteTrashRoutesCoexistWithWorkspaceTrash(t *testing.T) {
	ctx := context.Background()
	store, err := store.Open(ctx, filepath.Join(t.TempDir(), "note-trash.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	api := newAPI(store)

	workspace := decodeWorkspace(t, call(t, api, http.MethodPost, "/api/workspaces", map[string]string{"title": "Trash routes"}))
	created := call(t, api, http.MethodPost, "/api/workspaces/"+workspace.ID+"/note-instances", domain.CreateNoteInstanceRequest{
		ClientRequestID: "r1", ClientNoteID: "trash-note", ClientInstanceID: "trash-instance", ElementID: "trash-element",
		ExpectedCanvasVersion: workspace.CanvasVersion,
		Document:              mdDoc("keep me"),
		Canvas:                testNoteCanvas("trash-element", "trash-note", "trash-instance", false),
		X:                     40, Y: 64, Width: 320, Height: 180,
	})
	expect(t, created, http.StatusOK)

	// The guarded delete still refuses a contentful note; Trash is the explicit path.
	expect(t, call(t, api, http.MethodDelete, "/api/notes/trash-note", nil), http.StatusConflict)
	expect(t, call(t, api, http.MethodPost, "/api/notes/trash-note/trash", nil), http.StatusNoContent)
	expect(t, call(t, api, http.MethodPost, "/api/notes/trash-note/trash", nil), http.StatusConflict)

	got := call(t, api, http.MethodGet, "/api/notes/trash-note", nil)
	expect(t, got, http.StatusOK)
	var trashed domain.Note
	if err := json.Unmarshal(got.Body.Bytes(), &trashed); err != nil || trashed.DeletedAt == "" {
		t.Fatalf("GET trashed note = %s, %v; want deletedAt set", got.Body.String(), err)
	}
	expect(t, call(t, api, http.MethodPut, "/api/notes/trash-note", domain.UpdateNoteRequest{Document: trashed.Document, ExpectedRevision: trashed.Revision}), http.StatusConflict)

	listed := call(t, api, http.MethodGet, "/api/trash/notes", nil)
	expect(t, listed, http.StatusOK)
	var items []struct {
		ID             string `json:"id"`
		Label          string `json:"label"`
		PlacementCount int    `json:"placementCount"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &items); err != nil || len(items) != 1 || items[0].ID != "trash-note" || items[0].Label != "keep me" || items[0].PlacementCount != 1 {
		t.Fatalf("trashed note list = %s, %v", listed.Body.String(), err)
	}
	// The workspace Trash list stays separate and unaffected.
	workspaceTrash := call(t, api, http.MethodGet, "/api/trash", nil)
	expect(t, workspaceTrash, http.StatusOK)
	if body := workspaceTrash.Body.String(); body != "[]\n" && body != "[]" && body != "null\n" && body != "null" {
		t.Fatalf("workspace trash list = %q, want empty", body)
	}

	expect(t, call(t, api, http.MethodPost, "/api/trash/notes/trash-note", nil), http.StatusNoContent)
	expect(t, call(t, api, http.MethodPost, "/api/trash/notes/trash-note", nil), http.StatusNotFound)
	expect(t, call(t, api, http.MethodDelete, "/api/trash/notes/trash-note", nil), http.StatusNotFound)

	expect(t, call(t, api, http.MethodPost, "/api/notes/trash-note/trash", nil), http.StatusNoContent)
	expect(t, call(t, api, http.MethodDelete, "/api/trash/notes/trash-note", nil), http.StatusNoContent)
	expect(t, call(t, api, http.MethodGet, "/api/notes/trash-note", nil), http.StatusNotFound)
}

func TestCreateStandaloneNoteOverHTTP(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "standalone-note.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	api := newAPI(st)

	// Empty body creates an empty unplaced markdown note.
	emptyRes := call(t, api, http.MethodPost, "/api/notes", nil)
	expect(t, emptyRes, http.StatusCreated)
	var emptyNote domain.Note
	if err := json.Unmarshal(emptyRes.Body.Bytes(), &emptyNote); err != nil {
		t.Fatal(err)
	}
	if emptyNote.ID == "" || emptyNote.Revision != 1 || string(emptyNote.Document) != string(domain.EmptyDocV2()) {
		t.Fatalf("empty standalone note = %+v", emptyNote)
	}
	expect(t, call(t, api, http.MethodGet, "/api/notes/"+emptyNote.ID, nil), http.StatusOK)

	// Initial markdown document is validated, persisted, and discoverable via unplaced list + search.
	doc := mdDoc("# Standalone Card\n\nInitial body")
	createdRes := call(t, api, http.MethodPost, "/api/notes", domain.CreateNoteRequest{Document: doc})
	expect(t, createdRes, http.StatusCreated)
	var created domain.Note
	if err := json.Unmarshal(createdRes.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.ID == "" || created.ID == emptyNote.ID || string(created.Document) != string(doc) {
		t.Fatalf("created standalone note = %+v", created)
	}

	unplacedRes := call(t, api, http.MethodGet, "/api/notes?placed=unplaced&q=Standalone", nil)
	expect(t, unplacedRes, http.StatusOK)
	if !strings.Contains(unplacedRes.Body.String(), `"id":"`+created.ID+`"`) || !strings.Contains(unplacedRes.Body.String(), `"label":"Standalone Card"`) {
		t.Fatalf("unplaced query after standalone create = %s", unplacedRes.Body.String())
	}

	// Invalid document payload is rejected with 400.
	expect(t, call(t, api, http.MethodPost, "/api/notes", domain.CreateNoteRequest{
		Document: json.RawMessage(`{"type":"doc","content":[]}`),
	}), http.StatusBadRequest)
}

func TestDeleteNoteHighlightClearsBacklinksOverHTTP(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "highlight-delete-http.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	api := newAPI(st)

	sourceRes := call(t, api, http.MethodPost, "/api/notes", domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Source Document\n\nBody content"),
	})
	expect(t, sourceRes, http.StatusCreated)
	var source domain.Note
	if err := json.Unmarshal(sourceRes.Body.Bytes(), &source); err != nil {
		t.Fatal(err)
	}

	hlRes := call(t, api, http.MethodPost, "/api/notes/"+source.ID+"/highlights", domain.CreateNoteHighlightRequest{
		Kind:       "text",
		Color:      "yellow",
		Page:       1,
		Rects:      []domain.NoteHighlightRect{{X: 0.1, Y: 0.2, Width: 0.5, Height: 0.05}},
		Quote:      "hyperion highlight quote",
		Annotation: "note for review",
	})
	expect(t, hlRes, http.StatusCreated)
	var created domain.CreateNoteHighlightResult
	if err := json.Unmarshal(hlRes.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}

	// Confirm the highlight creates a backlink to the source note before deletion.
	infoBeforeRes := call(t, api, http.MethodGet, "/api/notes/"+source.ID+"/info", nil)
	expect(t, infoBeforeRes, http.StatusOK)
	var infoBefore domain.NoteInfo
	if err := json.Unmarshal(infoBeforeRes.Body.Bytes(), &infoBefore); err != nil {
		t.Fatal(err)
	}
	if len(infoBefore.Backlinks) != 1 || infoBefore.Backlinks[0].NoteID != created.Note.ID {
		t.Fatalf("source backlinks before delete = %+v, want highlight note %q", infoBefore.Backlinks, created.Note.ID)
	}

	// Delete the highlight over HTTP.
	expect(t, call(t, api, http.MethodDelete, "/api/notes/"+source.ID+"/highlights/"+created.Highlight.ID, nil), http.StatusNoContent)

	// Source info must return zero backlinks (no ghost resurrection).
	infoAfterRes := call(t, api, http.MethodGet, "/api/notes/"+source.ID+"/info", nil)
	expect(t, infoAfterRes, http.StatusOK)
	var infoAfter domain.NoteInfo
	if err := json.Unmarshal(infoAfterRes.Body.Bytes(), &infoAfter); err != nil {
		t.Fatal(err)
	}
	if len(infoAfter.Backlinks) != 0 {
		t.Fatalf("source backlinks after highlight delete = %+v, want empty", infoAfter.Backlinks)
	}

	// Highlight list is empty, highlight note is trashed, and search excludes it.
	highlightsAfterRes := call(t, api, http.MethodGet, "/api/notes/"+source.ID+"/highlights", nil)
	expect(t, highlightsAfterRes, http.StatusOK)
	if strings.TrimSpace(highlightsAfterRes.Body.String()) != "[]" {
		t.Fatalf("highlights after delete = %s, want []", highlightsAfterRes.Body.String())
	}

	hlNoteRes := call(t, api, http.MethodGet, "/api/notes/"+created.Note.ID, nil)
	expect(t, hlNoteRes, http.StatusOK)
	var hlNote domain.Note
	if err := json.Unmarshal(hlNoteRes.Body.Bytes(), &hlNote); err != nil || hlNote.DeletedAt == "" {
		t.Fatalf("deleted highlight note = %s, %v; want deletedAt set", hlNoteRes.Body.String(), err)
	}

	searchRes := call(t, api, http.MethodGet, "/api/search?q=hyperion", nil)
	expect(t, searchRes, http.StatusOK)
	if strings.TrimSpace(searchRes.Body.String()) != "[]" {
		t.Fatalf("search after highlight delete = %s, want []", searchRes.Body.String())
	}
}

func TestDuplicateNoteAndBatchTrashHTTPAPI(t *testing.T) {
	ctx := t.Context()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "dup-http.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	api := newAPI(st)

	createRes := call(t, api, http.MethodPost, "/api/notes", domain.CreateNoteRequest{
		Kind:     domain.NoteKindNote,
		Document: mdDoc("# Roadmap Card\n\nBody details"),
	})
	expect(t, createRes, http.StatusCreated)
	var orig domain.Note
	if err := json.Unmarshal(createRes.Body.Bytes(), &orig); err != nil {
		t.Fatal(err)
	}

	dupRes := call(t, api, http.MethodPost, "/api/notes/"+orig.ID+"/duplicate", nil)
	expect(t, dupRes, http.StatusCreated)
	var dup domain.Note
	if err := json.Unmarshal(dupRes.Body.Bytes(), &dup); err != nil {
		t.Fatal(err)
	}
	if dup.ID == "" || dup.ID == orig.ID || dup.Revision != 1 {
		t.Fatalf("dup note = %+v", dup)
	}
	if domain.SummarizeDocument(dup.Document).Label != "Roadmap Card (Copy)" {
		t.Fatalf("dup label = %q, want Roadmap Card (Copy)", domain.SummarizeDocument(dup.Document).Label)
	}

	// Batch trash both notes atomically.
	expect(t, call(t, api, http.MethodPost, "/api/notes/batch-trash", domain.BatchTrashNotesRequest{
		NoteIDs: []string{orig.ID, dup.ID},
	}), http.StatusNoContent)

	// Duplicating a trashed note must return 404.
	expect(t, call(t, api, http.MethodPost, "/api/notes/"+orig.ID+"/duplicate", nil), http.StatusNotFound)
}

func TestNoteInstanceMinimalAckHTTPAPI(t *testing.T) {
	ctx := t.Context()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "minimal-ack.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	api := newAPI(st)

	workspace := decodeWorkspace(t, call(t, api, http.MethodPost, "/api/workspaces", map[string]string{"title": "Minimal Ack"}))

	createBody, _ := json.Marshal(domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-min-1", ClientNoteID: "note-min-1", ClientInstanceID: "inst-min-1", ElementID: "el-min-1",
		ExpectedCanvasVersion: workspace.CanvasVersion,
		Document:              mdDoc("fast insert"),
		Canvas:                testNoteCanvas("el-min-1", "note-min-1", "inst-min-1", false),
		X:                     10, Y: 20, Width: 320, Height: 180,
	})
	createReq := httptest.NewRequest(http.MethodPost, "/api/workspaces/"+workspace.ID+"/note-instances", bytes.NewReader(createBody))
	createReq.Header.Set("Content-Type", "application/json")
	createReq.Header.Set("X-Notespace-Ack", "minimal")
	createRec := httptest.NewRecorder()
	api.ServeHTTP(createRec, createReq)
	expect(t, createRec, http.StatusOK)

	var createPayload map[string]any
	if err := json.Unmarshal(createRec.Body.Bytes(), &createPayload); err != nil {
		t.Fatalf("decode create minimal ack: %v", err)
	}
	canvasAck, _ := createPayload["canvas"].(map[string]any)
	if canvasAck == nil || int(canvasAck["version"].(float64)) != workspace.CanvasVersion+1 {
		t.Fatalf("create minimal ack canvas = %+v, want version %d", canvasAck, workspace.CanvasVersion+1)
	}
	if _, hasFullCanvas := canvasAck["canvas"]; hasFullCanvas {
		t.Fatalf("create minimal ack must omit full canvas payload, got %+v", canvasAck)
	}

	deleteBody, _ := json.Marshal(domain.DeleteNoteInstanceRequest{
		ExpectedCanvasVersion: workspace.CanvasVersion + 1,
		Canvas:                testNoteCanvas("el-min-1", "note-min-1", "inst-min-1", true),
	})
	deleteReq := httptest.NewRequest(http.MethodDelete, "/api/workspaces/"+workspace.ID+"/note-instances/inst-min-1", bytes.NewReader(deleteBody))
	deleteReq.Header.Set("Content-Type", "application/json")
	deleteReq.Header.Set("X-Notespace-Ack", "minimal")
	deleteRec := httptest.NewRecorder()
	api.ServeHTTP(deleteRec, deleteReq)
	expect(t, deleteRec, http.StatusOK)

	var deletePayload map[string]any
	if err := json.Unmarshal(deleteRec.Body.Bytes(), &deletePayload); err != nil {
		t.Fatalf("decode delete minimal ack: %v", err)
	}
	if int(deletePayload["version"].(float64)) != workspace.CanvasVersion+2 {
		t.Fatalf("delete minimal ack = %+v, want version %d", deletePayload, workspace.CanvasVersion+2)
	}
	if _, hasFullCanvas := deletePayload["canvas"]; hasFullCanvas {
		t.Fatalf("delete minimal ack must omit full canvas payload, got %+v", deletePayload)
	}
}
