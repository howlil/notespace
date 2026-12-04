package migrations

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
	"io/fs"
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

	_ "modernc.org/sqlite"
)

type inventoryTable struct {
	name     string
	identity []string
}

// inventoryIdentities mirrors IDENTITIES in scripts/release/desktop-upgrade-inventory.py.
var inventoryIdentities = []inventoryTable{
	{name: "categories", identity: []string{"id"}},
	{name: "projects", identity: []string{"id"}},
	{name: "workspace_canvas", identity: []string{"workspace_id"}},
	{name: "canvas_notes", identity: []string{"id"}},
	{name: "canvas_note_instances", identity: []string{"id"}},
	{name: "workspace_assets", identity: []string{"workspace_id", "id"}},
	{name: "workspace_trash", identity: []string{"id"}},
}

type upgradeInventory struct {
	Identities       map[string][]string                     `json:"identities"`
	FieldSHA256      map[string]map[string]map[string]string `json:"field_sha256"`
	AssetSHA256      map[string]string                       `json:"asset_sha256"`
	SchemaMigrations []string                                `json:"schema_migrations"`
}

func escapeSQLiteURIPath(path string) string {
	replacer := strings.NewReplacer("%", "%25", "#", "%23", "?", "%3f")
	return replacer.Replace(filepath.ToSlash(path))
}

func openSQLiteReadWrite(t *testing.T, dbPath string) *sql.DB {
	t.Helper()
	abs, err := filepath.Abs(dbPath)
	if err != nil {
		t.Fatalf("resolve db path %s: %v", dbPath, err)
	}
	db, err := sql.Open("sqlite", "file:"+escapeSQLiteURIPath(abs)+"?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatalf("open sqlite %s: %v", abs, err)
	}
	db.SetMaxOpenConns(1)
	return db
}

func captureUpgradeInventory(t *testing.T, ctx context.Context, dbPath string) upgradeInventory {
	t.Helper()
	inv, err := snapshotUpgradeInventory(ctx, dbPath)
	if err != nil {
		t.Fatalf("snapshotUpgradeInventory(%s): %v", dbPath, err)
	}
	return inv
}

