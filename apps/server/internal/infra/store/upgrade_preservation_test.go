package store

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"testing"
	"unicode"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/domain/archive"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite/migrations"
)

type storeInventoryTable struct {
	name     string
	identity []string
}

var storeInventoryIdentities = []storeInventoryTable{
	{name: "categories", identity: []string{"id"}},
	{name: "projects", identity: []string{"id"}},
	{name: "workspace_canvas", identity: []string{"workspace_id"}},
	{name: "canvas_notes", identity: []string{"id"}},
	{name: "canvas_note_instances", identity: []string{"id"}},
	{name: "workspace_assets", identity: []string{"workspace_id", "id"}},
	{name: "workspace_trash", identity: []string{"id"}},
}

type storeUpgradeInventory struct {
	Identities       map[string][]string                     `json:"identities"`
	FieldSHA256      map[string]map[string]map[string]string `json:"field_sha256"`
	AssetSHA256      map[string]string                       `json:"asset_sha256"`
	SchemaMigrations []string                                `json:"schema_migrations"`
}

func listStoreSQLMigrations(t *testing.T) (string, []string) {
	t.Helper()
	migrationsDir := filepath.Join("..", "sqlite", "migrations", "sql")
	entries, err := os.ReadDir(migrationsDir)
	if err != nil {
		t.Fatalf("read migrations dir %s: %v", migrationsDir, err)
	}
	var names []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".sql") {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)
	if len(names) < 2 {
		t.Fatalf("expected at least 2 SQL migrations, got %d", len(names))
	}
	return migrationsDir, names
}

func computeStoreSchemaFingerprint(ctx context.Context, db *sql.DB) (string, error) {
	rows, err := db.QueryContext(ctx, `SELECT type,name,tbl_name,COALESCE(sql,'') FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name`)
	if err != nil {
		return "", err
	}
	defer func() { _ = rows.Close() }()
	var canonical strings.Builder
	for rows.Next() {
		var kind, name, table, statement string
		if err := rows.Scan(&kind, &name, &table, &statement); err != nil {
			return "", err
		}
		fmt.Fprintf(&canonical, "%s\x00%s\x00%s\x00%s\n", kind, name, table, statement)
	}
	if err := rows.Err(); err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(canonical.String()))
	return hex.EncodeToString(sum[:]), nil
}

func seedStoreMilestoneDB(t *testing.T, ctx context.Context, dbPath, stopBefore string, seed func(context.Context, *sql.DB) error) {
	t.Helper()
	migrationsDir, names := listStoreSQLMigrations(t)
	abs, err := filepath.Abs(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	dsn := "file:" + sqlite.EscapeURIPath(filepath.ToSlash(abs)) + "?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)&_pragma=synchronous(FULL)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)

	if _, err := db.ExecContext(ctx, `CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, checksum TEXT, applied_at TEXT)`); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `CREATE TABLE schema_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)`); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}

	for _, name := range names {
		if name >= stopBefore {
			break
		}
		contents, err := os.ReadFile(filepath.Join(migrationsDir, name))
		if err != nil {
			_ = db.Close()
			t.Fatal(err)
		}
		fkOff := name == migrations.WorkspaceHierarchyMigration
		if fkOff {
			if _, err := db.ExecContext(ctx, `PRAGMA foreign_keys = OFF`); err != nil {
				_ = db.Close()
				t.Fatal(err)
			}
		}
		if _, err := db.ExecContext(ctx, string(contents)); err != nil {
			_ = db.Close()
			t.Fatalf("apply milestone migration %s: %v", name, err)
		}
		if fkOff {
			if _, err := db.ExecContext(ctx, `PRAGMA foreign_keys = ON`); err != nil {
				_ = db.Close()
				t.Fatal(err)
			}
		}
		sum := sha256.Sum256(contents)
		if _, err := db.ExecContext(ctx, `INSERT INTO schema_migrations(name,checksum,applied_at) VALUES (?,?,'2026-11-26T00:00:00Z')`, name, hex.EncodeToString(sum[:])); err != nil {
			_ = db.Close()
			t.Fatal(err)
		}
	}

	fingerprint, err := computeStoreSchemaFingerprint(ctx, db)
	if err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO schema_state(key,value) VALUES ('schema_fingerprint',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, fingerprint); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}

	if err := seed(ctx, db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close seeded milestone DB: %v", err)
	}
}

