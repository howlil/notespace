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

func TestJournalEnsureOverviewAndDueTodos(t *testing.T) {
	ctx := t.Context()
	dbPath := filepath.Join(t.TempDir(), "notespace.db")
	st, err := store.Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = st.Close() }()

	handler := httpapi.New(httpapi.Dependencies{
		Library: st,
		Icons:   eraser.NewEraserSource(&http.Client{}, eraser.DefaultOrigin),
	})

	// 1. Ensure journal for 2026-12-01 twice -> same Note ID (idempotent)
	req1 := httptest.NewRequest(http.MethodPost, "/api/journal/2026-12-01", nil)
	rec1 := httptest.NewRecorder()
	handler.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("POST /api/journal/2026-12-01 status=%d body=%s", rec1.Code, rec1.Body.String())
	}
	var note1 domain.Note
	if err := json.Unmarshal(rec1.Body.Bytes(), &note1); err != nil {
		t.Fatalf("decode note1: %v", err)
	}
	if note1.Kind != domain.NoteKindJournal {
		t.Fatalf("expected kind=journal, got %q", note1.Kind)
	}

	req2 := httptest.NewRequest(http.MethodPost, "/api/journal/2026-12-01", nil)
	rec2 := httptest.NewRecorder()
	handler.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("second POST /api/journal/2026-12-01 status=%d", rec2.Code)
	}
	var note2 domain.Note
	if err := json.Unmarshal(rec2.Body.Bytes(), &note2); err != nil {
		t.Fatalf("decode note2: %v", err)
	}
	if note1.ID != note2.ID {
		t.Fatalf("expected idempotent journal note id %q, got %q", note1.ID, note2.ID)
	}

	// 2. Overview should report IsEmpty=true for untouched journal card
	ovRec1 := httptest.NewRecorder()
	handler.ServeHTTP(ovRec1, httptest.NewRequest(http.MethodGet, "/api/journal", nil))
	if ovRec1.Code != http.StatusOK {
		t.Fatalf("GET /api/journal status=%d", ovRec1.Code)
	}
	var ov1 domain.JournalOverview
	if err := json.Unmarshal(ovRec1.Body.Bytes(), &ov1); err != nil {
		t.Fatalf("decode ov1: %v", err)
	}
	if len(ov1.Entries) != 1 || ov1.Entries[0].Date != "2026-12-01" || !ov1.Entries[0].IsEmpty {
		t.Fatalf("unexpected overview entries before edit: %+v", ov1.Entries)
	}

	// 3. Update journal note with body content -> IsEmpty becomes false
	updateBody, _ := json.Marshal(map[string]any{
		"expectedRevision": note1.Revision,
		"document":         mdDoc("# 2026-12-01\n\nDaily reflection content."),
	})
	putReq := httptest.NewRequest(http.MethodPut, "/api/notes/"+note1.ID, bytes.NewReader(updateBody))
	putReq.Header.Set("Content-Type", "application/json")
	putReq.Header.Set("Sec-Fetch-Site", "same-origin")
	putRec := httptest.NewRecorder()
	httpapi.WithSameOriginMutations(handler).ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT /api/notes/%s status=%d body=%s", note1.ID, putRec.Code, putRec.Body.String())
	}

	// 4. Create a regular note with a due-date task referencing 2026-12-01
	_, err = st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindNote,
		Document: mdDoc("# Sprint Tasks\n\n- [ ] Plain task\n- [ ] Ship Slice 2 [Dec 1, 2026](/cards/" + note1.ID + "?journalDate=2026-12-01)\n- [x] Done task @2026-12-02"),
	})
	if err != nil {
		t.Fatalf("CreateNote: %v", err)
	}

	ovRec2 := httptest.NewRecorder()
	handler.ServeHTTP(ovRec2, httptest.NewRequest(http.MethodGet, "/api/journal", nil))
	if ovRec2.Code != http.StatusOK {
		t.Fatalf("GET /api/journal 2 status=%d", ovRec2.Code)
	}
	var ov2 domain.JournalOverview
	if err := json.Unmarshal(ovRec2.Body.Bytes(), &ov2); err != nil {
		t.Fatalf("decode ov2: %v", err)
	}
	if len(ov2.Entries) != 1 || ov2.Entries[0].IsEmpty {
		t.Fatalf("expected non-empty journal entry after edit, got %+v", ov2.Entries)
	}
	if len(ov2.DueTodos) != 2 {
		t.Fatalf("expected 2 due todos, got %+v", ov2.DueTodos)
	}
	if ov2.DueTodos[0].DueDate != "2026-12-01" || ov2.DueTodos[0].TaskIndex != 1 || ov2.DueTodos[0].Checked {
		t.Fatalf("unexpected first due todo: %+v", ov2.DueTodos[0])
	}
	if ov2.DueTodos[1].DueDate != "2026-12-02" || ov2.DueTodos[1].TaskIndex != 2 || !ov2.DueTodos[1].Checked {
		t.Fatalf("unexpected second due todo: %+v", ov2.DueTodos[1])
	}
}
