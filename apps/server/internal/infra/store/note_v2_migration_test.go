package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite/migrations"
)

func TestMigration0045UpgradesMarkdownToDocV2RebuildsBlockRefsJournalAndRestoresLegacyRevision(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "pre-0045.db")
	const now = "2026-12-01T10:00:00Z"

	targetMD := `{"type":"markdown","text":"# Target Spec ^tgt-h1\n\nDetails here."}`
	sourceMD := `{"type":"markdown","text":"# Source Doc\n\nSee [Target](/cards/note-target?blockId=tgt-h1) ^src-p1\n\n![img](/api/workspaces/ws-1/assets/asset-1)\n\n- [ ] Ship v2 @2026-12-03 ^task-1"}`
	journalMD := `{"type":"markdown","text":"# 2026-12-03\n\n"}`
	oldRevMD := `{"type":"markdown","text":"# Source Doc Old\n\nHistorical markdown revision."}`
	assetBytes := []byte("png-asset-v2")

	seedStoreMilestoneDB(t, ctx, dbPath, migrations.BlockDocumentV2Migration, func(ctx context.Context, db *sql.DB) error {
		for _, stmt := range []struct {
			q    string
			args []any
		}{
			{`INSERT INTO projects(id,parent_id,title,created_at,updated_at,version) VALUES ('ws-1',NULL,'Main',?,?,1)`, []any{now, now}},
			{`INSERT INTO workspace_canvas(workspace_id,canvas_state,version,updated_at,element_count) VALUES ('ws-1','{"format":"excalidraw","version":1,"data":{"elements":[],"appState":{},"files":{}}}',1,?,0)`, []any{now}},
			{`INSERT INTO workspace_assets(workspace_id,id,mime_type,data,created_at,staged) VALUES ('ws-1','asset-1','image/png',?,?,0)`, []any{assetBytes, now}},
			{`INSERT INTO canvas_notes(id,schema_version,kind,document_state,revision,created_at,updated_at) VALUES ('note-target',1,'note',?,2,?,?)`, []any{targetMD, now, now}},
			{`INSERT INTO canvas_notes(id,schema_version,kind,document_state,revision,created_at,updated_at) VALUES ('note-source',1,'note',?,5,?,?)`, []any{sourceMD, now, now}},
			{`INSERT INTO canvas_notes(id,schema_version,kind,document_state,revision,created_at,updated_at) VALUES ('note-journal',1,'journal',?,1,?,?)`, []any{journalMD, now, now}},
			{`INSERT INTO note_revisions(note_id,revision,document_state,created_at) VALUES ('note-source',1,?,?)`, []any{oldRevMD, now}},
		} {
			if _, err := db.ExecContext(ctx, stmt.q, stmt.args...); err != nil {
				return err
			}
		}
		return nil
	})

	st, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("Open(pre-0045 DB) failed: %v", err)
	}
	defer st.Close()

	// 1. Verify all notes upgraded to Doc JSON v2 with revision incremented.
	srcNote, err := st.GetNote(ctx, "note-source")
	if err != nil {
		t.Fatal(err)
	}
	if !domain.IsDocV2(srcNote.Document) || srcNote.Revision != 6 {
		t.Fatalf("note-source after 0045 = rev=%d doc=%s", srcNote.Revision, srcNote.Document)
	}
	if _, err := domain.ParseDocument(srcNote.Document); err != nil {
		t.Fatalf("converted note-source failed ParseDocument: %v", err)
	}

	// 2. Verify original Markdown archived in canvas_note_markdown_legacy_documents.
	var archived string
	if err := st.db.ReadPool().QueryRowContext(ctx,
		`SELECT document_state FROM canvas_note_markdown_legacy_documents WHERE note_id='note-source'`,
	).Scan(&archived); err != nil || archived != sourceMD {
		t.Fatalf("archived markdown = %q (%v), want %q", archived, err, sourceMD)
	}

	// 3. Verify asset survived migration.
	gotAsset, err := st.GetAsset(ctx, "ws-1", "asset-1")
	if err != nil || string(gotAsset.Data) != string(assetBytes) {
		t.Fatalf("asset after 0045 = %+v, err=%v", gotAsset, err)
	}

	// 4. Verify note_references rebuilt with source_block_id and target_block_id.
	targetInfo, err := st.GetNoteInfo(ctx, "note-target")
	if err != nil {
		t.Fatal(err)
	}
	if len(targetInfo.Backlinks) != 1 ||
		targetInfo.Backlinks[0].NoteID != "note-source" ||
		targetInfo.Backlinks[0].Kind != domain.BacklinkKindBlockRef ||
		targetInfo.Backlinks[0].SourceBlockID != "src-p1" ||
		targetInfo.Backlinks[0].TargetBlockID != "tgt-h1" {
		t.Fatalf("target backlinks after 0045 = %+v", targetInfo.Backlinks)
	}
	srcInfo, err := st.GetNoteInfo(ctx, "note-source")
	if err != nil {
		t.Fatal(err)
	}
	if len(srcInfo.Outgoing) != 1 || srcInfo.Outgoing[0].SourceBlockID != "src-p1" || srcInfo.Outgoing[0].TargetBlockID != "tgt-h1" {
		t.Fatalf("source outgoing after 0045 = %+v", srcInfo.Outgoing)
	}

	// 5. Verify journal_entries and due todos work on converted Doc JSON v2.
	overview, err := st.GetJournalOverview(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(overview.Entries) != 1 || overview.Entries[0].Date != "2026-12-03" || !overview.Entries[0].IsEmpty {
		t.Fatalf("journal entries after 0045 = %+v", overview.Entries)
	}
	if len(overview.DueTodos) != 1 || overview.DueTodos[0].BlockID != "task-1" || overview.DueTodos[0].DueDate != "2026-12-03" || overview.DueTodos[0].TaskIndex != 0 {
		t.Fatalf("journal dueTodos after 0045 = %+v", overview.DueTodos)
	}

	// 6. Verify RestoreNoteRevision cleanly upgrades a pre-migration Markdown revision to Doc JSON v2.
	revs, err := st.ListNoteRevisions(ctx, "note-source")
	if err != nil || len(revs) != 1 || revs[0].Label != "Source Doc Old" {
		t.Fatalf("ListNoteRevisions = %+v, err=%v", revs, err)
	}
	restored, err := st.RestoreNoteRevision(ctx, "note-source", revs[0].ID)
	if err != nil {
		t.Fatalf("RestoreNoteRevision on legacy Markdown revision failed: %v", err)
	}
	if !domain.IsDocV2(restored.Document) || domain.SummarizeDocument(restored.Document).Label != "Source Doc Old" {
		t.Fatalf("restored legacy revision not upgraded to Doc JSON v2: %s", restored.Document)
	}
}

