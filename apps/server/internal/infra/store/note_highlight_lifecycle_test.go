package store

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

// Deletion boundaries for the Source -> Highlight -> annotation chain:
// removing a highlight never touches the source bytes, and a highlight card
// keeps its excerpt + annotation after its source is permanently gone.
func TestHighlightDeletionBoundariesAndSourceLoss(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "highlight-lifecycle.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ws, err := st.CreateWorkspace(ctx, "Research")
	if err != nil {
		t.Fatal(err)
	}
	pdfBytes := []byte("%PDF-1.7\n% fixture\n")
	if _, err := st.PutAsset(ctx, domain.StoredAsset{ID: "paper-pdf", WorkspaceID: ws.ID, MimeType: "application/pdf", Data: pdfBytes}); err != nil {
		t.Fatalf("PutAsset pdf: %v", err)
	}
	source, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Paper\n[paper.pdf](/api/workspaces/" + ws.ID + "/assets/paper-pdf)"),
	})
	if err != nil {
		t.Fatalf("CreateNote source: %v", err)
	}
	created, err := st.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{
		Kind:       "text",
		Page:       2,
		Rects:      []domain.NoteHighlightRect{{X: 0.1, Y: 0.2, Width: 0.5, Height: 0.04}},
		Quote:      "Kept excerpt",
		Annotation: "Kept commentary",
	})
	if err != nil {
		t.Fatalf("CreateNoteHighlight: %v", err)
	}

	// Excerpt and commentary are separate paragraph blocks (not merged and not a redundant blockquote).
	doc := string(created.Note.Document)
	if strings.Contains(doc, `"type":"blockquote"`) || !strings.Contains(doc, `"text":"Kept excerpt"`) || !strings.Contains(doc, `"text":"Kept commentary"`) || strings.Index(doc, "Kept excerpt") > strings.Index(doc, "Kept commentary") {
		t.Fatalf("excerpt must be a plain paragraph preceding commentary: %s", doc)
	}

	// Deleting the highlight never touches the original bytes or the source card.
	if err := st.DeleteNoteHighlight(ctx, source.ID, created.Highlight.ID); err != nil {
		t.Fatalf("DeleteNoteHighlight: %v", err)
	}
	got, err := st.GetAsset(ctx, ws.ID, "paper-pdf")
	if err != nil || string(got.Data) != string(pdfBytes) {
		t.Fatalf("pdf bytes changed after highlight delete: %+v err=%v", got, err)
	}
	if _, err := st.GetNote(ctx, source.ID); err != nil {
		t.Fatalf("source note lost after highlight delete: %v", err)
	}

	// Second highlight: source permanently deleted -> highlight card survives
	// (excerpt + annotation), but the source asset is reclaimed once unreferenced.
	second, err := st.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{
		Kind: "text", Page: 1, Quote: "Orphan excerpt", Annotation: "Orphan commentary",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := st.TrashNote(ctx, source.ID); err != nil {
		t.Fatal(err)
	}
	// Trashed source: highlight stays in the library, flagged restorable.
	trashedView, err := st.ListHighlightsOverview(ctx, "")
	if err != nil || len(trashedView.Highlights) != 1 || trashedView.Highlights[0].SourceState != "trashed" ||
		len(trashedView.Sources) != 1 || trashedView.Sources[0].State != "trashed" {
		t.Fatalf("trashed-source overview = %+v err=%v", trashedView, err)
	}
	if err := st.DeleteTrashedNote(ctx, source.ID); err != nil {
		t.Fatal(err)
	}
	// Permanently deleted source: the card is listed as an unavailable-source highlight.
	missingView, err := st.ListHighlightsOverview(ctx, "")
	if err != nil || len(missingView.Highlights) != 1 {
		t.Fatalf("missing-source overview = %+v err=%v", missingView, err)
	}
	orphan := missingView.Highlights[0]
	if orphan.SourceState != "missing" || orphan.HighlightNoteID != second.Note.ID || orphan.SourceNoteID != "" ||
		len(missingView.Sources) != 1 || missingView.Sources[0].State != "missing" || missingView.Sources[0].HighlightCount != 1 {
		t.Fatalf("orphan entry = %+v sources=%+v", orphan, missingView.Sources)
	}
	card, err := st.GetNote(ctx, second.Note.ID)
	if err != nil {
		t.Fatalf("highlight card must outlive its source: %v", err)
	}
	if !strings.Contains(string(card.Document), "Orphan excerpt") || !strings.Contains(string(card.Document), "Orphan commentary") {
		t.Fatalf("highlight card lost excerpt/annotation: %s", card.Document)
	}
	if _, err := st.GetAsset(ctx, ws.ID, "paper-pdf"); !errors.Is(err, domain.ErrAssetNotFound) {
		t.Fatalf("unreferenced pdf asset should be reclaimed, err=%v", err)
	}
}

