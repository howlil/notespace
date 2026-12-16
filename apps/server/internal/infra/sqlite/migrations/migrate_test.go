package migrations

import (
	"context"
	"database/sql"
	"io/fs"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	_ "modernc.org/sqlite"
)

func TestFailedMigrationIsNotRecorded(t *testing.T) {
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE projects (id TEXT)`); err != nil {
		t.Fatal(err)
	}
	if err := Run(context.Background(), db); err == nil {
		t.Fatal("expected conflicting schema to fail startup")
	}
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM schema_migrations`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("failed migration recorded: %d %v", count, err)
	}
}

func TestCategoriesMigrationPreservesLegacyProjects(t *testing.T) {
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "legacy.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	ctx := context.Background()
	for _, name := range []string{"0001_projects.sql", "0002_project_references.sql"} {
		contents, err := fs.ReadFile(files, name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.ExecContext(ctx, string(contents)); err != nil {
			t.Fatal(err)
		}
		if _, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)`); err != nil {
			t.Fatal(err)
		}
		if _, err := db.ExecContext(ctx, `INSERT INTO schema_migrations(name) VALUES (?)`, name); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO projects(id,title,document_state,canvas_state,split_ratio,created_at,updated_at,version,references_state) VALUES ('legacy-project','Legacy','{}','{}',0.5,'created','updated',1,'[]')`); err != nil {
		t.Fatal(err)
	}

	if err := Run(ctx, db); err != nil {
		t.Fatal(err)
	}

	var parentID sql.NullString
	if err := db.QueryRowContext(ctx, `SELECT parent_id FROM projects WHERE id='legacy-project'`).Scan(&parentID); err != nil {
		t.Fatal(err)
	}
	if parentID.Valid {
		t.Fatalf("legacy project parent_id = %q, want NULL", parentID.String)
	}
	var foreignKeyCount int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM pragma_foreign_key_list('projects') WHERE "table"='projects'`).Scan(&foreignKeyCount); err != nil {
		t.Fatal(err)
	}
	if foreignKeyCount != 1 {
		t.Fatalf("projects self foreign keys = %d, want 1", foreignKeyCount)
	}
	var duplicateAuthoredColumns int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM pragma_table_info('projects') WHERE name IN ('document_state','notes_state','canvas_state','references_state','split_ratio','notes_revision')`).Scan(&duplicateAuthoredColumns); err != nil {
		t.Fatal(err)
	}
	if duplicateAuthoredColumns != 0 {
		t.Fatalf("legacy authored project columns = %d, want 0", duplicateAuthoredColumns)
	}
	var granularCanvas int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM workspace_canvas WHERE workspace_id='legacy-project'`).Scan(&granularCanvas); err != nil {
		t.Fatal(err)
	}
	if granularCanvas != 1 {
		t.Fatalf("Canvas-only migration = canvas:%d, want 1", granularCanvas)
	}
	var retiredTables int
	if err := db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM sqlite_schema
		WHERE type='table' AND name IN (
			'workspace_notes',
			'workspace_history',
			'workspace_history_payload',
			'capture_items',
			'planning_tasks',
			'workspace_milestones',
			'planning_create_requests',
			'activity_sessions',
			'activity_deleted_sessions'
		)
	`).Scan(&retiredTables); err != nil {
		t.Fatal(err)
	}
	if retiredTables != 0 {
		t.Fatalf("retired tables remaining after migration = %d, want 0", retiredTables)
	}
}

func TestContractRetiredDomainsMigrationPreservesActiveWorkspaces(t *testing.T) {
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "contract-v30.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	ctx := context.Background()
	if _, err := db.ExecContext(ctx, `PRAGMA foreign_keys=ON`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, checksum TEXT, applied_at TEXT)`); err != nil {
		t.Fatal(err)
	}

	names, err := fs.Glob(files, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(names)
	for _, name := range names {
		if strings.Compare(name, "0031_contract_retired_domains.sql") >= 0 {
			break
		}
		contents, err := fs.ReadFile(files, name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.ExecContext(ctx, string(contents)); err != nil {
			t.Fatalf("apply %s: %v", name, err)
		}
		if _, err := db.ExecContext(ctx, `INSERT INTO schema_migrations(name,checksum,applied_at) VALUES (?,?,?)`, name, checksum(contents), "test"); err != nil {
			t.Fatal(err)
		}
	}

	if _, err := db.ExecContext(ctx, `INSERT INTO categories(id,title,created_at,updated_at) VALUES ('cat-1','Study','created','updated')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO projects(id,category_id,title,references_state,split_ratio,created_at,updated_at,version,notes_revision) VALUES ('workspace-1','cat-1','Workspace','[]',0.5,'created','updated',2,4)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO workspace_canvas(workspace_id,canvas_state,updated_at,version) VALUES ('workspace-1','{"version":1,"camera":{"x":0,"y":0,"zoom":1},"elements":[]}','updated',5)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO planning_tasks(id,workspace_id,title,description,position,created_at,updated_at,version) VALUES ('task-1','workspace-1','Retired task','',0,'created','updated',1)`); err != nil {
		t.Fatal(err)
	}

	if err := Run(ctx, db); err != nil {
		t.Fatal(err)
	}

	var title string
	var version int
	if err := db.QueryRowContext(ctx, `SELECT title,version FROM projects WHERE id='workspace-1'`).Scan(&title, &version); err != nil {
		t.Fatal(err)
	}
	var canvasVersion int
	if err := db.QueryRowContext(ctx, `SELECT version FROM workspace_canvas WHERE workspace_id='workspace-1'`).Scan(&canvasVersion); err != nil {
		t.Fatal(err)
	}
	if title != "Workspace" || version != 2 || canvasVersion != 5 {
		t.Fatalf("preserved project = title:%q version:%d canvasVersion:%d", title, version, canvasVersion)
	}
}

func TestNoteRevisionsTableExistsAfterRun(t *testing.T) {
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "revisions.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	ctx := context.Background()
	if err := Run(ctx, db); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name='note_revisions'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("note_revisions table count = %d, want 1", count)
	}
	var highlightsCount int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name='note_highlights'`).Scan(&highlightsCount); err != nil {
		t.Fatal(err)
	}
	if highlightsCount != 1 {
		t.Fatalf("note_highlights table count = %d, want 1", highlightsCount)
	}
}