func storeTableColumns(ctx context.Context, db *sql.DB, table string) (map[string]bool, error) {
	rows, err := db.QueryContext(ctx, fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	cols := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			return nil, err
		}
		cols[name] = true
	}
	return cols, rows.Err()
}

func insertStoreDynamicRow(ctx context.Context, db *sql.DB, table string, values map[string]any) error {
	cols, err := storeTableColumns(ctx, db, table)
	if err != nil {
		return err
	}
	var names []string
	for col := range values {
		if cols[col] {
			names = append(names, col)
		}
	}
	sort.Strings(names)
	placeholders := make([]string, len(names))
	args := make([]any, len(names))
	for i, col := range names {
		placeholders[i] = "?"
		args[i] = values[col]
	}
	stmt := fmt.Sprintf("INSERT INTO %s(%s) VALUES (%s)", table, strings.Join(names, ","), strings.Join(placeholders, ","))
	_, err = db.ExecContext(ctx, stmt, args...)
	return err
}

func snapshotStoreUpgradeInventory(ctx context.Context, dbPath string) (storeUpgradeInventory, error) {
	abs, err := filepath.Abs(dbPath)
	if err != nil {
		return storeUpgradeInventory{}, err
	}
	db, err := sql.Open("sqlite", "file:"+sqlite.EscapeURIPath(filepath.ToSlash(abs))+"?mode=ro")
	if err != nil {
		return storeUpgradeInventory{}, err
	}
	db.SetMaxOpenConns(1)
	defer func() { _ = db.Close() }()

	if err := migrations.Validate(ctx, db); err != nil {
		return storeUpgradeInventory{}, err
	}

	rows, err := db.QueryContext(ctx, `SELECT name FROM sqlite_schema WHERE type='table'`)
	if err != nil {
		return storeUpgradeInventory{}, err
	}
	available := map[string]bool{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			_ = rows.Close()
			return storeUpgradeInventory{}, err
		}
		available[name] = true
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return storeUpgradeInventory{}, err
	}
	_ = rows.Close()

	inv := storeUpgradeInventory{
		Identities:       map[string][]string{},
		FieldSHA256:      map[string]map[string]map[string]string{},
		AssetSHA256:      map[string]string{},
		SchemaMigrations: []string{},
	}

	for _, spec := range storeInventoryIdentities {
		if !available[spec.name] {
			continue
		}
		idColSet := make(map[string]bool, len(spec.identity))
		for _, col := range spec.identity {
			idColSet[col] = true
		}

		tableRows, err := db.QueryContext(ctx, fmt.Sprintf("SELECT * FROM %s", spec.name))
		if err != nil {
			return storeUpgradeInventory{}, err
		}
		columns, err := tableRows.Columns()
		if err != nil {
			_ = tableRows.Close()
			return storeUpgradeInventory{}, err
		}
		colIndex := make(map[string]int, len(columns))
		for i, name := range columns {
			colIndex[name] = i
		}
		for _, idCol := range spec.identity {
			if _, ok := colIndex[idCol]; !ok {
				_ = tableRows.Close()
				return storeUpgradeInventory{}, fmt.Errorf("%s missing identity column %s", spec.name, idCol)
			}
		}

		keys := []string{}
		records := map[string]map[string]string{}
		for tableRows.Next() {
			vals := make([]any, len(columns))
			ptrs := make([]any, len(columns))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if err := tableRows.Scan(ptrs...); err != nil {
				_ = tableRows.Close()
				return storeUpgradeInventory{}, err
			}
			idVals := make([]any, len(spec.identity))
			for i, idCol := range spec.identity {
				idVals[i] = vals[colIndex[idCol]]
			}
			keyBytes, err := encodeStoreCanonicalJSON(idVals)
			if err != nil {
				_ = tableRows.Close()
				return storeUpgradeInventory{}, err
			}
			key := string(keyBytes)
			keys = append(keys, key)
			digests := make(map[string]string, len(columns)-len(spec.identity))
			for i, colName := range columns {
				if idColSet[colName] {
					continue
				}
				digest, err := hashStoreField(vals[i])
				if err != nil {
					_ = tableRows.Close()
					return storeUpgradeInventory{}, err
				}
				digests[colName] = digest
			}
			records[key] = digests
		}
		if err := tableRows.Err(); err != nil {
			_ = tableRows.Close()
			return storeUpgradeInventory{}, err
		}
		_ = tableRows.Close()
		sort.Strings(keys)
		inv.Identities[spec.name] = keys
		inv.FieldSHA256[spec.name] = records
	}

	if _, ok := inv.Identities["workspace_assets"]; ok {
		assetRows, err := db.QueryContext(ctx, `SELECT workspace_id, id, data FROM workspace_assets`)
		if err != nil {
			return storeUpgradeInventory{}, err
		}
		for assetRows.Next() {
			var workspaceID, assetID string
			var data []byte
			if err := assetRows.Scan(&workspaceID, &assetID, &data); err != nil {
				_ = assetRows.Close()
				return storeUpgradeInventory{}, err
			}
			sum := sha256.Sum256(data)
			inv.AssetSHA256[workspaceID+":"+assetID] = hex.EncodeToString(sum[:])
		}
		if err := assetRows.Err(); err != nil {
			_ = assetRows.Close()
			return storeUpgradeInventory{}, err
		}
		_ = assetRows.Close()
	}

	if available["schema_migrations"] {
		migRows, err := db.QueryContext(ctx, `SELECT name FROM schema_migrations`)
		if err != nil {
			return storeUpgradeInventory{}, err
		}
		for migRows.Next() {
			var name string
			if err := migRows.Scan(&name); err != nil {
				_ = migRows.Close()
				return storeUpgradeInventory{}, err
			}
			inv.SchemaMigrations = append(inv.SchemaMigrations, name)
		}
		if err := migRows.Err(); err != nil {
			_ = migRows.Close()
			return storeUpgradeInventory{}, err
		}
		_ = migRows.Close()
		sort.Strings(inv.SchemaMigrations)
	}

	return inv, nil
}

