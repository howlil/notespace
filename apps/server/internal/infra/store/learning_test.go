package store

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func TestLearningStore_FSRS_GraphPropagation_Prerequisites_AndMemoryBridge(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "learning.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ws, err := st.CreateWorkspace(ctx, "Distributed Systems")
	if err != nil {
		t.Fatal(err)
	}

	// Create prerequisite note (B-Tree) and dependent note (WAL Checkpointing) that links to B-Tree.
	prereqDoc := docV2FromBlocks(t,
		domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "p1"}, Content: []domain.DocNode{{Type: "text", Text: "B-Tree Pages"}}},
		domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "p2"}, Content: []domain.DocNode{{Type: "text", Text: "SQLite stores tables and indexes in fixed-size B-Tree pages."}}},
	)
	prereqNote, err := st.CreateNote(ctx, domain.CreateNoteRequest{Document: prereqDoc})
	if err != nil {
		t.Fatal(err)
	}

	depDoc := docV2FromBlocks(t,
		domain.DocNode{Type: "heading", Attrs: map[string]any{"level": 1, "blockId": "d1"}, Content: []domain.DocNode{{Type: "text", Text: "WAL Checkpointing"}}},
		domain.DocNode{Type: "paragraph", Attrs: map[string]any{"blockId": "d2"}, Content: []domain.DocNode{
			{Type: "text", Text: "WAL checkpoints flush frames back into "},
			{Type: "text", Text: "B-Tree Pages", Marks: []domain.DocMark{{Type: "link", Attrs: map[string]any{"href": "/cards/" + prereqNote.ID}}}},
		}},
	)
	depNote, err := st.CreateNote(ctx, domain.CreateNoteRequest{Document: depDoc})
	if err != nil {
		t.Fatal(err)
	}
	placeNoteOnWorkspace(t, st, ws.ID, prereqNote.ID, "el_prereq")
	placeNoteOnWorkspace(t, st, ws.ID, depNote.ID, "el_dep")

	// Create learning items for both cards.
	prereqItem, err := st.CreateLearningItem(ctx, domain.CreateLearningItemRequest{
		WorkspaceID:  ws.ID,
		NoteID:       prereqNote.ID,
		ConceptTitle: "B-Tree Pages",
		PromptText:   "How does SQLite organize database pages?",
		ItemKind:     domain.LearningItemKindRecall,
	})
	if err != nil {
		t.Fatal(err)
	}
	depItem, err := st.CreateLearningItem(ctx, domain.CreateLearningItemRequest{
		WorkspaceID:  ws.ID,
		NoteID:       depNote.ID,
		ConceptTitle: "WAL Checkpointing",
		PromptText:   "What happens during a WAL checkpoint?",
		ItemKind:     domain.LearningItemKindFeynman,
	})
	if err != nil {
		t.Fatal(err)
	}

	// First rate dependent item as Easy so its due date is far in the future (> 2 days).
	easyRes, err := st.SubmitLearningReview(ctx, depItem.ID, domain.SubmitLearningReviewRequest{
		Rating: domain.LearningRatingEasy,
	})
	if err != nil {
		t.Fatal(err)
	}
	if easyRes.Item.ScheduledDays < 5 {
		t.Fatalf("expected Easy rating to push dependent item far out, got %.2f days", easyRes.Item.ScheduledDays)
	}

	// Now fail the prerequisite item (Again + conceptual_gap):
	//  - Must propagate urgency to dependent item (pulling due_at <= 24h)
	//  - Must asynchronously record an episodic memory lapse.
	lapseRes, err := st.SubmitLearningReview(ctx, prereqItem.ID, domain.SubmitLearningReviewRequest{
		Rating:            domain.LearningRatingAgain,
		ErrorKind:         domain.LearningErrorConceptualGap,
		AIFeedbackSummary: "Confused B-Tree pages with append-only WAL frames",
	})
	if err != nil {
		t.Fatal(err)
	}
	if lapseRes.PropagatedDependents != 1 {
		t.Fatalf("expected graph-aware propagation to pull forward 1 dependent item, got %d", lapseRes.PropagatedDependents)
	}

	// Verify dependent item's due date was pulled forward within ~25h.
	itemsAfter, _, err := st.ListLearningItems(ctx, domain.ListLearningItemsFilter{NoteID: depNote.ID})
	if err != nil || len(itemsAfter) != 1 {
		t.Fatalf("failed to reload dependent item: %v", err)
	}
	pulledDue, err := time.Parse(time.RFC3339Nano, itemsAfter[0].DueAt)
	if err != nil {
		t.Fatal(err)
	}
	if time.Until(pulledDue) > 25*time.Hour {
		t.Fatalf("expected dependent due_at pulled within 24h, got %s", pulledDue)
	}

	// Now fail the dependent item (Again) and verify linked prerequisite B-Tree Pages is recommended!
	depLapse, err := st.SubmitLearningReview(ctx, depItem.ID, domain.SubmitLearningReviewRequest{
		Rating:    domain.LearningRatingAgain,
		ErrorKind: domain.LearningErrorConceptualGap,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(depLapse.RecommendedPrereqs) == 0 || depLapse.RecommendedPrereqs[0].NoteID != prereqNote.ID {
		t.Fatalf("expected linked prerequisite %s on Again, got %+v", prereqNote.ID, depLapse.RecommendedPrereqs)
	}

	// Verify BuildLearningContextForScope captures weak concepts, recent errors, and prerequisite hints.
	lc, err := st.BuildLearningContextForScope(ctx, domain.RetrievalScope{
		Mode:        domain.ScopeWhiteboard,
		WorkspaceID: ws.ID,
	})
	if err != nil || lc == nil {
		t.Fatalf("expected non-nil learning context, got err=%v lc=%+v", err, lc)
	}
	if lc.Stats.Total != 2 || lc.Stats.Weak == 0 || len(lc.RecentErrors) == 0 || len(lc.PrerequisiteHints) == 0 {
		t.Fatalf("expected populated mastery stats, recent errors, and prereq hints, got %+v", lc)
	}

	// Flush async memory worker and confirm episodic lapse memory was bridged.
	if err := st.FlushMemoryWorker(ctx); err != nil {
		t.Fatal(err)
	}
	epMems, err := st.ListAIMemories(ctx, domain.ListAIMemoriesFilter{
		Tier:      domain.AIMemoryTierEpisodic,
		ScopeKind: domain.AIMemoryScopeWorkspace,
		ScopeID:   ws.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	foundLapseMem := false
	for _, m := range epMems {
		if strings.Contains(m.Content, "B-Tree Pages") {
			foundLapseMem = true
		}
	}
	if !foundLapseMem {
		t.Fatalf("expected episodic lapse memory bridged for B-Tree Pages, got %+v", epMems)
	}
}