func TestMigration0046TagHierarchyAndViewOrderFreshAndUpgrade(t *testing.T) {
	ctx := context.Background()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "upgrade-0046.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.ExecContext(ctx, `PRAGMA foreign_keys=ON`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, checksum TEXT, applied_at TEXT)`); err != nil {
		t.Fatal(err)
	}

	names, err := fs.Glob(files, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(names)
	for _, name := range names {
		if strings.Compare(name, TagHierarchyAndViewOrderMigration) >= 0 {
			break
		}
		contents, err := fs.ReadFile(files, name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.ExecContext(ctx, string(contents)); err != nil {
			t.Fatalf("apply %s: %v", name, err)
		}
		if _, err := db.ExecContext(ctx, `INSERT INTO schema_migrations(name,checksum,applied_at) VALUES (?,?,?)`, name, checksum(contents), "test"); err != nil {
			t.Fatal(err)
		}
	}

	if _, err := db.ExecContext(ctx, `INSERT INTO tags(id,name,normalized_key,created_at,updated_at) VALUES ('t1','Root','root','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO tag_views(id,tag_id,name,kind,group_by_property_id,filter_json,sort_json,hidden_columns_json,sort_order,created_at,updated_at) VALUES ('v1','t1','Table','table','','{"conjunction":"and","rules":[]}','[]','[]',0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}

	if err := Run(ctx, db); err != nil {
		t.Fatalf("Run upgrade to 0046: %v", err)
	}

	var parentID sql.NullString
	if err := db.QueryRowContext(ctx, `SELECT parent_id FROM tags WHERE id='t1'`).Scan(&parentID); err != nil {
		t.Fatalf("select tags.parent_id: %v", err)
	}
	if parentID.Valid {
		t.Fatalf("existing tag parent_id = %q, want NULL", parentID.String)
	}

	var cardOrder string
	if err := db.QueryRowContext(ctx, `SELECT card_order_json FROM tag_views WHERE id='v1'`).Scan(&cardOrder); err != nil {
		t.Fatalf("select tag_views.card_order_json: %v", err)
	}
	if cardOrder != "{}" {
		t.Fatalf("existing tag_view card_order_json = %q, want {}", cardOrder)
	}

	var idxCount int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_schema WHERE type='index' AND name='idx_tags_parent_id'`).Scan(&idxCount); err != nil || idxCount != 1 {
		t.Fatalf("idx_tags_parent_id count = %d, err = %v", idxCount, err)
	}
}

func TestMigration0047HighlightSourceAnchorKeepsLegacyRows(t *testing.T) {
	ctx := context.Background()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "upgrade-0047.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.ExecContext(ctx, `PRAGMA foreign_keys=ON`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, checksum TEXT, applied_at TEXT)`); err != nil {
		t.Fatal(err)
	}
	names, err := fs.Glob(files, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(names)
	for _, name := range names {
		if strings.Compare(name, "0047_highlight_source_anchor.sql") >= 0 {
			break
		}
		contents, err := fs.ReadFile(files, name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.ExecContext(ctx, string(contents)); err != nil {
			t.Fatalf("apply %s: %v", name, err)
		}
		if _, err := db.ExecContext(ctx, `INSERT INTO schema_migrations(name,checksum,applied_at) VALUES (?,?,?)`, name, checksum(contents), "test"); err != nil {
			t.Fatal(err)
		}
	}
	const ts = "2026-01-01T00:00:00Z"
	for _, id := range []string{"src", "hl"} {
		if _, err := db.ExecContext(ctx, `INSERT INTO canvas_notes(id,schema_version,kind,document_state,revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`, id, 1, "note", `{"text":"# legacy"}`, 1, ts, ts); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO note_highlights(id,source_note_id,highlight_note_id,kind,created_at,quote) VALUES ('h1','src','hl','text',?, 'legacy quote')`, ts); err != nil {
		t.Fatal(err)
	}

	if err := Run(ctx, db); err != nil {
		t.Fatalf("Run upgrade to 0047: %v", err)
	}
	var quote, assetID, sha, prefix, suffix string
	if err := db.QueryRowContext(ctx, `SELECT quote,source_asset_id,source_sha256,quote_prefix,quote_suffix FROM note_highlights WHERE id='h1'`).Scan(&quote, &assetID, &sha, &prefix, &suffix); err != nil {
		t.Fatal(err)
	}
	if quote != "legacy quote" || assetID != "" || sha != "" || prefix != "" || suffix != "" {
		t.Fatalf("legacy row changed: %q %q %q %q %q", quote, assetID, sha, prefix, suffix)
	}
}

func TestMigration0049TagDatabaseParityPreservesRowsAndAllowsNewKinds(t *testing.T) {
	ctx := context.Background()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "upgrade-0049.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.ExecContext(ctx, `PRAGMA foreign_keys=ON`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, checksum TEXT, applied_at TEXT)`); err != nil {
		t.Fatal(err)
	}
	names, err := fs.Glob(files, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(names)
	for _, name := range names {
		if strings.Compare(name, TagDatabaseParityMigration) >= 0 {
			break
		}
		contents, err := fs.ReadFile(files, name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.ExecContext(ctx, string(contents)); err != nil {
			t.Fatalf("apply %s: %v", name, err)
		}
		if _, err := db.ExecContext(ctx, `INSERT INTO schema_migrations(name,checksum,applied_at) VALUES (?,?,?)`, name, checksum(contents), "test"); err != nil {
			t.Fatal(err)
		}
	}

	const ts = "2026-01-01T00:00:00Z"
	if _, err := db.ExecContext(ctx, `INSERT INTO tags(id,name,normalized_key,created_at,updated_at) VALUES ('t1','Projects','projects',?,?)`, ts, ts); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO canvas_notes(id,schema_version,kind,document_state,revision,created_at,updated_at) VALUES ('n1',1,'note','{}',1,?,?)`, ts, ts); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO tag_properties(id,tag_id,name,kind,options_json,sort_order,created_at,updated_at) VALUES ('p1','t1','Score','number','[]',0,?,?)`, ts, ts); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO card_property_values(note_id,property_id,value_json,updated_at) VALUES ('n1','p1','42',?)`, ts); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO tag_views(id,tag_id,name,kind,group_by_property_id,filter_json,sort_json,hidden_columns_json,card_order_json,sort_order,created_at,updated_at) VALUES ('v1','t1','Table','table','','{"conjunction":"and","rules":[]}','[]','[]','{}',0,?,?)`, ts, ts); err != nil {
		t.Fatal(err)
	}

	if err := Run(ctx, db); err != nil {
		t.Fatalf("Run upgrade to 0049: %v", err)
	}

	var val string
	if err := db.QueryRowContext(ctx, `SELECT value_json FROM card_property_values WHERE note_id='n1' AND property_id='p1'`).Scan(&val); err != nil || val != "42" {
		t.Fatalf("card_property_values lost during 0049 rebuild: val=%q err=%v", val, err)
	}
	var cfg, displayCfg string
	if err := db.QueryRowContext(ctx, `SELECT config_json FROM tag_properties WHERE id='p1'`).Scan(&cfg); err != nil || cfg != "{}" {
		t.Fatalf("tag_properties.config_json = %q, err=%v", cfg, err)
	}
	if err := db.QueryRowContext(ctx, `SELECT display_config_json FROM tag_views WHERE id='v1'`).Scan(&displayCfg); err != nil || displayCfg != "{}" {
		t.Fatalf("tag_views.display_config_json = %q, err=%v", displayCfg, err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO tag_views(id,tag_id,name,kind,group_by_property_id,filter_json,sort_json,hidden_columns_json,card_order_json,display_config_json,sort_order,created_at,updated_at) VALUES ('v2','t1','Gallery','gallery','','{"conjunction":"and","rules":[]}','[]','[]','{}','{"wrapCells":true}',1,?,?)`, ts, ts); err != nil {
		t.Fatalf("insert gallery view failed: %v", err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO tag_properties(id,tag_id,name,kind,options_json,config_json,sort_order,created_at,updated_at) VALUES ('p2','t1','Total','formula','[]','{"expression":"prop(\"Score\") * 2"}',1,?,?)`, ts, ts); err != nil {
		t.Fatalf("insert formula property failed: %v", err)
	}
}
