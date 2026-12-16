package store

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func TestSourceTextIsSearchableWhileItMatchesTheAssetBytes(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "source-text.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	ws, err := st.CreateWorkspace(ctx, "Research")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutAsset(ctx, domain.StoredAsset{ID: "idx-pdf", WorkspaceID: ws.ID, MimeType: "application/pdf", Data: []byte("%PDF-1.7\nv1\n")}); err != nil {
		t.Fatal(err)
	}
	src, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Paper\n[paper.pdf](/api/workspaces/" + ws.ID + "/assets/idx-pdf)"),
	})
	if err != nil {
		t.Fatal(err)
	}

	status, err := st.GetNoteSourceText(ctx, src.ID)
	if err != nil || status.Indexed || status.Current {
		t.Fatalf("fresh status = %+v err=%v", status, err)
	}
	// Warm the index first so the put must invalidate it.
	if _, err := st.Search(ctx, "Paper"); err != nil {
		t.Fatal(err)
	}

	if _, err := st.PutNoteSourceText(ctx, src.ID, domain.PutSourceTextRequest{AssetID: "idx-pdf", PageCount: 3, Text: "Appendix on quokka migration"}); err != nil {
		t.Fatal(err)
	}
	hits, err := st.Search(ctx, "quokka")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, hits, src.ID, true)
	status, err = st.GetNoteSourceText(ctx, src.ID)
	if err != nil || !status.Indexed || !status.Current || status.PageCount != 3 {
		t.Fatalf("indexed status = %+v err=%v", status, err)
	}

	// New bytes under the same asset id retire the old text from search and mark it stale.
	if _, err := st.PutAsset(ctx, domain.StoredAsset{ID: "idx-pdf", WorkspaceID: ws.ID, MimeType: "application/pdf", Data: []byte("%PDF-1.7\nv2\n")}); err != nil {
		t.Fatal(err)
	}
	hits, err = st.Search(ctx, "quokka")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, hits, src.ID, false)
	status, err = st.GetNoteSourceText(ctx, src.ID)
	if err != nil || !status.Indexed || status.Current {
		t.Fatalf("stale status = %+v err=%v", status, err)
	}

	// Re-extraction from the new bytes brings it back.
	if _, err := st.PutNoteSourceText(ctx, src.ID, domain.PutSourceTextRequest{AssetID: "idx-pdf", PageCount: 3, Text: "Appendix on quokka migration"}); err != nil {
		t.Fatal(err)
	}
	hits, err = st.Search(ctx, "quokka")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, hits, src.ID, true)
}

func TestSourceTextSurvivesBackupRestoreIntoAnotherLibrary(t *testing.T) {
	ctx := context.Background()
	from, err := Open(ctx, filepath.Join(t.TempDir(), "from.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer from.Close()
	ws, err := from.CreateWorkspace(ctx, "Research")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := from.PutAsset(ctx, domain.StoredAsset{ID: "bk-pdf", WorkspaceID: ws.ID, MimeType: "application/pdf", Data: []byte("%PDF-1.7\nbackup\n")}); err != nil {
		t.Fatal(err)
	}
	src, err := from.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Paper\n[paper.pdf](/api/workspaces/" + ws.ID + "/assets/bk-pdf)"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := from.PutNoteSourceText(ctx, src.ID, domain.PutSourceTextRequest{AssetID: "bk-pdf", PageCount: 2, Text: "Field notes on axolotl gills"}); err != nil {
		t.Fatal(err)
	}
	raw, err := from.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}

	to, err := Open(ctx, filepath.Join(t.TempDir(), "to.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer to.Close()
	if err := to.RestoreBackupArchive(ctx, raw); err != nil {
		t.Fatal(err)
	}
	hits, err := to.Search(ctx, "axolotl")
	if err != nil {
		t.Fatal(err)
	}
	assertSearchHasNote(t, hits, src.ID, true)
	status, err := to.GetNoteSourceText(ctx, src.ID)
	if err != nil || !status.Indexed || !status.Current || status.PageCount != 2 || status.AssetID != "bk-pdf" {
		t.Fatalf("restored status = %+v err=%v", status, err)
	}

	// Restoring an archive without source text clears the projection instead of keeping stale rows.
	empty, err := Open(ctx, filepath.Join(t.TempDir(), "empty.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer empty.Close()
	emptyRaw, err := empty.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := to.RestoreBackupArchive(ctx, emptyRaw); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := to.db.ReadPool().QueryRowContext(ctx, `SELECT COUNT(*) FROM note_source_texts`).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 0 {
		t.Fatalf("note_source_texts rows after empty restore = %d", left)
	}
}

func TestPutNoteSourceTextRejectsForeignAssetsOversizeAndTrashedNotes(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "source-text-guard.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	ws, err := st.CreateWorkspace(ctx, "Research")
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"own-pdf", "other-pdf"} {
		if _, err := st.PutAsset(ctx, domain.StoredAsset{ID: id, WorkspaceID: ws.ID, MimeType: "application/pdf", Data: []byte("%PDF-1.7\n" + id)}); err != nil {
			t.Fatal(err)
		}
	}
	src, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("[own.pdf](/api/workspaces/" + ws.ID + "/assets/own-pdf)"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutNoteSourceText(ctx, src.ID, domain.PutSourceTextRequest{AssetID: "other-pdf", Text: "x"}); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("foreign asset err = %v, want ErrNoteInvalid", err)
	}
	if _, err := st.PutNoteSourceText(ctx, src.ID, domain.PutSourceTextRequest{AssetID: "missing", Text: "x"}); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("missing asset err = %v, want ErrNoteInvalid", err)
	}
	if _, err := st.PutNoteSourceText(ctx, src.ID, domain.PutSourceTextRequest{AssetID: "own-pdf", Text: strings.Repeat("a", domain.MaxSourceTextBytes+1)}); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("oversize err = %v, want ErrNoteInvalid", err)
	}
	// A file without a text layer is still recorded so the client does not re-extract it forever.
	if got, err := st.PutNoteSourceText(ctx, src.ID, domain.PutSourceTextRequest{AssetID: "own-pdf", PageCount: 2, Text: ""}); err != nil || !got.Indexed {
		t.Fatalf("empty text = %+v err=%v", got, err)
	}
	if err := st.TrashNote(ctx, src.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutNoteSourceText(ctx, src.ID, domain.PutSourceTextRequest{AssetID: "own-pdf", Text: "x"}); !errors.Is(err, domain.ErrNoteTrashed) {
		t.Fatalf("trashed err = %v, want ErrNoteTrashed", err)
	}
}
