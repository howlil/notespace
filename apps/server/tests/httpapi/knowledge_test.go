package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/store"
)

func TestHTTPAPI_RetrieveKnowledge(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "http-knowledge.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	api := newAPI(st)

	doc, err := json.Marshal(domain.DocV2{
		Type:    "doc",
		Version: domain.DocV2Version,
		Content: []domain.DocNode{
			{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "b1"}, Content: []domain.DocNode{{Type: "text", Text: "Outbox Pattern"}}},
			{Type: "paragraph", Attrs: map[string]any{"blockId": "b2"}, Content: []domain.DocNode{{Type: "text", Text: "Outbox menyimpan event dalam tabel yang sama dengan transaksi bisnis untuk mencegah dual-write."}}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	created := call(t, api, http.MethodPost, "/api/notes", domain.CreateNoteRequest{Document: doc})
	expect(t, created, http.StatusCreated)
	var note domain.Note
	if err := json.Unmarshal(created.Body.Bytes(), &note); err != nil {
		t.Fatal(err)
	}

	// Valid Library query.
	res := call(t, api, http.MethodPost, "/api/knowledge/retrieve", domain.RetrieveRequest{
		Query: "Gimana cara mencegah dual-write dengan Outbox?",
		Scope: domain.RetrievalScope{Mode: domain.ScopeLibrary},
		Limit: 5,
	})
	expect(t, res, http.StatusOK)
	var payload domain.RetrieveResponse
	if err := json.Unmarshal(res.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if !payload.HasSufficientSignal || len(payload.Evidence) != 1 || payload.Evidence[0].NoteID != note.ID {
		t.Fatalf("unexpected retrieve payload: %+v", payload)
	}

	// Invalid whiteboard request without workspaceId -> 400.
	bad := call(t, api, http.MethodPost, "/api/knowledge/retrieve", domain.RetrieveRequest{
		Query: "Outbox",
		Scope: domain.RetrievalScope{Mode: domain.ScopeWhiteboard},
	})
	expect(t, bad, http.StatusBadRequest)

	// Missing whiteboard -> 404.
	missing := call(t, api, http.MethodPost, "/api/knowledge/retrieve", domain.RetrieveRequest{
		Query: "Outbox",
		Scope: domain.RetrievalScope{Mode: domain.ScopeWhiteboard, WorkspaceID: "ws-does-not-exist"},
	})
	expect(t, missing, http.StatusNotFound)
}
