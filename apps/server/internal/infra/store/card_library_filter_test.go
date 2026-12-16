package store

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func TestListNotesFiltersByPropertyAndDate(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "filter.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	create := func(text string) domain.Note {
		t.Helper()
		n, err := s.CreateNote(ctx, domain.CreateNoteRequest{Document: mdDoc(text)})
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	open, done, untagged := create("# Open card"), create("# Done card"), create("# Untagged card")

	tag, err := s.CreateTag(ctx, "Project")
	if err != nil {
		t.Fatal(err)
	}
	status, err := s.CreateTagProperty(ctx, tag.ID, domain.CreateTagPropertyRequest{
		Name:    "Status",
		Kind:    "select",
		Options: []domain.TagPropertyOption{{ID: "opt-open", Label: "Open"}, {ID: "opt-done", Label: "Done"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range []domain.Note{open, done, untagged} {
		if err := s.AssignNoteTag(ctx, n.ID, tag.ID); err != nil {
			t.Fatal(err)
		}
	}
	set := func(noteID, value string) {
		t.Helper()
		if _, err := s.PutCardPropertyValue(ctx, noteID, status.ID, json.RawMessage(`"`+value+`"`)); err != nil {
			t.Fatal(err)
		}
	}
	set(open.ID, "opt-open")
	set(done.ID, "opt-done")
	set(untagged.ID, "opt-open")
	// A value stops counting once its Card no longer carries the property's Tag.
	if err := s.RemoveNoteTag(ctx, untagged.ID, tag.ID); err != nil {
		t.Fatal(err)
	}

	list := func(raw string) []string {
		t.Helper()
		filter, err := domain.ParseTagFilterGroup(raw)
		if err != nil {
			t.Fatal(err)
		}
		res, err := s.ListNotes(ctx, domain.NoteListQuery{Sort: "title", Filter: filter})
		if err != nil {
			t.Fatal(err)
		}
		ids := make([]string, len(res.Notes))
		for i, n := range res.Notes {
			ids[i] = n.ID
		}
		if res.Total != len(ids) {
			t.Fatalf("total = %d, want %d", res.Total, len(ids))
		}
		return ids
	}
	assertIDs := func(name string, got []string, want ...string) {
		t.Helper()
		if len(got) != len(want) {
			t.Fatalf("%s = %v, want %v", name, got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("%s = %v, want %v", name, got, want)
			}
		}
	}

	assertIDs("status is open", list(`{"rules":[{"field":"`+status.ID+`","operator":"is","value":"opt-open"}]}`), open.ID)
	assertIDs("status is empty", list(`{"rules":[{"field":"`+status.ID+`","operator":"is_empty"}]}`), untagged.ID)

	today := time.Now().UTC().Format(time.DateOnly)
	assertIDs("created today", list(`{"rules":[{"field":"created_at","operator":"is","value":"`+today+`"}]}`), done.ID, open.ID, untagged.ID)
	assertIDs("created before 2000", list(`{"rules":[{"field":"created_at","operator":"lt","value":"2000-01-01"}]}`))
	assertIDs(
		"open or title has Done",
		list(`{"conjunction":"or","rules":[{"field":"`+status.ID+`","operator":"is","value":"opt-open"},{"field":"title","operator":"contains","value":"done"}]}`),
		done.ID, open.ID,
	)
}
