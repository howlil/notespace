package httpapi_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi"
	"github.com/howlil/notespace/apps/server/internal/infra/eraser"
	"github.com/howlil/notespace/apps/server/internal/infra/store"
)

func TestTagDatabasePropertiesViewsDeleteAndBackup(t *testing.T) {
	ctx := t.Context()
	dbPath := filepath.Join(t.TempDir(), "notespace.db")
	st, err := store.Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = st.Close() }()

	api := httpapi.WithSameOriginMutations(httpapi.New(httpapi.Dependencies{
		Library: st,
		Icons:   eraser.NewEraserSource(&http.Client{}, eraser.DefaultOrigin),
	}))

	tag, err := st.CreateTag(ctx, "Research")
	if err != nil {
		t.Fatalf("CreateTag: %v", err)
	}
	note, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindNote,
		Document: mdDoc("# Paper A\n\nSummary"),
	})
	if err != nil {
		t.Fatalf("CreateNote: %v", err)
	}
	if err := st.AssignNoteTag(ctx, note.ID, tag.ID); err != nil {
		t.Fatalf("AssignNoteTag: %v", err)
	}

	// Create Select property
	propBody, _ := json.Marshal(domain.CreateTagPropertyRequest{
		Name: "Status",
		Kind: "select",
		Options: []domain.TagPropertyOption{
			{ID: "opt-todo", Label: "To Read", Color: "yellow"},
			{ID: "opt-done", Label: "Done", Color: "green"},
		},
	})
	propReq := httptest.NewRequest(http.MethodPost, "/api/tags/"+tag.ID+"/properties", bytes.NewReader(propBody))
	propReq.Header.Set("Content-Type", "application/json")
	propReq.Header.Set("Sec-Fetch-Site", "same-origin")
	propRec := httptest.NewRecorder()
	api.ServeHTTP(propRec, propReq)
	if propRec.Code != http.StatusCreated {
		t.Fatalf("POST property status=%d body=%s", propRec.Code, propRec.Body.String())
	}
	var prop domain.TagProperty
	if err := json.Unmarshal(propRec.Body.Bytes(), &prop); err != nil {
		t.Fatalf("decode prop: %v", err)
	}

	// Set property value on card
	valBody, _ := json.Marshal(map[string]any{"value": "opt-todo"})
	valReq := httptest.NewRequest(http.MethodPut, "/api/notes/"+note.ID+"/properties/"+prop.ID, bytes.NewReader(valBody))
	valReq.Header.Set("Content-Type", "application/json")
	valReq.Header.Set("Sec-Fetch-Site", "same-origin")
	valRec := httptest.NewRecorder()
	api.ServeHTTP(valRec, valReq)
	if valRec.Code != http.StatusOK {
		t.Fatalf("PUT value status=%d body=%s", valRec.Code, valRec.Body.String())
	}

	// Create Kanban view
	viewBody, _ := json.Marshal(domain.CreateTagViewRequest{
		Name:              "Board",
		Kind:              "kanban",
		GroupByPropertyID: prop.ID,
	})
	viewReq := httptest.NewRequest(http.MethodPost, "/api/tags/"+tag.ID+"/views", bytes.NewReader(viewBody))
	viewReq.Header.Set("Content-Type", "application/json")
	viewReq.Header.Set("Sec-Fetch-Site", "same-origin")
	viewRec := httptest.NewRecorder()
	api.ServeHTTP(viewRec, viewReq)
	if viewRec.Code != http.StatusCreated {
		t.Fatalf("POST view status=%d body=%s", viewRec.Code, viewRec.Body.String())
	}

	// Verify default Table view can be patched directly without 404
	patchBody := []byte(`{"name":"All Tasks","filter":{"conjunction":"and","rules":[]}}`)
	patchReq := httptest.NewRequest(http.MethodPatch, "/api/tags/"+tag.ID+"/views/default-"+tag.ID, bytes.NewReader(patchBody))
	patchReq.Header.Set("Content-Type", "application/json")
	patchReq.Header.Set("Sec-Fetch-Site", "same-origin")
	patchRec := httptest.NewRecorder()
	api.ServeHTTP(patchRec, patchReq)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("PATCH default view status=%d body=%s", patchRec.Code, patchRec.Body.String())
	}

	// Fetch TagDatabase
	dbRec := httptest.NewRecorder()
	api.ServeHTTP(dbRec, httptest.NewRequest(http.MethodGet, "/api/tags/"+tag.ID+"/database", nil))
	if dbRec.Code != http.StatusOK {
		t.Fatalf("GET tag database status=%d", dbRec.Code)
	}
	var tagDB domain.TagDatabase
	if err := json.Unmarshal(dbRec.Body.Bytes(), &tagDB); err != nil {
		t.Fatalf("decode tagDB: %v", err)
	}
	if len(tagDB.Properties) != 1 || len(tagDB.Views) != 2 || len(tagDB.Cards) != 1 || len(tagDB.Values) != 1 {
		t.Fatalf("unexpected tagDB counts: props=%d views=%d cards=%d vals=%d",
			len(tagDB.Properties), len(tagDB.Views), len(tagDB.Cards), len(tagDB.Values))
	}

	// Backup round-trip preserves TagProperties, CardPropertyValues, and TagViews
	snap, err := st.SnapshotLibrary(ctx)
	if err != nil {
		t.Fatalf("SnapshotLibrary: %v", err)
	}
	if len(snap.TagProperties) != 1 || len(snap.CardPropertyValues) != 1 || len(snap.TagViews) != 2 {
		t.Fatalf("expected tag database in backup, got props=%d vals=%d views=%d",
			len(snap.TagProperties), len(snap.CardPropertyValues), len(snap.TagViews))
	}
	zipBytes, err := st.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatalf("ExportBackupArchive: %v", err)
	}
	if err := st.RestoreBackupArchive(ctx, zipBytes); err != nil {
		t.Fatalf("RestoreBackupArchive: %v", err)
	}

	// Deleting tag preserves the Note card itself!
	delReq := httptest.NewRequest(http.MethodDelete, "/api/tags/"+tag.ID, nil)
	delReq.Header.Set("Sec-Fetch-Site", "same-origin")
	delRec := httptest.NewRecorder()
	api.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusNoContent {
		t.Fatalf("DELETE tag status=%d", delRec.Code)
	}
	preserved, err := st.GetNote(ctx, note.ID)
	if err != nil || preserved.ID != note.ID {
		t.Fatalf("expected note to remain intact after deleting tag, err=%v", err)
	}
}