// A highlight pins the source revision (asset sha256) and bounded quote context
// at creation; later asset byte changes never rewrite the stored anchor.
func TestHighlightAnchorPinsSourceRevision(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "highlight-anchor.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	ws, err := st.CreateWorkspace(ctx, "Research")
	if err != nil {
		t.Fatal(err)
	}
	stored, err := st.PutAsset(ctx, domain.StoredAsset{ID: "rev-pdf", WorkspaceID: ws.ID, MimeType: "application/pdf", Data: []byte("%PDF-1.7\nrev one\n")})
	if err != nil {
		t.Fatal(err)
	}
	source, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Paper\n[paper.pdf](/api/workspaces/" + ws.ID + "/assets/rev-pdf)"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if stored.BlobSHA256 == "" {
		t.Fatal("pdf asset must carry a blob sha256")
	}

	created, err := st.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{
		Kind: "text", Page: 1, Quote: "claim", QuotePrefix: "the main ", QuoteSuffix: " holds",
		SourceAssetID: "rev-pdf",
	})
	if err != nil {
		t.Fatal(err)
	}
	h := created.Highlight
	if h.SourceAssetID != "rev-pdf" || h.SourceSHA256 != stored.BlobSHA256 || h.QuotePrefix != "the main " || h.QuoteSuffix != " holds" {
		t.Fatalf("anchor not pinned: %+v", h)
	}

	// Replacing the bytes under the same asset id must not touch the stored revision.
	if _, err := st.PutAsset(ctx, domain.StoredAsset{ID: "rev-pdf", WorkspaceID: ws.ID, MimeType: "application/pdf", Data: []byte("%PDF-1.7\nrev two\n")}); err != nil {
		t.Fatal(err)
	}
	list, err := st.ListNoteHighlights(ctx, source.ID)
	if err != nil || len(list) != 1 {
		t.Fatalf("list = %+v err=%v", list, err)
	}
	if list[0].SourceSHA256 != stored.BlobSHA256 {
		t.Fatalf("source revision rewritten: %q != %q", list[0].SourceSHA256, stored.BlobSHA256)
	}
	if h.SourceRevision != "current" || list[0].SourceRevision != "changed" {
		t.Fatalf("revision state = %q then %q, want current then changed", h.SourceRevision, list[0].SourceRevision)
	}
	current, err := st.GetAsset(ctx, ws.ID, "rev-pdf")
	if err != nil || current.BlobSHA256 == stored.BlobSHA256 {
		t.Fatalf("asset revision should differ after replace: %+v err=%v", current, err)
	}

	// Unknown asset keeps the highlight revision-less; oversized context is rejected.
	loose, err := st.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{Kind: "text", Quote: "x", SourceAssetID: "missing"})
	if err != nil || loose.Highlight.SourceAssetID != "" || loose.Highlight.SourceSHA256 != "" {
		t.Fatalf("unknown asset should leave anchor revision-less: %+v err=%v", loose.Highlight, err)
	}
	if _, err := st.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{Kind: "text", QuotePrefix: strings.Repeat("a", domain.MaxHighlightAnchorContextRunes+1)}); !errors.Is(err, domain.ErrNoteInvalid) {
		t.Fatalf("oversized prefix err = %v, want ErrNoteInvalid", err)
	}
}