func hashStoreField(value any) (string, error) {
	if rawBytes, ok := value.([]byte); ok {
		payload := make([]byte, 0, len("binary\x00")+len(rawBytes))
		payload = append(payload, "binary\x00"...)
		payload = append(payload, rawBytes...)
		sum := sha256.Sum256(payload)
		return hex.EncodeToString(sum[:]), nil
	}
	canonical := value
	if str, ok := value.(string); ok {
		trimmed := strings.TrimLeftFunc(str, unicode.IsSpace)
		if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
			dec := json.NewDecoder(strings.NewReader(str))
			dec.UseNumber()
			var parsed any
			var extra any
			if err := dec.Decode(&parsed); err == nil && errors.Is(dec.Decode(&extra), io.EOF) {
				canonical = parsed
			}
		}
	}
	encoded, err := encodeStoreCanonicalJSON(canonical)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:]), nil
}

func encodeStoreCanonicalJSON(value any) ([]byte, error) {
	var buf bytes.Buffer
	if err := writeStoreCanonicalJSON(&buf, value); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func writeStoreCanonicalJSON(buf *bytes.Buffer, value any) error {
	switch v := value.(type) {
	case nil:
		buf.WriteString("null")
	case bool:
		if v {
			buf.WriteString("true")
		} else {
			buf.WriteString("false")
		}
	case int:
		buf.WriteString(strconv.Itoa(v))
	case int64:
		buf.WriteString(strconv.FormatInt(v, 10))
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return fmt.Errorf("non-finite float %v", v)
		}
		formatted := strconv.FormatFloat(v, 'g', -1, 64)
		if !strings.ContainsAny(formatted, ".eE") {
			formatted += ".0"
		}
		buf.WriteString(formatted)
	case json.Number:
		buf.WriteString(v.String())
	case string:
		var tmp bytes.Buffer
		enc := json.NewEncoder(&tmp)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(v); err != nil {
			return err
		}
		buf.Write(bytes.TrimSuffix(tmp.Bytes(), []byte{'\n'}))
	case []any:
		buf.WriteByte('[')
		for i, elem := range v {
			if i > 0 {
				buf.WriteByte(',')
			}
			if err := writeStoreCanonicalJSON(buf, elem); err != nil {
				return err
			}
		}
		buf.WriteByte(']')
	case map[string]any:
		keys := make([]string, 0, len(v))
		for k := range v {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		buf.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				buf.WriteByte(',')
			}
			if err := writeStoreCanonicalJSON(buf, k); err != nil {
				return err
			}
			buf.WriteByte(':')
			if err := writeStoreCanonicalJSON(buf, v[k]); err != nil {
				return err
			}
		}
		buf.WriteByte('}')
	default:
		return fmt.Errorf("unsupported value type %T", value)
	}
	return nil
}