func snapshotUpgradeInventory(ctx context.Context, dbPath string) (upgradeInventory, error) {
	abs, err := filepath.Abs(dbPath)
	if err != nil {
		return upgradeInventory{}, fmt.Errorf("resolve db path: %w", err)
	}
	db, err := sql.Open("sqlite", "file:"+escapeSQLiteURIPath(abs)+"?mode=ro")
	if err != nil {
		return upgradeInventory{}, fmt.Errorf("open read-only sqlite: %w", err)
	}
	db.SetMaxOpenConns(1)
	defer func() { _ = db.Close() }()

	// PRAGMA quick_check == ["ok"]
	quickRows, err := db.QueryContext(ctx, `PRAGMA quick_check`)
	if err != nil {
		return upgradeInventory{}, fmt.Errorf("PRAGMA quick_check: %w", err)
	}
	var quickResults []string
	for quickRows.Next() {
		var item string
		if err := quickRows.Scan(&item); err != nil {
			_ = quickRows.Close()
			return upgradeInventory{}, fmt.Errorf("scan quick_check: %w", err)
		}
		quickResults = append(quickResults, item)
	}
	if err := quickRows.Err(); err != nil {
		_ = quickRows.Close()
		return upgradeInventory{}, err
	}
	_ = quickRows.Close()
	if len(quickResults) != 1 || quickResults[0] != "ok" {
		return upgradeInventory{}, fmt.Errorf("SQLite quick_check failed: %v", quickResults)
	}

	// PRAGMA foreign_key_check == empty
	fkRows, err := db.QueryContext(ctx, `PRAGMA foreign_key_check`)
	if err != nil {
		return upgradeInventory{}, fmt.Errorf("PRAGMA foreign_key_check: %w", err)
	}
	if fkRows.Next() {
		var table, parent string
		var rowID sql.NullInt64
		var fkID int
		_ = fkRows.Scan(&table, &rowID, &parent, &fkID)
		_ = fkRows.Close()
		return upgradeInventory{}, fmt.Errorf("foreign key violation: table=%s rowid=%v parent=%s fk=%d", table, rowID, parent, fkID)
	}
	if err := fkRows.Err(); err != nil {
		_ = fkRows.Close()
		return upgradeInventory{}, err
	}
	_ = fkRows.Close()

	available, err := listTables(ctx, db)
	if err != nil {
		return upgradeInventory{}, err
	}

	inv := upgradeInventory{
		Identities:       map[string][]string{},
		FieldSHA256:      map[string]map[string]map[string]string{},
		AssetSHA256:      map[string]string{},
		SchemaMigrations: []string{},
	}

	for _, spec := range inventoryIdentities {
		if !available[spec.name] {
			continue
		}
		cols, err := tableColumns(ctx, db, spec.name)
		if err != nil {
			return upgradeInventory{}, err
		}
		for _, idCol := range spec.identity {
			if !cols[idCol] {
				return upgradeInventory{}, fmt.Errorf("%s changed identity columns: missing %s", spec.name, idCol)
			}
		}

		// Capture sorted identity keys.
		idRows, err := db.QueryContext(ctx, fmt.Sprintf("SELECT %s FROM %s", strings.Join(spec.identity, ", "), spec.name))
		if err != nil {
			return upgradeInventory{}, fmt.Errorf("query identities for %s: %w", spec.name, err)
		}
		keys := []string{}
		for idRows.Next() {
			vals := make([]any, len(spec.identity))
			ptrs := make([]any, len(spec.identity))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if err := idRows.Scan(ptrs...); err != nil {
				_ = idRows.Close()
				return upgradeInventory{}, err
			}
			encoded, err := encodePythonJSON(vals, true)
			if err != nil {
				_ = idRows.Close()
				return upgradeInventory{}, err
			}
			keys = append(keys, string(encoded))
		}
		if err := idRows.Err(); err != nil {
			_ = idRows.Close()
			return upgradeInventory{}, err
		}
		_ = idRows.Close()
		sort.Strings(keys)
		inv.Identities[spec.name] = keys
	}

	if len(inv.Identities["projects"]) == 0 || len(inv.Identities["workspace_canvas"]) == 0 {
		return upgradeInventory{}, errors.New("upgrade fixture requires non-empty projects and workspace_canvas tables")
	}

	// Capture per-column SHA-256 digests for every user-owned row.
	for _, spec := range inventoryIdentities {
		if _, ok := inv.Identities[spec.name]; !ok {
			continue
		}
		idColSet := make(map[string]bool, len(spec.identity))
		for _, col := range spec.identity {
			idColSet[col] = true
		}

		rows, err := db.QueryContext(ctx, fmt.Sprintf("SELECT * FROM %s", spec.name))
		if err != nil {
			return upgradeInventory{}, fmt.Errorf("query fields for %s: %w", spec.name, err)
		}
		columns, err := rows.Columns()
		if err != nil {
			_ = rows.Close()
			return upgradeInventory{}, err
		}
		colIndex := make(map[string]int, len(columns))
		for i, name := range columns {
			colIndex[name] = i
		}

		records := map[string]map[string]string{}
		for rows.Next() {
			vals := make([]any, len(columns))
			ptrs := make([]any, len(columns))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if err := rows.Scan(ptrs...); err != nil {
				_ = rows.Close()
				return upgradeInventory{}, err
			}
			idVals := make([]any, len(spec.identity))
			for i, idCol := range spec.identity {
				idVals[i] = vals[colIndex[idCol]]
			}
			keyBytes, err := encodePythonJSON(idVals, false)
			if err != nil {
				_ = rows.Close()
				return upgradeInventory{}, err
			}
			fieldDigests := make(map[string]string, len(columns)-len(spec.identity))
			for i, colName := range columns {
				if idColSet[colName] {
					continue
				}
				digest, err := hashInventoryField(vals[i])
				if err != nil {
					_ = rows.Close()
					return upgradeInventory{}, fmt.Errorf("hash %s.%s: %w", spec.name, colName, err)
				}
				fieldDigests[colName] = digest
			}
			records[string(keyBytes)] = fieldDigests
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return upgradeInventory{}, err
		}
		_ = rows.Close()
		inv.FieldSHA256[spec.name] = records
	}

	if _, ok := inv.Identities["workspace_assets"]; ok {
		rows, err := db.QueryContext(ctx, `SELECT workspace_id, id, data FROM workspace_assets`)
		if err != nil {
			return upgradeInventory{}, fmt.Errorf("query workspace_assets: %w", err)
		}
		for rows.Next() {
			var workspaceID, assetID string
			var data []byte
			if err := rows.Scan(&workspaceID, &assetID, &data); err != nil {
				_ = rows.Close()
				return upgradeInventory{}, err
			}
			sum := sha256.Sum256(data)
			inv.AssetSHA256[workspaceID+":"+assetID] = hex.EncodeToString(sum[:])
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return upgradeInventory{}, err
		}
		_ = rows.Close()
	}

	if available["schema_migrations"] {
		rows, err := db.QueryContext(ctx, `SELECT name FROM schema_migrations`)
		if err != nil {
			return upgradeInventory{}, fmt.Errorf("query schema_migrations: %w", err)
		}
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err != nil {
				_ = rows.Close()
				return upgradeInventory{}, err
			}
			inv.SchemaMigrations = append(inv.SchemaMigrations, name)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return upgradeInventory{}, err
		}
		_ = rows.Close()
		sort.Strings(inv.SchemaMigrations)
	}

	return inv, nil
}

