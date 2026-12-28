package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi"
	"github.com/howlil/notespace/apps/server/internal/infra/store"
)

func TestHTTPAPI_LearningSystem_FSRS_AndStatefulMentorPrompt(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "http-learning.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	fakeAI := &fakeAIProvider{
		output: `{"status":"supported","claims":[{"text":"WAL menggunakan write-ahead log sebelum checkpoint.","evidence":["E1"],"quote":"write-ahead log"}],"missingInformation":[]}`,
	}
	api := httpapi.WithSameOriginMutations(httpapi.New(httpapi.Dependencies{
		Library: st,
		Icons:   testIconSource{},
		AI:      fakeAI,
	}))

	// Seed a prerequisite note and a main note referencing it.
	docPrereq, _ := json.Marshal(domain.DocV2{
		Type:    "doc",
		Version: domain.DocV2Version,
		Content: []domain.DocNode{
			{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "pr1"}, Content: []domain.DocNode{{Type: "text", Text: "Disk Pages"}}},
			{Type: "paragraph", Attrs: map[string]any{"blockId": "pr2"}, Content: []domain.DocNode{{Type: "text", Text: "Database files consist of fixed-size disk pages."}}},
		},
	})
	prereqRes := call(t, api, http.MethodPost, "/api/notes", domain.CreateNoteRequest{Document: docPrereq})
	expect(t, prereqRes, http.StatusCreated)
	var prereqNote domain.Note
	_ = json.Unmarshal(prereqRes.Body.Bytes(), &prereqNote)

	docMain, _ := json.Marshal(domain.DocV2{
		Type:    "doc",
		Version: domain.DocV2Version,
		Content: []domain.DocNode{
			{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "m1"}, Content: []domain.DocNode{{Type: "text", Text: "WAL Mode"}}},
			{Type: "paragraph", Attrs: map[string]any{"blockId": "m2"}, Content: []domain.DocNode{
				{Type: "text", Text: "SQLite write-ahead log batches commits before flushing to "},
				{Type: "text", Text: "Disk Pages", Marks: []domain.DocMark{{Type: "link", Attrs: map[string]any{"href": "/cards/" + prereqNote.ID}}}},
			}},
		},
	})
	mainRes := call(t, api, http.MethodPost, "/api/notes", domain.CreateNoteRequest{Document: docMain})
	expect(t, mainRes, http.StatusCreated)
	var mainNote domain.Note
	_ = json.Unmarshal(mainRes.Body.Bytes(), &mainNote)

	// 1. Create a learning item via POST /api/learning/items.
	createRes := call(t, api, http.MethodPost, "/api/learning/items", domain.CreateLearningItemRequest{
		NoteID:            mainNote.ID,
		ConceptTitle:      "WAL Batching",
		PromptText:        "Explain how WAL batches commits before checkpoint.",
		ExpectedKeyPoints: []string{"Uses write-ahead log", "Flushes to disk pages on checkpoint"},
		ItemKind:          domain.LearningItemKindFeynman,
	})
	expect(t, createRes, http.StatusCreated)
	var item domain.LearningItem
	if err := json.Unmarshal(createRes.Body.Bytes(), &item); err != nil {
		t.Fatal(err)
	}

	// 2. List due items via GET /api/learning/items?dueOnly=1.
	listRes := call(t, api, http.MethodGet, "/api/learning/items?dueOnly=1", nil)
	expect(t, listRes, http.StatusOK)
	if !strings.Contains(listRes.Body.String(), item.ID) {
		t.Fatalf("expected newly created item to be due immediately, got %s", listRes.Body.String())
	}

	// 3. Submit an Again review with conceptual_gap -> returns recommendedPrereqs including Disk Pages.
	revRes := call(t, api, http.MethodPost, "/api/learning/items/"+item.ID+"/review", domain.SubmitLearningReviewRequest{
		Rating:            domain.LearningRatingAgain,
		ErrorKind:         domain.LearningErrorConceptualGap,
		LearnerResponse:   "WAL writes directly to disk pages on every commit",
		AIFeedbackSummary: "Missed that commits append to WAL first before checkpointing",
	})
	expect(t, revRes, http.StatusOK)
	var revPayload domain.SubmitLearningReviewResponse
	if err := json.Unmarshal(revRes.Body.Bytes(), &revPayload); err != nil {
		t.Fatal(err)
	}
	if revPayload.Item.Lapses != 1 || len(revPayload.RecommendedPrereqs) == 0 || revPayload.RecommendedPrereqs[0].NoteID != prereqNote.ID {
		t.Fatalf("expected 1 lapse + Disk Pages prereq hint, got %+v", revPayload)
	}

	// 4. Ask AI in /mentor mode -> prompt MUST include LEARNER MASTERY & PREREQUISITE STATE!
	convRes := call(t, api, http.MethodPost, "/api/ai/conversations", domain.CreateAIConversationRequest{
		Scope:      domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{mainNote.ID}},
		ProviderID: domain.ProviderCodex,
	})
	expect(t, convRes, http.StatusCreated)
	var conv domain.AIConversation
	_ = json.Unmarshal(convRes.Body.Bytes(), &conv)

	askRes := call(t, api, http.MethodPost, "/api/ai/conversations/"+conv.ID+"/ask", domain.AskAIRequest{
		Question:     "Coach me on WAL Mode",
		Scope:        domain.RetrievalScope{Mode: domain.ScopeSelected, NoteIDs: []string{mainNote.ID}},
		LearningMode: domain.AILearningModeMentor,
	})
	expect(t, askRes, http.StatusOK)
	for _, want := range []string{
		"LEARNER MASTERY & PREREQUISITE STATE",
		"WAL Batching",
		"conceptual_gap",
		"Disk Pages",
	} {
		if !strings.Contains(fakeAI.lastReq.Prompt, want) {
			t.Fatalf("expected stateful mentor prompt to include %q:\n%s", want, fakeAI.lastReq.Prompt)
		}
	}

	// 5. Verify review logs endpoint + delete endpoint.
	logsRes := call(t, api, http.MethodGet, "/api/learning/items/"+item.ID+"/logs", nil)
	expect(t, logsRes, http.StatusOK)
	if !strings.Contains(logsRes.Body.String(), "conceptual_gap") {
		t.Fatalf("expected review log in response: %s", logsRes.Body.String())
	}
	delRes := call(t, api, http.MethodDelete, "/api/learning/items/"+item.ID, nil)
	expect(t, delRes, http.StatusNoContent)
}