func verifyStoreUpgradeInventory(t *testing.T, ctx context.Context, before, after storeUpgradeInventory, dbPath string) {
	t.Helper()
	for table, keys := range before.Identities {
		present, ok := after.Identities[table]
		if !ok {
			t.Fatalf("data table %s disappeared during store.Open upgrade", table)
		}
		presentSet := make(map[string]bool, len(present))
		for _, k := range present {
			presentSet[k] = true
		}
		for _, k := range keys {
			if !presentSet[k] {
				t.Fatalf("data lost from %s during store.Open upgrade: %s", table, k)
			}
		}
	}
	beforeSet := make(map[string]bool, len(before.SchemaMigrations))
	for _, name := range before.SchemaMigrations {
		beforeSet[name] = true
	}
	afterSet := make(map[string]bool, len(after.SchemaMigrations))
	for _, name := range after.SchemaMigrations {
		afterSet[name] = true
	}
	upgradedToDocV2 := !beforeSet[migrations.BlockDocumentV2Migration] && afterSet[migrations.BlockDocumentV2Migration]
	for table, rows := range before.FieldSHA256 {
		current := after.FieldSHA256[table]
		for identity, prevFields := range rows {
			curFields, ok := current[identity]
			if !ok {
				t.Fatalf("user data missing in %s: %s", table, identity)
			}
			for column, digest := range prevFields {
				if upgradedToDocV2 && table == "canvas_notes" && (column == "document_state" || column == "revision") {
					continue
				}
				if curFields[column] != digest {
					t.Fatalf("user data content changed in %s field %s: %s", table, column, identity)
				}
			}
		}
	}
	for key, digest := range before.AssetSHA256 {
		if after.AssetSHA256[key] != digest {
			t.Fatalf("durable binary asset changed or disappeared: %s", key)
		}
	}
	for _, name := range before.SchemaMigrations {
		if !afterSet[name] {
			t.Fatalf("upgrade removed recorded SQL migration %s", name)
		}
	}
	if len(after.SchemaMigrations) <= len(before.SchemaMigrations) {
		t.Fatalf("expected migrations to advance: before=%d after=%d", len(before.SchemaMigrations), len(after.SchemaMigrations))
	}

	recoveryFiles, err := filepath.Glob(filepath.Join(dbPath+".recovery", "pre-migration-*.db"))
	if err != nil {
		t.Fatalf("glob recovery files: %v", err)
	}
	if len(recoveryFiles) != 1 {
		t.Fatalf("expected 1 automatic M1 recovery snapshot in %s.recovery, got %v", dbPath, recoveryFiles)
	}
	snapInv, err := snapshotStoreUpgradeInventory(ctx, recoveryFiles[0])
	if err != nil {
		t.Fatalf("read recovery snapshot %s: %v", recoveryFiles[0], err)
	}
	if !reflect.DeepEqual(snapInv.SchemaMigrations, before.SchemaMigrations) {
		t.Fatalf("recovery snapshot schema_migrations = %v, want %v", snapInv.SchemaMigrations, before.SchemaMigrations)
	}
}

func resolveStoreInventoryScript(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	for {
		candidate := filepath.Join(dir, "scripts", "release", "desktop-upgrade-inventory.py")
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatal("could not locate scripts/release/desktop-upgrade-inventory.py")
		}
		dir = parent
	}
}

func findStoreWorkingPython3() (string, bool) {
	for _, candidate := range []string{"python3", "python"} {
		path, err := exec.LookPath(candidate)
		if err != nil {
			continue
		}
		cmd := exec.Command(path, "-c", "import sys, sqlite3; sys.exit(0 if sys.version_info[0] >= 3 else 1)")
		if err := cmd.Run(); err == nil {
			return path, true
		}
	}
	return "", false
}