// Backup round trip for the Source -> Highlight chain: anchors, asset bytes and annotation
// survive export/restore into a fresh library, extracted source text ships beside the manifest
// so PDF search works before the reader re-opens the file, and both databases pass SQLite
// integrity and foreign-key checks.
func TestSourceHighlightChainSurvivesBackupRestoreIntoFreshLibrary(t *testing.T) {
	ctx := context.Background()
	src, err := Open(ctx, filepath.Join(t.TempDir(), "backup-source.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()
	ws, err := src.CreateWorkspace(ctx, "Research")
	if err != nil {
		t.Fatal(err)
	}
	pdf := []byte("%PDF-1.7\nbackup fixture\n")
	stored, err := src.PutAsset(ctx, domain.StoredAsset{ID: "bk-pdf", WorkspaceID: ws.ID, MimeType: "application/pdf", Data: pdf})
	if err != nil {
		t.Fatal(err)
	}
	source, err := src.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Paper\n[paper.pdf](/api/workspaces/" + ws.ID + "/assets/bk-pdf)"),
	})
	if err != nil {
		t.Fatal(err)
	}
	created, err := src.CreateNoteHighlight(ctx, source.ID, domain.CreateNoteHighlightRequest{
		Kind: "text", Page: 2, Quote: "claim", QuotePrefix: "the ", QuoteSuffix: " holds",
		Rects: []domain.NoteHighlightRect{{X: 0.1, Y: 0.2, Width: 0.3, Height: 0.02}}, Annotation: "why it matters",
		SourceAssetID: "bk-pdf",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := src.PutNoteSourceText(ctx, source.ID, domain.PutSourceTextRequest{AssetID: "bk-pdf", PageCount: 2, Text: "derived only"}); err != nil {
		t.Fatal(err)
	}

	archive, err := src.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatalf("export: %v", err)
	}
	dst, err := Open(ctx, filepath.Join(t.TempDir(), "backup-restore.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer dst.Close()
	if err := dst.RestoreBackupArchive(ctx, archive); err != nil {
		t.Fatalf("restore: %v", err)
	}

	got, err := dst.ListNoteHighlights(ctx, source.ID)
	if err != nil || len(got) != 1 {
		t.Fatalf("restored highlights = %+v err=%v", got, err)
	}
	h := got[0]
	if h.ID != created.Highlight.ID || h.HighlightNoteID != created.Note.ID || h.SourceAssetID != "bk-pdf" ||
		h.SourceSHA256 != stored.BlobSHA256 || h.QuotePrefix != "the " || h.QuoteSuffix != " holds" ||
		h.Page != 2 || len(h.Rects) != 1 || h.Rects[0] != created.Highlight.Rects[0] {
		t.Fatalf("anchor not preserved: %+v", h)
	}
	if h.SourceRevision != "current" {
		t.Fatalf("restored revision state = %q, want current (asset bytes restored)", h.SourceRevision)
	}
	asset, err := dst.GetAsset(ctx, ws.ID, "bk-pdf")
	if err != nil || string(asset.Data) != string(pdf) {
		t.Fatalf("restored asset = %+v err=%v", asset, err)
	}
	card, err := dst.GetNote(ctx, created.Note.ID)
	if err != nil || !strings.Contains(string(card.Document), "why it matters") {
		t.Fatalf("annotation lost: %v", err)
	}
	if status, err := dst.GetNoteSourceText(ctx, source.ID); err != nil || !status.Indexed || !status.Current {
		t.Fatalf("source text must ship with the backup and match the restored bytes: %+v err=%v", status, err)
	}

	for label, st := range map[string]*Store{"source": src, "restored": dst} {
		var integrity string
		if err := st.db.ReadPool().QueryRowContext(ctx, `PRAGMA integrity_check`).Scan(&integrity); err != nil || integrity != "ok" {
			t.Fatalf("%s integrity_check = %q err=%v", label, integrity, err)
		}
		rows, err := st.db.ReadPool().QueryContext(ctx, `PRAGMA foreign_key_check`)
		if err != nil {
			t.Fatal(err)
		}
		violations := rows.Next()
		_ = rows.Close()
		if violations {
			t.Fatalf("%s has foreign key violations", label)
		}
	}
}
