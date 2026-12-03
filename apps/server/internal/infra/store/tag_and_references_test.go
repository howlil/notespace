package store

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func placeTestNote(t *testing.T, s *Store, workspaceID, noteID, instanceID, elementID, text string, canvasVersion int) domain.CreateNoteInstanceResult {
	t.Helper()
	scene := json.RawMessage(`{"elements":[{"id":"` + elementID + `","x":40,"y":64,"width":320,"height":180,"customData":{"notespaceNote":{"noteId":"` + noteID + `","instanceId":"` + instanceID + `","compact":false}}}],"appState":{},"files":{}}`)
	res, err := s.CreateNoteInstance(context.Background(), workspaceID, domain.CreateNoteInstanceRequest{
		ClientRequestID:       "req-" + instanceID,
		ClientNoteID:          noteID,
		ClientInstanceID:      instanceID,
		ElementID:             elementID,
		ExpectedCanvasVersion: canvasVersion,
		Document:              mdDoc(text),
		Canvas:                domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: scene},
		X:                     40,
		Y:                     64,
		Width:                 320,
		Height:                180,
	})
	if err != nil {
		t.Fatalf("CreateNoteInstance(%s): %v", noteID, err)
	}
	return res
}

func TestTagsCRUDAndBatchFiltering(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "tags.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	ws, err := s.CreateWorkspace(ctx, "Board")
	if err != nil {
		t.Fatal(err)
	}
	n1 := placeTestNote(t, s, ws.ID, "note-1", "inst-1", "el-1", "# Note One", ws.CanvasVersion)
	n2 := placeTestNote(t, s, ws.ID, "note-2", "inst-2", "el-2", "# Note Two", n1.Canvas.Version)

	t1, err := s.CreateTag(ctx, "Design")
	if err != nil {
		t.Fatal(err)
	}
	t1Dup, err := s.CreateTag(ctx, "  design ")
	if err != nil {
		t.Fatal(err)
	}
	if t1Dup.ID != t1.ID {
		t.Fatalf("idempotent CreateTag returned %q, want %q", t1Dup.ID, t1.ID)
	}
	t2, err := s.CreateTag(ctx, "Backend")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := s.RenameTag(ctx, t2.ID, "design"); !errors.Is(err, domain.ErrTagConflict) {
		t.Fatalf("RenameTag conflict = %v, want ErrTagConflict", err)
	}
	renamed, err := s.RenameTag(ctx, t2.ID, "Server")
	if err != nil || renamed.Name != "Server" || renamed.NormalizedKey != "server" {
		t.Fatalf("RenameTag = %+v, err=%v", renamed, err)
	}

	if err := s.BatchUpdateNoteTags(ctx, domain.BatchNoteTagsRequest{
		NoteIDs:   []string{n1.Note.ID, n2.Note.ID, n1.Note.ID},
		AddTagIDs: []string{t1.ID},
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.AssignNoteTag(ctx, n2.Note.ID, t2.ID); err != nil {
		t.Fatal(err)
	}

	bothTags, err := s.ListNotes(ctx, domain.NoteListQuery{TagIDs: []string{t1.ID, t2.ID}})
	if err != nil {
		t.Fatal(err)
	}
	if bothTags.Total != 1 || bothTags.Notes[0].ID != n2.Note.ID || len(bothTags.Notes[0].Tags) != 2 {
		t.Fatalf("AND tag filter = %+v", bothTags)
	}

	if err := s.RemoveNoteTag(ctx, n2.Note.ID, t1.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteTag(ctx, t2.ID); err != nil {
		t.Fatal(err)
	}

	// Notes must survive tag deletion.
	afterDelete, err := s.GetNote(ctx, n2.Note.ID)
	if err != nil || afterDelete.ID != n2.Note.ID {
		t.Fatalf("GetNote after tag delete = %+v, err=%v", afterDelete, err)
	}
}

func TestNoteReferencesBacklinksOutgoingAndRelatedRanking(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "refs.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	root, err := s.CreateWorkspace(ctx, "Root Board")
	if err != nil {
		t.Fatal(err)
	}
	sub, err := s.CreateWorkspace(ctx, "Sub Board", &root.ID)
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.CreateWorkspace(ctx, "Other Board")
	if err != nil {
		t.Fatal(err)
	}

	// Selected note on root, references missing-note and note-backlink.
	sel := placeTestNote(t, s, root.ID, "note-selected", "inst-sel", "el-sel",
		"# Selected\n\nLinks [back](/workspaces/"+other.ID+"?noteId=note-backlink) and [missing](/workspaces/"+other.ID+"?noteId=missing-note).",
		root.CanvasVersion)
	// Note on root (Tier 2: On this workspace)
	onBoard := placeTestNote(t, s, root.ID, "note-on-board", "inst-board", "el-board",
		"# On Board\n\nTouches [linked](/workspaces/"+other.ID+"?noteId=note-linked-board).",
		sel.Canvas.Version)
	// Note on other referencing selected (Tier 1: References selected)
	refSel := placeTestNote(t, s, other.ID, "note-ref-sel", "inst-refsel", "el-refsel",
		"# Ref Selected\n\nSee [sel](/workspaces/"+root.ID+"?noteId=note-selected) for context.",
		other.CanvasVersion)
	// Note on other referenced by selected (Tier 1: Backlink)
	backlinkNote := placeTestNote(t, s, other.ID, "note-backlink", "inst-back", "el-back",
		"# Backlink Target",
		refSel.Canvas.Version)
	// Note on other linked from onBoard (Tier 3: Linked to board)
	linkedBoard := placeTestNote(t, s, other.ID, "note-linked-board", "inst-lb", "el-lb",
		"# Linked To Board",
		backlinkNote.Canvas.Version)
	// Note on sub (Tier 4: Subtopic)
	subNote := placeTestNote(t, s, sub.ID, "note-subtopic", "inst-sub", "el-sub",
		"# Subtopic Note",
		sub.CanvasVersion)
	// Note on other sharing tag with selected (Tier 5: Shared tag)
	sharedTagNote := placeTestNote(t, s, other.ID, "note-shared-tag", "inst-st", "el-st",
		"# Shared Tag Note",
		linkedBoard.Canvas.Version)
	// Unrelated note on other
	_ = placeTestNote(t, s, other.ID, "note-unrelated", "inst-unrel", "el-unrel",
		"# Unrelated",
		sharedTagNote.Canvas.Version)

	tag, err := s.CreateTag(ctx, "Topic")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.BatchUpdateNoteTags(ctx, domain.BatchNoteTagsRequest{
		NoteIDs:   []string{sel.Note.ID, sharedTagNote.Note.ID},
		AddTagIDs: []string{tag.ID},
	}); err != nil {
		t.Fatal(err)
	}

	info, err := s.GetNoteInfo(ctx, sel.Note.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(info.Tags) != 1 || info.Tags[0].ID != tag.ID {
		t.Fatalf("GetNoteInfo tags = %+v", info.Tags)
	}
	if len(info.Backlinks) != 1 || info.Backlinks[0].NoteID != refSel.Note.ID || info.Backlinks[0].Excerpt == "" {
		t.Fatalf("GetNoteInfo backlinks = %+v", info.Backlinks)
	}
	if len(info.Outgoing) != 2 {
		t.Fatalf("GetNoteInfo outgoing = %+v, want 2", info.Outgoing)
	}
	if info.Outgoing[0].NoteID != "note-backlink" || info.Outgoing[0].Unresolved || info.Outgoing[0].Label != "Backlink Target" {
		t.Fatalf("outgoing[0] = %+v", info.Outgoing[0])
	}
	if info.Outgoing[1].NoteID != "missing-note" || !info.Outgoing[1].Unresolved {
		t.Fatalf("outgoing[1] = %+v", info.Outgoing[1])
	}

	related, err := s.ListNotes(ctx, domain.NoteListQuery{
		Scope:          "related",
		WorkspaceID:    root.ID,
		SelectedNoteID: sel.Note.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	gotOrder := make([]string, 0, len(related.Notes))
	gotReasons := make(map[string]string, len(related.Notes))
	for _, n := range related.Notes {
		gotOrder = append(gotOrder, n.ID)
		gotReasons[n.ID] = n.RelatedReason
	}
	// Tier 1 (ref-sel, backlink) -> Tier 2 (on-board) -> Tier 3 (linked-board) -> Tier 4 (subtopic) -> Tier 5 (shared-tag)
	if len(gotOrder) != 6 {
		t.Fatalf("related count = %d (%v), want 6", len(gotOrder), gotOrder)
	}
	if gotReasons[refSel.Note.ID] != "References selected" ||
		gotReasons[backlinkNote.Note.ID] != "Backlink" ||
		gotReasons[onBoard.Note.ID] != "On this workspace" ||
		gotReasons[linkedBoard.Note.ID] != "Linked to board" ||
		gotReasons[subNote.Note.ID] != "Subtopic" ||
		gotReasons[sharedTagNote.Note.ID] != "Shared tag" {
		t.Fatalf("related reasons = %+v", gotReasons)
	}
	// Verify tier ordering: Tier 1s before Tier 2 before Tier 3 before Tier 4 before Tier 5.
	pos := map[string]int{}
	for i, id := range gotOrder {
		pos[id] = i
	}
	if pos[onBoard.Note.ID] < 2 || pos[linkedBoard.Note.ID] <= pos[onBoard.Note.ID] ||
		pos[subNote.Note.ID] <= pos[linkedBoard.Note.ID] || pos[sharedTagNote.Note.ID] <= pos[subNote.Note.ID] {
		t.Fatalf("unexpected tier order: %v", gotOrder)
	}

	// Backup roundtrip preserves tags, note_tags, and rebuilds note_references.
	archiveBytes, err := s.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}
	s2, err := Open(ctx, filepath.Join(t.TempDir(), "restored.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	if err := s2.RestoreBackupArchive(ctx, archiveBytes); err != nil {
		t.Fatal(err)
	}
	restoredInfo, err := s2.GetNoteInfo(ctx, sel.Note.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(restoredInfo.Tags) != 1 || len(restoredInfo.Backlinks) != 1 || len(restoredInfo.Outgoing) != 2 {
		t.Fatalf("restored GetNoteInfo = %+v", restoredInfo)
	}
}

func TestDefaultTagViewCanBeUpdatedWithout404(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "tag-default-view.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	tag, err := s.CreateTag(ctx, "Research")
	if err != nil {
		t.Fatal(err)
	}
	db, err := s.GetTagDatabase(ctx, tag.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(db.Views) != 1 || db.Views[0].ID != "default-"+tag.ID {
		t.Fatalf("initial views = %+v", db.Views)
	}
	newName := "Filtered Table"
	filter := json.RawMessage(`{"conjunction":"and","rules":[{"field":"title","op":"contains","value":"paper"}]}`)
	updated, err := s.UpdateTagView(ctx, tag.ID, db.Views[0].ID, domain.UpdateTagViewRequest{
		Name:   &newName,
		Filter: &filter,
	})
	if err != nil {
		t.Fatalf("UpdateTagView on default view failed: %v", err)
	}
	if updated.Name != newName || string(updated.Filter) != string(filter) {
		t.Fatalf("updated default view = %+v", updated)
	}
}

func TestTagHierarchyFilterSortBeforePaginationValidationAndBatchValues(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "tag-hierarchy-db.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	root, err := s.CreateTag(ctx, "Engineering")
	if err != nil {
		t.Fatal(err)
	}
	child, err := s.CreateTag(ctx, "Backend", &root.ID)
	if err != nil {
		t.Fatal(err)
	}
	grandchild, err := s.CreateTag(ctx, "Storage", &child.ID)
	if err != nil {
		t.Fatal(err)
	}
	if child.ParentID == nil || *child.ParentID != root.ID {
		t.Fatalf("child parent = %v, want %s", child.ParentID, root.ID)
	}

	// Self-parenting and ancestor cycles must be rejected with ErrTagCycle.
	if _, err := s.UpdateTag(ctx, root.ID, domain.UpdateTagRequest{
		ParentID: domain.OptionalString{Set: true, Value: &root.ID},
	}); !errors.Is(err, domain.ErrTagCycle) {
		t.Fatalf("self-parent error = %v, want ErrTagCycle", err)
	}
	if _, err := s.UpdateTag(ctx, root.ID, domain.UpdateTagRequest{
		ParentID: domain.OptionalString{Set: true, Value: &grandchild.ID},
	}); !errors.Is(err, domain.ErrTagCycle) {
		t.Fatalf("ancestor cycle error = %v, want ErrTagCycle", err)
	}

	n1, err := s.CreateNote(ctx, domain.CreateNoteRequest{Document: mdDoc("# Card C")})
	if err != nil {
		t.Fatal(err)
	}
	n2, err := s.CreateNote(ctx, domain.CreateNoteRequest{Document: mdDoc("# Card A")})
	if err != nil {
		t.Fatal(err)
	}
	n3, err := s.CreateNote(ctx, domain.CreateNoteRequest{Document: mdDoc("# Card B")})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.AssignNoteTag(ctx, n1.ID, root.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.AssignNoteTag(ctx, n2.ID, child.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.AssignNoteTag(ctx, n3.ID, grandchild.ID); err != nil {
		t.Fatal(err)
	}

	// Without includeDescendants: only n1. With includeDescendants: all 3.
	directDB, err := s.GetTagDatabaseWithQuery(ctx, root.ID, domain.TagDatabaseQuery{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if directDB.TotalCards != 1 || directDB.Cards[0].ID != n1.ID {
		t.Fatalf("direct cards = %+v, want only n1", directDB.Cards)
	}

	scoreProp, err := s.CreateTagProperty(ctx, root.ID, domain.CreateTagPropertyRequest{
		Name: "Score",
		Kind: "number",
	})
	if err != nil {
		t.Fatal(err)
	}
	// Strict validation rejects string for number property.
	if _, err := s.PutCardPropertyValue(ctx, n1.ID, scoreProp.ID, json.RawMessage(`"not-a-number"`)); err == nil {
		t.Fatal("expected number property to reject string value")
	}

	// Batch set Score=10 on n1 and n3, and Score=5 on n2.
	if err := s.BatchPutCardPropertyValues(ctx, root.ID, domain.BatchTagPropertyValuesRequest{
		NoteIDs:    []string{n1.ID, n3.ID},
		PropertyID: scoreProp.ID,
		Value:      json.RawMessage(`10`),
	}); err != nil {
		t.Fatalf("BatchPutCardPropertyValues: %v", err)
	}
	if _, err := s.PutCardPropertyValue(ctx, n2.ID, scoreProp.ID, json.RawMessage(`5`)); err != nil {
		t.Fatal(err)
	}

	// Filter Score > 4, sort by Score DESC then title ASC, paginate limit=2 offset=0.
	// Full sorted order: [Card B (10), Card C (10), Card A (5)].
	// Page 1 (limit=2, offset=0) -> [Card B, Card C], totalCards=3, hasMore=true.
	filter, err := domain.ParseTagFilterGroup(`{"conjunction":"and","rules":[{"field":"` + scoreProp.ID + `","operator":"gt","value":"4"}]}`)
	if err != nil {
		t.Fatal(err)
	}
	sortRules, err := domain.ParseTagSortRules(`[{"field":"` + scoreProp.ID + `","direction":"desc"},{"field":"title","direction":"asc"}]`)
	if err != nil {
		t.Fatal(err)
	}
	page1, err := s.GetTagDatabaseWithQuery(ctx, root.ID, domain.TagDatabaseQuery{
		IncludeDescendants: true,
		Filter:             filter,
		Sort:               sortRules,
		Offset:             0,
		Limit:              2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if page1.TotalCards != 3 || !page1.HasMore || len(page1.Cards) != 2 || page1.Cards[0].ID != n3.ID || page1.Cards[1].ID != n1.ID {
		t.Fatalf("page1 = total=%d hasMore=%v cards=%+v; want [n3, n1]", page1.TotalCards, page1.HasMore, page1.Cards)
	}
	page2, err := s.GetTagDatabaseWithQuery(ctx, root.ID, domain.TagDatabaseQuery{
		IncludeDescendants: true,
		Filter:             filter,
		Sort:               sortRules,
		Offset:             2,
		Limit:              2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if page2.TotalCards != 3 || page2.HasMore || len(page2.Cards) != 1 || page2.Cards[0].ID != n2.ID {
		t.Fatalf("page2 = total=%d hasMore=%v cards=%+v; want [n2]", page2.TotalCards, page2.HasMore, page2.Cards)
	}
}