func TestUpgradePreservationThroughStoreOpenAndReadback(t *testing.T) {
	ctx := context.Background()
	_, allMigrations := listStoreSQLMigrations(t)
	pythonBin, hasPython := findStoreWorkingPython3()
	scriptPath := resolveStoreInventoryScript(t)

	type milestone struct {
		name       string
		stopBefore string
	}
	milestones := []milestone{
		{name: "post-hierarchy-to-head", stopBefore: migrations.NoteReferencesAndTagsMigration},
	}
	latest := allMigrations[len(allMigrations)-1]
	if latest != migrations.NoteReferencesAndTagsMigration {
		milestones = append(milestones, milestone{name: "n-1-to-head(" + latest + ")", stopBefore: latest})
	}

	const now = "2026-11-26T10:15:30Z"
	assetBytes := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0x00, 0x01, 0x02, 0xfe, 0xff, 0xab, 0xcd}
	mainNoteDoc := `{"type":"markdown","text":"# Consensus Notes — 共識\n\nSee [Reference](/workspaces/ws-child?noteId=note-ref) ^blk-intro\n\n![diagram](/api/workspaces/ws-child/assets/asset-diagram)\n\n<details><summary>Toggle details</summary>\n\nCafé naïve résumé\n</details>"}`
	refNoteDoc := `{"type":"markdown","text":"# Raft Paper Reference\n\nPrimary source for leader election."}`
	trashedNoteDoc := `{"type":"markdown","text":"# Archived Scratch\n\nRetained in trash."}`
	rootCanvas := `{"format":"excalidraw","version":1,"data":{"elements":[],"appState":{},"files":{}}}`
	childCanvas := `{"format":"excalidraw","version":1,"data":{"elements":[{"id":"el-note-main","type":"rectangle","x":120.5,"y":84.25,"width":360,"height":220,"isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-main","instanceId":"inst-main"}}},{"id":"el-img-1","type":"image","x":520,"y":90,"width":240,"height":160,"fileId":"asset-diagram","isDeleted":false}],"appState":{"gridSize":20},"files":{}}}`

	rootID := "ws-root"
	trashEnvelope, err := archive.EncodeTrashEnvelope(domain.WorkspaceEnvelope{
		Project: domain.Workspace{
			WorkspaceSummary: domain.WorkspaceSummary{
				ID:        "trash-ws-1",
				ParentID:  &rootID,
				Title:     "Trashed Draft",
				CreatedAt: now,
				UpdatedAt: now,
				Version:   1,
			},
			Canvas: domain.CanvasSnapshot{
				Format:  "excalidraw",
				Version: 1,
				Data:    json.RawMessage(`{"elements":[],"appState":{},"files":{}}`),
			},
			CanvasVersion: 1,
		},
		Assets: []domain.StoredAsset{},
	})
	if err != nil {
		t.Fatal(err)
	}

	for _, ms := range milestones {
		t.Run(ms.name, func(t *testing.T) {
			dir := t.TempDir()
			dbPath := filepath.Join(dir, "store-upgrade.db")
			invPath := filepath.Join(dir, "inventory.json")

			seedStoreMilestoneDB(t, ctx, dbPath, ms.stopBefore, func(ctx context.Context, db *sql.DB) error {
				seededMainDoc := mainNoteDoc
				seededMainRev := 3
				seededRefDoc := refNoteDoc
				seededTrashedDoc := trashedNoteDoc
				post0045 := strings.Compare(ms.stopBefore, migrations.BlockDocumentV2Migration) > 0
				if post0045 {
					v2Main, _, err := domain.UpgradeDocumentToV2(json.RawMessage(mainNoteDoc))
					if err != nil {
						return err
					}
					v2Ref, _, err := domain.UpgradeDocumentToV2(json.RawMessage(refNoteDoc))
					if err != nil {
						return err
					}
					v2Trashed, _, err := domain.UpgradeDocumentToV2(json.RawMessage(trashedNoteDoc))
					if err != nil {
						return err
					}
					seededMainDoc = string(v2Main)
					seededMainRev = 4
					seededRefDoc = string(v2Ref)
					seededTrashedDoc = string(v2Trashed)
				}
				rows := []struct {
					table  string
					values map[string]any
				}{
					{
						table: "projects",
						values: map[string]any{
							"id": "ws-root", "parent_id": nil, "title": "Architecture Atlas",
							"created_at": now, "updated_at": now, "version": 2,
						},
					},
					{
						table: "projects",
						values: map[string]any{
							"id": "ws-child", "parent_id": "ws-root", "title": "Distributed Systems — 共識",
							"created_at": now, "updated_at": now, "version": 3,
						},
					},
					{
						table: "workspace_canvas",
						values: map[string]any{
							"workspace_id": "ws-root", "canvas_state": rootCanvas,
							"version": 1, "updated_at": now, "element_count": 0,
						},
					},
					{
						table: "workspace_canvas",
						values: map[string]any{
							"workspace_id": "ws-child", "canvas_state": childCanvas,
							"version": 4, "updated_at": now, "element_count": 2,
						},
					},
					{
						table: "workspace_assets",
						values: map[string]any{
							"workspace_id": "ws-child", "id": "asset-diagram", "mime_type": "image/png",
							"data": assetBytes, "created_at": now, "staged": 0,
						},
					},
					{
						table: "canvas_notes",
						values: map[string]any{
							"id": "note-main", "schema_version": 1, "kind": "note",
							"document_state": seededMainDoc, "revision": seededMainRev,
							"created_at": now, "updated_at": now, "deleted_at": nil,
						},
					},
					{
						table: "canvas_notes",
						values: map[string]any{
							"id": "note-ref", "schema_version": 1, "kind": "source",
							"document_state": seededRefDoc, "revision": 2,
							"created_at": now, "updated_at": now, "deleted_at": nil,
						},
					},
					{
						table: "canvas_notes",
						values: map[string]any{
							"id": "note-trashed", "schema_version": 1, "kind": "note",
							"document_state": seededTrashedDoc, "revision": 1,
							"created_at": now, "updated_at": now, "deleted_at": now,
						},
					},
					{
						table: "canvas_note_instances",
						values: map[string]any{
							"id": "inst-main", "note_id": "note-main", "workspace_id": "ws-child",
							"element_id": "el-note-main", "x": 120.5, "y": 84.25,
							"width": 360.0, "height": 220.0, "compact": 0,
							"created_at": now, "updated_at": now,
						},
					},
					{
						table: "workspace_trash",
						values: map[string]any{
							"id": "trash-ws-1", "parent_id": "ws-root", "title": "Trashed Draft",
							"deleted_at": now, "trash_group_id": "", "payload": trashEnvelope,
						},
					},
				}
				if post0045 {
					rows = append(rows, struct {
						table  string
						values map[string]any
					}{
						table: "canvas_note_markdown_legacy_documents",
						values: map[string]any{
							"note_id": "note-main", "document_state": mainNoteDoc, "migrated_at": now,
						},
					})
				}
				for _, row := range rows {
					if err := insertStoreDynamicRow(ctx, db, row.table, row.values); err != nil {
						return fmt.Errorf("seed %s: %w", row.table, err)
					}
				}
				return nil
			})

			before, err := snapshotStoreUpgradeInventory(ctx, dbPath)
			if err != nil {
				t.Fatalf("before snapshot: %v", err)
			}
			if hasPython {
				captureCmd := exec.Command(pythonBin, scriptPath, "capture", dbPath, invPath)
				if out, err := captureCmd.CombinedOutput(); err != nil {
					t.Fatalf("python capture failed: %v\n%s", err, out)
				}
			}

			// Upgrade through the REAL production store.Open path (M1 snapshot + migrations + hooks + validation).
			s, err := Open(ctx, dbPath)
			if err != nil {
				t.Fatalf("store.Open(%s) failed: %v", ms.name, err)
			}

			// Exercise real readback & search paths (including lazy FTS index sync) on the upgraded store.
			wsChild, err := s.GetWorkspace(ctx, "ws-child")
			if err != nil || wsChild.ParentID == nil || *wsChild.ParentID != "ws-root" || wsChild.Version != 3 || wsChild.CanvasVersion != 4 {
				_ = s.Close()
				t.Fatalf("GetWorkspace(ws-child) = %+v, err=%v", wsChild, err)
			}
			canvasState, err := s.GetCanvasState(ctx, "ws-child")
			if err != nil || canvasState.Version != 4 || !strings.Contains(string(canvasState.Canvas.Data), `"note-main"`) {
				_ = s.Close()
				t.Fatalf("GetCanvasState(ws-child) = %+v, err=%v", canvasState, err)
			}
			mainNote, err := s.GetNote(ctx, "note-main")
			if err != nil || !domain.IsDocV2(mainNote.Document) || mainNote.Revision != 4 || domain.SummarizeDocument(mainNote.Document).Label != "Consensus Notes — 共識" || !strings.Contains(string(mainNote.Document), "blk-intro") || !strings.Contains(string(mainNote.Document), "Café naïve résumé") {
				_ = s.Close()
				t.Fatalf("GetNote(note-main) = %+v, err=%v", mainNote, err)
			}
			listed, err := s.ListNotes(ctx, domain.NoteListQuery{})
			if err != nil || len(listed.Notes) != 2 {
				_ = s.Close()
				t.Fatalf("ListNotes() = %d notes (%+v), err=%v; want 2 active notes", len(listed.Notes), listed.Notes, err)
			}
			refInfo, err := s.GetNoteInfo(ctx, "note-ref")
			if err != nil || refInfo.NoteID != "note-ref" {
				_ = s.Close()
				t.Fatalf("GetNoteInfo(note-ref) = %+v, err=%v", refInfo, err)
			}
			if ms.stopBefore == migrations.NoteReferencesAndTagsMigration {
				foundBacklink := false
				for _, bl := range refInfo.Backlinks {
					if bl.NoteID == "note-main" {
						foundBacklink = true
						break
					}
				}
				if !foundBacklink {
					_ = s.Close()
					t.Fatalf("expected 0036 migration hook to rebuild backlink note-main -> note-ref, got %+v", refInfo.Backlinks)
				}
			}
			asset, err := s.GetAsset(ctx, "ws-child", "asset-diagram")
			if err != nil || !bytes.Equal(asset.Data, assetBytes) {
				_ = s.Close()
				t.Fatalf("GetAsset(ws-child, asset-diagram) mismatch: len=%d err=%v", len(asset.Data), err)
			}
			trashItems, err := s.ListTrash(ctx)
			if err != nil || len(trashItems) != 1 || trashItems[0].ID != "trash-ws-1" {
				_ = s.Close()
				t.Fatalf("ListTrash() = %+v, err=%v", trashItems, err)
			}
			searchResults, err := s.Search(ctx, "Consensus")
			if err != nil {
				_ = s.Close()
				t.Fatalf("Search(Consensus) failed: %v", err)
			}
			foundSearchNote := false
			for _, res := range searchResults {
				if res.Type == "note" && res.NoteID == "note-main" {
					foundSearchNote = true
					break
				}
			}
			if !foundSearchNote {
				_ = s.Close()
				t.Fatalf("Search(Consensus) did not index note-main: %+v", searchResults)
			}

			if err := s.Close(); err != nil {
				t.Fatalf("store.Close() failed: %v", err)
			}

			after, err := snapshotStoreUpgradeInventory(ctx, dbPath)
			if err != nil {
				t.Fatalf("after snapshot: %v", err)
			}
			if !reflect.DeepEqual(after.SchemaMigrations, allMigrations) {
				t.Fatalf("after schema_migrations = %v, want %v", after.SchemaMigrations, allMigrations)
			}
			verifyStoreUpgradeInventory(t, ctx, before, after, dbPath)

			// Verify canvas_note_markdown_legacy_documents preserved the exact pre-0045 Markdown payload.
			rawRO, err := sql.Open("sqlite", "file:"+sqlite.EscapeURIPath(filepath.ToSlash(dbPath))+"?mode=ro")
			if err != nil {
				t.Fatalf("open upgraded DB ro: %v", err)
			}
			var archivedMain string
			err = rawRO.QueryRowContext(ctx, `SELECT document_state FROM canvas_note_markdown_legacy_documents WHERE note_id='note-main'`).Scan(&archivedMain)
			_ = rawRO.Close()
			if err != nil || archivedMain != mainNoteDoc {
				t.Fatalf("canvas_note_markdown_legacy_documents[note-main] = %q, err=%v; want exact pre-0045 Markdown", archivedMain, err)
			}
			if before.FieldSHA256["workspace_canvas"][`["ws-child"]`]["canvas_state"] != after.FieldSHA256["workspace_canvas"][`["ws-child"]`]["canvas_state"] {
				t.Fatal("workspace_canvas.canvas_state digest changed after store.Open + readback")
			}
			if before.AssetSHA256["ws-child:asset-diagram"] != after.AssetSHA256["ws-child:asset-diagram"] {
				t.Fatal("workspace_assets binary digest changed after store.Open + readback")
			}

			beforeHas0045 := false
			for _, m := range before.SchemaMigrations {
				if m == migrations.BlockDocumentV2Migration {
					beforeHas0045 = true
					break
				}
			}
			if hasPython && beforeHas0045 {
				verifyCmd := exec.Command(pythonBin, scriptPath, "verify", dbPath, invPath)
				if out, err := verifyCmd.CombinedOutput(); err != nil {
					t.Fatalf("python desktop-upgrade-inventory.py verify failed: %v\n%s", err, out)
				}
			}
		})
	}
}