func hashInventoryField(value any) (string, error) {
	if rawBytes, ok := value.([]byte); ok {
		payload := make([]byte, 0, len("binary\x00")+len(rawBytes))
		payload = append(payload, "binary\x00"...)
		payload = append(payload, rawBytes...)
		sum := sha256.Sum256(payload)
		return hex.EncodeToString(sum[:]), nil
	}

	canonicalValue := value
	if str, ok := value.(string); ok {
		trimmed := strings.TrimLeftFunc(str, unicode.IsSpace)
		if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
			if parsed, ok := parseStrictJSON(str); ok {
				canonicalValue = parsed
			}
		}
	}

	encoded, err := encodePythonJSON(canonicalValue, false)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:]), nil
}

func parseStrictJSON(raw string) (any, bool) {
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	var parsed any
	if err := dec.Decode(&parsed); err != nil {
		return nil, false
	}
	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		return nil, false
	}
	return parsed, true
}

// encodePythonJSON serializes values identically to Python's
// json.dumps(v, sort_keys=True, separators=(",", ":"), ensure_ascii=ensureASCII).
func encodePythonJSON(value any, ensureASCII bool) ([]byte, error) {
	var buf bytes.Buffer
	if err := writePythonJSON(&buf, value, ensureASCII); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func writePythonJSON(buf *bytes.Buffer, value any, ensureASCII bool) error {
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
		if err := writePythonJSONString(buf, v, ensureASCII); err != nil {
			return err
		}
	case []any:
		buf.WriteByte('[')
		for i, elem := range v {
			if i > 0 {
				buf.WriteByte(',')
			}
			if err := writePythonJSON(buf, elem, ensureASCII); err != nil {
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
			if err := writePythonJSONString(buf, k, ensureASCII); err != nil {
				return err
			}
			buf.WriteByte(':')
			if err := writePythonJSON(buf, v[k], ensureASCII); err != nil {
				return err
			}
		}
		buf.WriteByte('}')
	default:
		return fmt.Errorf("unsupported JSON inventory value type %T", value)
	}
	return nil
}

func writePythonJSONString(buf *bytes.Buffer, s string, ensureASCII bool) error {
	if !ensureASCII {
		var tmp bytes.Buffer
		enc := json.NewEncoder(&tmp)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(s); err != nil {
			return err
		}
		buf.Write(bytes.TrimSuffix(tmp.Bytes(), []byte{'\n'}))
		return nil
	}
	buf.WriteByte('"')
	for _, r := range s {
		switch r {
		case '"':
			buf.WriteString(`\"`)
		case '\\':
			buf.WriteString(`\\`)
		case '\b':
			buf.WriteString(`\b`)
		case '\f':
			buf.WriteString(`\f`)
		case '\n':
			buf.WriteString(`\n`)
		case '\r':
			buf.WriteString(`\r`)
		case '\t':
			buf.WriteString(`\t`)
		default:
			if r < 0x20 || r >= 0x7f {
				if r <= 0xffff {
					fmt.Fprintf(buf, `\u%04x`, r)
				} else {
					r1, r2 := encodeSurrogatePair(r)
					fmt.Fprintf(buf, `\u%04x\u%04x`, r1, r2)
				}
			} else {
				buf.WriteRune(r)
			}
		}
	}
	buf.WriteByte('"')
	return nil
}

func encodeSurrogatePair(r rune) (rune, rune) {
	r -= 0x10000
	return 0xd800 + ((r >> 10) & 0x3ff), 0xdc00 + (r & 0x3ff)
}

func verifyUpgradeInventory(t *testing.T, before, after upgradeInventory, dbPath string) {
	t.Helper()
	if err := compareUpgradeInventory(context.Background(), before, after, dbPath); err != nil {
		t.Fatal(err)
	}
}

func compareUpgradeInventory(ctx context.Context, before, after upgradeInventory, dbPath string) error {
	_, beforeHasCategories := before.Identities["categories"]
	_, afterHasCategories := after.Identities["categories"]
	upgradedToHierarchy := beforeHasCategories && !afterHasCategories

	for table, keys := range before.Identities {
		if table == "categories" && upgradedToHierarchy {
			continue
		}
		present, ok := after.Identities[table]
		if !ok {
			return fmt.Errorf("data table %s disappeared during upgrade", table)
		}
		presentSet := make(map[string]bool, len(present))
		for _, k := range present {
			presentSet[k] = true
		}
		var missing []string
		for _, k := range keys {
			if !presentSet[k] {
				missing = append(missing, k)
			}
		}
		if len(missing) > 0 {
			sort.Strings(missing)
			return fmt.Errorf("data lost from %s: %v", table, missing)
		}
	}

	for table, rows := range before.FieldSHA256 {
		if table == "categories" && upgradedToHierarchy {
			continue
		}
		current := after.FieldSHA256[table]
		for identity, previousFields := range rows {
			currentFields, ok := current[identity]
			if !ok {
				return fmt.Errorf("user data missing in %s: %s", table, identity)
			}
			for column, digest := range previousFields {
				if upgradedToHierarchy && column == "category_id" && (table == "projects" || table == "workspace_trash") {
					continue
				}
				if currentFields[column] != digest {
					return fmt.Errorf("user data content changed in %s field %s: %s", table, column, identity)
				}
			}
		}
	}

	for key, digest := range before.AssetSHA256 {
		if after.AssetSHA256[key] != digest {
			return fmt.Errorf("durable binary asset changed or disappeared: %s", key)
		}
	}

	afterSchema := make(map[string]bool, len(after.SchemaMigrations))
	for _, name := range after.SchemaMigrations {
		afterSchema[name] = true
	}
	for _, name := range before.SchemaMigrations {
		if !afterSchema[name] {
			return fmt.Errorf("upgrade removed recorded SQL migration %s", name)
		}
	}

	if dbPath != "" && !reflect.DeepEqual(before.SchemaMigrations, after.SchemaMigrations) {
		recoveryFiles, err := filepath.Glob(filepath.Join(dbPath+".recovery", "pre-migration-*.db"))
		if err != nil {
			return fmt.Errorf("glob recovery snapshots: %w", err)
		}
		sort.Strings(recoveryFiles)
		if len(recoveryFiles) == 0 {
			return errors.New("database migrated but no M1 recovery snapshot exists")
		}
		matched := false
		for _, snapPath := range recoveryFiles {
			snap, err := snapshotUpgradeInventory(ctx, snapPath)
			if err == nil && reflect.DeepEqual(snap.SchemaMigrations, before.SchemaMigrations) {
				matched = true
				break
			}
		}
		if !matched {
			return errors.New("no recovery snapshot matches the pre-upgrade schema")
		}
	}

	return nil
}

func listTables(ctx context.Context, db *sql.DB) (map[string]bool, error) {
	rows, err := db.QueryContext(ctx, `SELECT name FROM sqlite_schema WHERE type='table'`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	tables := map[string]bool{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		tables[name] = true
	}
	return tables, rows.Err()
}

func tableColumns(ctx context.Context, db *sql.DB, table string) (map[string]bool, error) {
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

func listEmbeddedMigrations(t *testing.T) []string {
	t.Helper()
	names, err := fs.Glob(files, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(names)
	if len(names) < 2 {
		t.Fatalf("expected at least 2 embedded migrations, got %d", len(names))
	}
	return names
}

func applyMigrationsThrough(t *testing.T, ctx context.Context, db *sql.DB, names []string, lastIdx int) {
	t.Helper()
	if err := ensureMetadata(ctx, db); err != nil {
		t.Fatalf("ensureMetadata: %v", err)
	}
	for i := 0; i <= lastIdx; i++ {
		name := names[i]
		contents, err := fs.ReadFile(files, name)
		if err != nil {
			t.Fatalf("read embedded migration %s: %v", name, err)
		}
		if err := applyMigration(ctx, db, name, contents, checksum(contents), nil); err != nil {
			t.Fatalf("apply checkpoint migration %s: %v", name, err)
		}
	}
}

func insertDynamicRow(t *testing.T, ctx context.Context, db *sql.DB, table string, values map[string]any) {
	t.Helper()
	cols, err := tableColumns(ctx, db, table)
	if err != nil {
		t.Fatalf("tableColumns(%s): %v", table, err)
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
	if _, err := db.ExecContext(ctx, stmt, args...); err != nil {
		t.Fatalf("insert into %s: %v", table, err)
	}
}

func seedRealisticAuthoredData(t *testing.T, ctx context.Context, db *sql.DB) {
	t.Helper()
	const now = "2026-11-26T10:15:30Z"
	tables, err := listTables(ctx, db)
	if err != nil {
		t.Fatal(err)
	}

	// Pre-hierarchy schemas still have categories + projects.category_id.
	if tables["categories"] {
		insertDynamicRow(t, ctx, db, "categories", map[string]any{
			"id":         "cat-systems",
			"title":      "Systems Architecture",
			"created_at": now,
			"updated_at": now,
		})
	}

	insertDynamicRow(t, ctx, db, "projects", map[string]any{
		"id":          "ws-root",
		"parent_id":   nil,
		"category_id": "legacy",
		"title":       "Architecture Atlas",
		"created_at":  now,
		"updated_at":  now,
		"version":     2,
	})
	insertDynamicRow(t, ctx, db, "projects", map[string]any{
		"id":          "ws-child",
		"parent_id":   "ws-root",
		"category_id": "cat-systems",
		"title":       "Distributed Systems — 共識",
		"created_at":  now,
		"updated_at":  now,
		"version":     3,
	})

	rootCanvas := `{"format":"excalidraw","version":1,"data":{"elements":[],"appState":{},"files":{}}}`
	childCanvas := `{"format":"excalidraw","version":1,"data":{"elements":[{"id":"el-note-main","type":"rectangle","x":120.5,"y":84.25,"width":360,"height":220,"isDeleted":false,"customData":{"notespaceNote":{"noteId":"note-main","instanceId":"inst-main"}}},{"id":"el-img-1","type":"image","x":520,"y":90,"width":240,"height":160,"fileId":"asset-diagram","isDeleted":false}],"appState":{"gridSize":20},"files":{}}}`

	insertDynamicRow(t, ctx, db, "workspace_canvas", map[string]any{
		"workspace_id":  "ws-root",
		"canvas_state":  rootCanvas,
		"version":       1,
		"updated_at":    now,
		"element_count": 0,
	})
	insertDynamicRow(t, ctx, db, "workspace_canvas", map[string]any{
		"workspace_id":  "ws-child",
		"canvas_state":  childCanvas,
		"version":       4,
		"updated_at":    now,
		"element_count": 2,
	})

	// Realistic binary PNG header + non-UTF-8/NUL bytes referenced by both Canvas and Note.
	assetBytes := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0x00, 0x01, 0x02, 0xfe, 0xff, 0xab, 0xcd}
	insertDynamicRow(t, ctx, db, "workspace_assets", map[string]any{
		"workspace_id": "ws-child",
		"id":           "asset-diagram",
		"mime_type":    "image/png",
		"data":         assetBytes,
		"created_at":   now,
		"staged":       0,
	})

	mainNoteDoc := `{"type":"markdown","text":"# Consensus Notes — 共識\n\nSee [Reference](/workspaces/ws-child?noteId=note-ref) ^blk-intro\n\n![diagram](/api/workspaces/ws-child/assets/asset-diagram)\n\n<details><summary>Toggle details</summary>\n\nCafé naïve résumé\n</details>"}`
	refNoteDoc := `{"type":"markdown","text":"# Raft Paper Reference\n\nPrimary source for leader election."}`
	trashedNoteDoc := `{"type":"markdown","text":"# Archived Scratch\n\nRetained in trash."}`

	insertDynamicRow(t, ctx, db, "canvas_notes", map[string]any{
		"id":             "note-main",
		"schema_version": 1,
		"kind":           "note",
		"document_state": mainNoteDoc,
		"revision":       3,
		"created_at":     now,
		"updated_at":     now,
		"deleted_at":     nil,
	})
	insertDynamicRow(t, ctx, db, "canvas_notes", map[string]any{
		"id":             "note-ref",
		"schema_version": 1,
		"kind":           "source",
		"document_state": refNoteDoc,
		"revision":       2,
		"created_at":     now,
		"updated_at":     now,
		"deleted_at":     nil,
	})
	insertDynamicRow(t, ctx, db, "canvas_notes", map[string]any{
		"id":             "note-trashed",
		"schema_version": 1,
		"kind":           "note",
		"document_state": trashedNoteDoc,
		"revision":       1,
		"created_at":     now,
		"updated_at":     now,
		"deleted_at":     now,
	})

	insertDynamicRow(t, ctx, db, "canvas_note_instances", map[string]any{
		"id":           "inst-main",
		"note_id":      "note-main",
		"workspace_id": "ws-child",
		"element_id":   "el-note-main",
		"x":            120.5,
		"y":            84.25,
		"width":        360.0,
		"height":       220.0,
		"compact":      0,
		"created_at":   now,
		"updated_at":   now,
	})

	trashPayload := []byte(`{"project":{"id":"trash-ws-1","parentId":"ws-root","title":"Trashed Draft","createdAt":"2026-11-26T10:15:30Z","updatedAt":"2026-11-26T10:15:30Z","version":1,"canvasVersion":1,"canvas":{"format":"excalidraw","version":1,"data":{"elements":[],"appState":{},"files":{}}}},"assets":[]}`)
	insertDynamicRow(t, ctx, db, "workspace_trash", map[string]any{
		"id":             "trash-ws-1",
		"parent_id":      "ws-root",
		"category_id":    "cat-systems",
		"title":          "Trashed Draft",
		"deleted_at":     now,
		"trash_group_id": "",
		"payload":        trashPayload,
	})
}

func indexOfMigration(names []string, target string) int {
	for i, name := range names {
		if name == target {
			return i
		}
	}
	return -1
}

func TestUpgradePreservationAcrossRecentMilestones(t *testing.T) {
	ctx := context.Background()
	names := listEmbeddedMigrations(t)

	type checkpoint struct {
		label string
		index int
	}
	var checkpoints []checkpoint
	seenIdx := map[int]bool{}
	addCheckpoint := func(label string, idx int) {
		if idx < 0 || idx >= len(names)-1 || seenIdx[idx] {
			return
		}
		seenIdx[idx] = true
		checkpoints = append(checkpoints, checkpoint{label: label, index: idx})
	}

	if hierarchyIdx := indexOfMigration(names, WorkspaceHierarchyMigration); hierarchyIdx > 0 {
		// Pre-hierarchy baseline exercises upgrading across WorkspaceHierarchyMigration (categories drop).
		addCheckpoint("pre-hierarchy("+names[hierarchyIdx-1]+")", hierarchyIdx-1)
		// Post-hierarchy baseline exercises every v1.0->v1.1+ migration (tags, references, map_canvas, kind, revisions, highlights).
		addCheckpoint("post-hierarchy("+names[hierarchyIdx]+")", hierarchyIdx)
	}
	// N-1 automatically guards the newest SQL migration added to sql/.
	addCheckpoint("n-1("+names[len(names)-2]+")", len(names)-2)

	if len(checkpoints) < 2 {
		t.Fatalf("expected at least 2 historical checkpoints, got %v", checkpoints)
	}

	for _, cp := range checkpoints {
		t.Run(cp.label, func(t *testing.T) {
			dbPath := filepath.Join(t.TempDir(), "upgrade.db")

			seedDB := openSQLiteReadWrite(t, dbPath)
			applyMigrationsThrough(t, ctx, seedDB, names, cp.index)
			seedRealisticAuthoredData(t, ctx, seedDB)
			if err := seedDB.Close(); err != nil {
				t.Fatalf("close seeded db: %v", err)
			}

			before := captureUpgradeInventory(t, ctx, dbPath)
			if len(before.SchemaMigrations) != cp.index+1 {
				t.Fatalf("before schema_migrations count = %d, want %d", len(before.SchemaMigrations), cp.index+1)
			}

			upgradeDB := openSQLiteReadWrite(t, dbPath)
			if err := Run(ctx, upgradeDB); err != nil {
				_ = upgradeDB.Close()
				t.Fatalf("migrations.Run(%s -> HEAD) failed: %v", cp.label, err)
			}
			if err := upgradeDB.Close(); err != nil {
				t.Fatalf("close upgraded db: %v", err)
			}

			after := captureUpgradeInventory(t, ctx, dbPath)
			if !reflect.DeepEqual(after.SchemaMigrations, names) {
				t.Fatalf("after schema_migrations = %v, want %v", after.SchemaMigrations, names)
			}
			verifyUpgradeInventory(t, before, after, "")
		})
	}
}

func resolveInventoryScript(t *testing.T) string {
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
			t.Fatal("could not locate scripts/release/desktop-upgrade-inventory.py from working directory")
		}
		dir = parent
	}
}

func findWorkingPython3() (string, bool) {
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

func copyFile(t *testing.T, src, dst string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(dst), 0700); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, data, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestUpgradePreservationMatchesPythonInventoryScript(t *testing.T) {
	pythonBin, ok := findWorkingPython3()
	if !ok {
		t.Skip("python 3 with sqlite3 is not available in PATH")
	}
	scriptPath := resolveInventoryScript(t)
	ctx := context.Background()
	names := listEmbeddedMigrations(t)

	type checkpoint struct {
		label string
		index int
	}
	var checkpoints []checkpoint
	seen := map[int]bool{}
	if hierarchyIdx := indexOfMigration(names, WorkspaceHierarchyMigration); hierarchyIdx >= 0 && hierarchyIdx < len(names)-1 {
		seen[hierarchyIdx] = true
		checkpoints = append(checkpoints, checkpoint{label: "post-hierarchy", index: hierarchyIdx})
	}
	if nMinusOne := len(names) - 2; !seen[nMinusOne] {
		checkpoints = append(checkpoints, checkpoint{label: "n-1", index: nMinusOne})
	}

	for _, cp := range checkpoints {
		t.Run(cp.label, func(t *testing.T) {
			dir := t.TempDir()
			dbPath := filepath.Join(dir, "library.db")
			invPath := filepath.Join(dir, "inventory.json")

			seedDB := openSQLiteReadWrite(t, dbPath)
			applyMigrationsThrough(t, ctx, seedDB, names, cp.index)
			seedRealisticAuthoredData(t, ctx, seedDB)
			if err := seedDB.Close(); err != nil {
				t.Fatal(err)
			}

			// Capture with Python release script and verify our Go snapshot produces identical hashes.
			captureCmd := exec.Command(pythonBin, scriptPath, "capture", dbPath, invPath)
			if out, err := captureCmd.CombinedOutput(); err != nil {
				t.Fatalf("python capture failed: %v\n%s", err, out)
			}
			rawPyInv, err := os.ReadFile(invPath)
			if err != nil {
				t.Fatal(err)
			}
			var pyBefore upgradeInventory
			if err := json.Unmarshal(rawPyInv, &pyBefore); err != nil {
				t.Fatalf("unmarshal python inventory: %v", err)
			}
			goBefore := captureUpgradeInventory(t, ctx, dbPath)
			if !reflect.DeepEqual(goBefore, pyBefore) {
				t.Fatalf("Go inventory diverged from desktop-upgrade-inventory.py:\nGo:     %+v\nPython: %+v", goBefore, pyBefore)
			}

			// Stage pre-migration recovery snapshot matching M1's layout so Python verify exercises snapshot validation.
			copyFile(t, dbPath, filepath.Join(dbPath+".recovery", "pre-migration-test.db"))

			upgradeDB := openSQLiteReadWrite(t, dbPath)
			if err := Run(ctx, upgradeDB); err != nil {
				_ = upgradeDB.Close()
				t.Fatalf("migrations.Run failed: %v", err)
			}
			if err := upgradeDB.Close(); err != nil {
				t.Fatal(err)
			}

			verifyCmd := exec.Command(pythonBin, scriptPath, "verify", dbPath, invPath)
			if out, err := verifyCmd.CombinedOutput(); err != nil {
				t.Fatalf("python verify failed: %v\n%s", err, out)
			}

			goAfter := captureUpgradeInventory(t, ctx, dbPath)
			verifyUpgradeInventory(t, goBefore, goAfter, dbPath)
		})
	}
}

func TestUpgradePreservationVerifierCatchesDocumentStateMutation(t *testing.T) {
	ctx := context.Background()
	names := listEmbeddedMigrations(t)
	dbPath := filepath.Join(t.TempDir(), "mutation-guard.db")

	db := openSQLiteReadWrite(t, dbPath)
	applyMigrationsThrough(t, ctx, db, names, len(names)-1)
	seedRealisticAuthoredData(t, ctx, db)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	before := captureUpgradeInventory(t, ctx, dbPath)

	// Simulate the Release #45811398605 bug: mutating an existing canvas_notes.document_state.
	mutateDB := openSQLiteReadWrite(t, dbPath)
	if _, err := mutateDB.ExecContext(ctx, `UPDATE canvas_notes SET document_state='{"type":"markdown","text":"corrupted"}' WHERE id='note-main'`); err != nil {
		_ = mutateDB.Close()
		t.Fatal(err)
	}
	if err := mutateDB.Close(); err != nil {
		t.Fatal(err)
	}

	after := captureUpgradeInventory(t, ctx, dbPath)
	err := compareUpgradeInventory(ctx, before, after, "")
	if err == nil || !strings.Contains(err.Error(), "canvas_notes") || !strings.Contains(err.Error(), "document_state") {
		t.Fatalf("compareUpgradeInventory error = %v, want error identifying canvas_notes field document_state", err)
	}
}