func TestMigration0045FailureRollsBackEveryNote(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "pre-0045-fail.db")
	const now = "2026-12-01T10:00:00Z"
	goodMD := `{"type":"markdown","text":"# Good Note"}`

	seedStoreMilestoneDB(t, ctx, dbPath, migrations.BlockDocumentV2Migration, func(ctx context.Context, db *sql.DB) error {
		if _, err := db.ExecContext(ctx, `INSERT INTO canvas_notes(id,schema_version,kind,document_state,revision,created_at,updated_at) VALUES ('note-a-good',1,'note',?,1,?,?)`, goodMD, now, now); err != nil {
			return err
		}
		_, err := db.ExecContext(ctx, `INSERT INTO canvas_notes(id,schema_version,kind,document_state,revision,created_at,updated_at) VALUES ('note-b-bad',1,'note','{"type":"mystery"}',1,?,?)`, now, now)
		return err
	})

	_, err := Open(ctx, dbPath)
	if err == nil || !strings.Contains(err.Error(), "note note-b-bad") {
		t.Fatalf("Open error = %v, want diagnostic naming note-b-bad", err)
	}

	raw, err := sql.Open("sqlite", "file:"+filepath.ToSlash(dbPath)+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()

	var doc string
	var rev int
	if err := raw.QueryRowContext(ctx, `SELECT document_state,revision FROM canvas_notes WHERE id='note-a-good'`).Scan(&doc, &rev); err != nil || doc != goodMD || rev != 1 {
		t.Fatalf("good note changed despite 0045 rollback: rev=%d doc=%s err=%v", rev, doc, err)
	}
	var migCount int
	if err := raw.QueryRowContext(ctx, `SELECT COUNT(*) FROM schema_migrations WHERE name=?`, migrations.BlockDocumentV2Migration).Scan(&migCount); err != nil || migCount != 0 {
		t.Fatalf("rolled-back 0045 recorded in schema_migrations: count=%d err=%v", migCount, err)
	}
}

func TestBackupV9MarkdownArchiveUpgradesToV10DocV2OnRestore(t *testing.T) {
	ctx := context.Background()
	src, err := Open(ctx, filepath.Join(t.TempDir(), "src-v10.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()

	ws, err := src.CreateWorkspace(ctx, "Board")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := src.CreateNoteInstance(ctx, ws.ID, domain.CreateNoteInstanceRequest{
		ClientRequestID: "req-1", ClientNoteID: "n1", ClientInstanceID: "i1", ElementID: "e1",
		ExpectedCanvasVersion: ws.CanvasVersion, Document: mdDoc("# V10 Native"),
		Canvas: backupNoteCanvas("e1", "n1", "i1"), X: 1, Y: 2, Width: 320, Height: 180,
	}); err != nil {
		t.Fatal(err)
	}

	// Simulate a v9 archive containing a Markdown note document.
	v9Archive := archiveWithNoteDocument(t, src, 9, `{"type":"markdown","text":"# From V9 ^v9-h1\n\nBody text"}`)

	dst, err := Open(ctx, filepath.Join(t.TempDir(), "dst-v10.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer dst.Close()

	if err := dst.RestoreBackupArchive(ctx, v9Archive); err != nil {
		t.Fatalf("RestoreBackupArchive(v9) failed: %v", err)
	}
	got, err := dst.GetNote(ctx, "n1")
	if err != nil {
		t.Fatal(err)
	}
	if !domain.IsDocV2(got.Document) || domain.SummarizeDocument(got.Document).Label != "From V9" || !strings.Contains(string(got.Document), `"blockId":"v9-h1"`) {
		t.Fatalf("v9 restored note = %s", got.Document)
	}

	// Export again as v10 and verify clean v10 round-trip.
	v10Bytes, err := dst.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatal(err)
	}
	dst2, err := Open(ctx, filepath.Join(t.TempDir(), "dst2-v10.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer dst2.Close()
	if err := dst2.RestoreBackupArchive(ctx, v10Bytes); err != nil {
		t.Fatalf("RestoreBackupArchive(v10) failed: %v", err)
	}
	got2, err := dst2.GetNote(ctx, "n1")
	if err != nil || string(got2.Document) != string(got.Document) {
		t.Fatalf("v10 round-trip mismatch: got=%s want=%s err=%v", got2.Document, got.Document, err)
	}
	_ = json.RawMessage(nil)
}
