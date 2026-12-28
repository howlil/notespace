package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"unicode"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

// noteSearchMetaStampSQL fingerprints active notes along with their transcripts,
// tags, and active card property values so lazy FTS staleness detects every edit.
const noteSearchMetaStampSQL = `(
	n.updated_at
	|| char(30) || COALESCE((SELECT tr.status || ':' || tr.updated_at || ':' || length(tr.segments_json) || ':' || substr(tr.segments_json, 1, 128) FROM note_transcripts tr WHERE tr.note_id=n.id), '')
	|| char(30) || COALESCE((SELECT st.source_sha256 || ':' || st.updated_at || ':' || length(st.text) || ':' || (st.source_sha256 = COALESCE((SELECT a.blob_sha256 FROM workspace_assets a WHERE a.id=st.asset_id ORDER BY a.staged ASC, a.created_at ASC LIMIT 1), '')) FROM note_source_texts st WHERE st.note_id=n.id), '')
	|| char(30) || COALESCE((SELECT group_concat(t.id || ':' || t.updated_at || ':' || t.name, char(31) ORDER BY t.id ASC) FROM note_tags nt INNER JOIN tags t ON t.id=nt.tag_id WHERE nt.note_id=n.id), '')
	|| char(30) || COALESCE((SELECT group_concat(cpv.property_id || ':' || tp.updated_at || ':' || cpv.updated_at || ':' || substr(cpv.value_json, 1, 128) || ':' || length(cpv.value_json), char(31) ORDER BY cpv.property_id ASC) FROM card_property_values cpv INNER JOIN tag_properties tp ON tp.id=cpv.property_id INNER JOIN note_tags nt ON nt.note_id=cpv.note_id AND nt.tag_id=tp.tag_id WHERE cpv.note_id=n.id), '')
)`

type staleSearchWorkspace struct {
	id       string
	parentID string
	title    string
	version  int
}

type staleNotePlacement struct {
	noteID         string
	instanceID     string
	workspaceID    string
	workspaceTitle string
	parentID       string
	document       string
}

// Search checks projection freshness on the concurrent reader pool first and
// only acquires a write transaction when workspaces or notes are actually stale.
func (s *Store) Search(ctx context.Context, query string) ([]domain.SearchResult, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return []domain.SearchResult{}, nil
	}
	stale, err := s.searchIndexIsStale(ctx)
	if err != nil {
		return nil, err
	}
	if stale {
		if err := s.syncSearchIndex(ctx); err != nil {
			return nil, err
		}
	}
	var results []domain.SearchResult
	err = s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		results, err = querySearchTx(ctx, tx, query)
		return err
	})
	if err != nil {
		return nil, err
	}
	if results == nil {
		return []domain.SearchResult{}, nil
	}
	return results, nil
}

func (s *Store) searchIndexIsStale(ctx context.Context) (bool, error) {
	var stale int
	err := s.db.ReadPool().QueryRowContext(ctx, `SELECT (
		EXISTS(
			SELECT 1 FROM projects p LEFT JOIN workspace_search_meta m ON m.workspace_id=p.id
			WHERE m.workspace_id IS NULL OR m.version<>p.version OR m.parent_id<>COALESCE(p.parent_id,'') OR m.title<>p.title
		)
		OR EXISTS(
			SELECT 1 FROM workspace_search_meta m WHERE m.workspace_id NOT IN (SELECT id FROM projects)
		)
		OR EXISTS(
			SELECT 1 FROM workspace_search s WHERE s.workspace_id<>'' AND s.workspace_id NOT IN (SELECT id FROM projects)
		)
		OR EXISTS(
			SELECT 1 FROM canvas_notes n LEFT JOIN canvas_note_search_meta m ON m.note_id=n.id
			WHERE n.deleted_at IS NULL AND (m.note_id IS NULL OR m.revision<>n.revision OR m.updated_at<>`+noteSearchMetaStampSQL+`)
		)
		OR EXISTS(
			SELECT 1 FROM canvas_note_search_meta m WHERE m.note_id NOT IN (SELECT id FROM canvas_notes WHERE deleted_at IS NULL)
		)
		OR EXISTS(
			SELECT 1 FROM workspace_search s WHERE s.type='note' AND s.note_id NOT IN (SELECT id FROM canvas_notes WHERE deleted_at IS NULL)
		)
	)`).Scan(&stale)
	return stale != 0, err
}

func (s *Store) syncSearchIndex(ctx context.Context) error {
	return s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		return syncSearchIndexTx(ctx, tx)
	})
}

func querySearchTx(ctx context.Context, db sqlite.DBTX, query string) ([]domain.SearchResult, error) {
	results := []domain.SearchResult{}
	match := safeFTSQuery(query)
	if match == "" {
		return results, nil
	}
	rows, err := db.QueryContext(ctx, `SELECT s.type,s.parent_id,COALESCE(parent.title,''),s.workspace_id,s.workspace_title,s.note_id,s.note_title,s.block_id,s.title,s.content
FROM workspace_search s LEFT JOIN projects parent ON parent.id=s.parent_id
WHERE workspace_search MATCH ? ORDER BY bm25(workspace_search) LIMIT 100`, match)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	seenNotes := map[string]bool{}
	noteIDs := []string{}
	for rows.Next() {
		var kind, parentID, parentTitle, workspaceID, workspaceTitle, noteID, noteTitle, blockID, title, content string
		if err := rows.Scan(&kind, &parentID, &parentTitle, &workspaceID, &workspaceTitle, &noteID, &noteTitle, &blockID, &title, &content); err != nil {
			return nil, err
		}
		if kind == "note" {
			if seenNotes[noteID] {
				continue
			}
			seenNotes[noteID] = true
			if noteID != "" {
				noteIDs = append(noteIDs, noteID)
			}
		}
		result := domain.SearchResult{
			Type: kind, ParentTitle: parentTitle,
			WorkspaceID: workspaceID, WorkspaceTitle: workspaceTitle, NoteID: noteID, Excerpt: title,
		}
		if parentID != "" {
			val := parentID
			result.ParentID = &val
		}
		if kind == "note" {
			result.InstanceID = blockID
			result.Title = noteTitle
			result.Excerpt = searchSnippet(content, query, domain.MaxExcerptRunes)
			if result.Excerpt == "" {
				result.Excerpt = noteTitle
			}
		}
		results = append(results, result)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}

	if len(noteIDs) > 0 {
		placementsByNote, err := loadLivePlacementsByNoteIDsTx(ctx, db, noteIDs)
		if err != nil {
			return nil, err
		}
		for i := range results {
			if results[i].Type != "note" {
				continue
			}
			placements := placementsByNote[results[i].NoteID]
			results[i].PlacementCount = len(placements)
			if len(placements) > 0 {
				results[i].WorkspaceID = placements[0].workspaceID
				results[i].WorkspaceTitle = placements[0].workspaceTitle
				results[i].InstanceID = placements[0].instanceID
			} else {
				results[i].WorkspaceID = ""
				results[i].WorkspaceTitle = ""
				results[i].InstanceID = ""
			}
		}
	}
	return results, nil
}

func queryFTSMatchedNoteIDsTx(ctx context.Context, db sqlite.DBTX, query string) (map[string]bool, error) {
	match := safeFTSQuery(query)
	if match == "" {
		return nil, nil
	}
	rows, err := db.QueryContext(ctx, `SELECT DISTINCT note_id FROM workspace_search WHERE type='note' AND workspace_search MATCH ?`, match)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	matched := map[string]bool{}
	for rows.Next() {
		var noteID string
		if err := rows.Scan(&noteID); err != nil {
			return nil, err
		}
		if noteID != "" {
			matched[noteID] = true
		}
	}
	return matched, rows.Err()
}

// advanceCanvasSearchRevisionTx marks workspace search metadata stale whenever
// its canvas snapshot changes while still updating workspace_search_meta inside
// the active canvas transaction.
func advanceCanvasSearchRevisionTx(ctx context.Context, tx sqlite.DBTX, workspaceID string) error {
	_, err := tx.ExecContext(ctx, `UPDATE workspace_search_meta SET version=0 WHERE workspace_id=?`, workspaceID)
	return err
}

func invalidateNotesInWorkspaceSearchTx(ctx context.Context, tx sqlite.DBTX, workspaceID string) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM canvas_note_search_meta
WHERE note_id IN (SELECT note_id FROM canvas_note_instances WHERE workspace_id=?)`, workspaceID)
	return err
}

func invalidateNoteSearchTx(ctx context.Context, tx sqlite.DBTX, noteID string) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM canvas_note_search_meta WHERE note_id=?`, noteID)
	return err
}

func replaceWorkspaceSearchTx(ctx context.Context, tx sqlite.DBTX, value staleSearchWorkspace) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM workspace_search WHERE workspace_id=?`, value.id); err != nil {
		return err
	}
	if err := invalidateNotesInWorkspaceSearchTx(ctx, tx, value.id); err != nil {
		return err
	}
	var canvasState string
	if err := tx.QueryRowContext(ctx, `SELECT canvas_state FROM workspace_canvas WHERE workspace_id=?`, value.id).Scan(&canvasState); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	canvasContent := extractCanvasSearchContent(canvasState)
	if _, err := tx.ExecContext(ctx, `INSERT INTO workspace_search(type,parent_id,workspace_id,workspace_title,note_id,note_title,block_id,title,content) VALUES ('workspace',?,?,?,?,?,?,?,?)`, value.parentID, value.id, value.title, "", "", "", value.title, canvasContent); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO workspace_search_meta(workspace_id,version,parent_id,title) VALUES (?,?,?,?)
ON CONFLICT(workspace_id) DO UPDATE SET version=excluded.version,parent_id=excluded.parent_id,title=excluded.title`, value.id, value.version, value.parentID, value.title)
	return err
}

func syncCanvasNotesSearchTx(ctx context.Context, tx sqlite.DBTX) error {
	rows, err := tx.QueryContext(ctx, `
SELECT n.id,COALESCE(i.id,''),COALESCE(i.workspace_id,''),COALESCE(p.title,''),COALESCE(p.parent_id,''),n.document_state
FROM canvas_notes n
LEFT JOIN canvas_note_search_meta m ON m.note_id=n.id
LEFT JOIN canvas_note_instances i ON i.note_id=n.id
LEFT JOIN projects p ON p.id=i.workspace_id
WHERE n.deleted_at IS NULL AND (m.note_id IS NULL OR m.revision<>n.revision OR m.updated_at<>`+noteSearchMetaStampSQL+`)
ORDER BY n.updated_at DESC, n.id ASC, CASE WHEN p.id IS NULL THEN 1 ELSE 0 END ASC, p.updated_at DESC, i.created_at ASC, i.id ASC`)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	placements := []staleNotePlacement{}
	staleNoteIDs := []string{}
	seenNoteIDs := map[string]bool{}
	for rows.Next() {
		var item staleNotePlacement
		if err := rows.Scan(&item.noteID, &item.instanceID, &item.workspaceID, &item.workspaceTitle, &item.parentID, &item.document); err != nil {
			return err
		}
		if !seenNoteIDs[item.noteID] {
			seenNoteIDs[item.noteID] = true
			staleNoteIDs = append(staleNoteIDs, item.noteID)
			placements = append(placements, item)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}

	transcriptTextByNote, err := loadTranscriptSearchTextByNoteIDsTx(ctx, tx, staleNoteIDs)
	if err != nil {
		return err
	}
	// Extracted source (PDF) text searches like transcript text while it matches the asset bytes.
	if err := mergeSourceSearchTextTx(ctx, tx, staleNoteIDs, transcriptTextByNote); err != nil {
		return err
	}
	tagsByNote, err := loadTagsByNoteIDsTx(ctx, tx, staleNoteIDs)
	if err != nil {
		return err
	}
	propTextByNote, err := loadCardPropertySearchTextByNoteIDsTx(ctx, tx, staleNoteIDs)
	if err != nil {
		return err
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM workspace_search WHERE type='note' AND note_id NOT IN (SELECT id FROM canvas_notes WHERE deleted_at IS NULL)`); err != nil {
		return err
	}
	for _, noteID := range staleNoteIDs {
		if _, err := tx.ExecContext(ctx, `DELETE FROM workspace_search WHERE type='note' AND note_id=?`, noteID); err != nil {
			return err
		}
	}
	for _, item := range placements {
		parsed := domain.SummarizeDocument(json.RawMessage(item.document))
		content := buildNoteSearchContent(parsed.PlainText, transcriptTextByNote[item.noteID], tagsByNote[item.noteID], propTextByNote[item.noteID])
		if _, err := tx.ExecContext(ctx, `INSERT INTO workspace_search(type,parent_id,workspace_id,workspace_title,note_id,note_title,block_id,title,content) VALUES ('note',?,?,?,?,?,?,?,?)`, item.parentID, item.workspaceID, item.workspaceTitle, item.noteID, parsed.Label, item.instanceID, parsed.Label, content); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM canvas_note_search_meta WHERE note_id NOT IN (SELECT id FROM canvas_notes WHERE deleted_at IS NULL)`); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO canvas_note_search_meta(note_id,revision,updated_at)
SELECT n.id,n.revision,`+noteSearchMetaStampSQL+` FROM canvas_notes n
LEFT JOIN canvas_note_search_meta m ON m.note_id=n.id
WHERE n.deleted_at IS NULL AND (m.note_id IS NULL OR m.revision<>n.revision OR m.updated_at<>`+noteSearchMetaStampSQL+`)
ON CONFLICT(note_id) DO UPDATE SET revision=excluded.revision,updated_at=excluded.updated_at`)
	return err
}

func buildNoteSearchContent(plainText, transcriptText string, tags []domain.Tag, propText string) string {
	var parts []string
	if plainText != "" {
		parts = append(parts, plainText)
	}
	if transcriptText != "" {
		parts = append(parts, transcriptText)
	}
	if len(tags) > 0 {
		tagNames := make([]string, 0, len(tags))
		for _, tag := range tags {
			if name := strings.TrimSpace(tag.Name); name != "" {
				tagNames = append(tagNames, name)
			}
		}
		if len(tagNames) > 0 {
			parts = append(parts, strings.Join(tagNames, " "))
		}
	}
	if propText != "" {
		parts = append(parts, propText)
	}
	return strings.Join(parts, "\n")
}

func loadTranscriptSearchTextByNoteIDsTx(ctx context.Context, tx sqlite.DBTX, noteIDs []string) (map[string]string, error) {
	result := make(map[string]string, len(noteIDs))
	if len(noteIDs) == 0 {
		return result, nil
	}
	const chunkSize = 200
	for start := 0; start < len(noteIDs); start += chunkSize {
		chunk := noteIDs[start:min(start+chunkSize, len(noteIDs))]
		placeholders := strings.Repeat("?,", len(chunk)-1) + "?"
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		if err := func() error {
			rows, err := tx.QueryContext(ctx, `SELECT note_id, segments_json FROM note_transcripts WHERE note_id IN (`+placeholders+`)`, args...)
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var noteID, segJSON string
				if err := rows.Scan(&noteID, &segJSON); err != nil {
					return err
				}
				var segs []domain.TranscriptSegment
				if err := json.Unmarshal([]byte(segJSON), &segs); err != nil {
					continue
				}
				var lines []string
				for _, seg := range segs {
					if trimmed := strings.TrimSpace(seg.Text); trimmed != "" {
						lines = append(lines, trimmed)
					}
				}
				if len(lines) > 0 {
					result[noteID] = strings.Join(lines, "\n")
				}
			}
			return rows.Err()
		}(); err != nil {
			return nil, err
		}
	}
	return result, nil
}

func loadCardPropertySearchTextByNoteIDsTx(ctx context.Context, tx sqlite.DBTX, noteIDs []string) (map[string]string, error) {
	result := make(map[string]string, len(noteIDs))
	if len(noteIDs) == 0 {
		return result, nil
	}
	termsByNote := make(map[string][]string, len(noteIDs))
	const chunkSize = 200
	for start := 0; start < len(noteIDs); start += chunkSize {
		chunk := noteIDs[start:min(start+chunkSize, len(noteIDs))]
		placeholders := strings.Repeat("?,", len(chunk)-1) + "?"
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		if err := func() error {
			rows, err := tx.QueryContext(ctx, `
				SELECT cpv.note_id, tp.name, tp.kind, tp.options_json, cpv.value_json
				FROM card_property_values cpv
				INNER JOIN tag_properties tp ON tp.id = cpv.property_id
				INNER JOIN note_tags nt ON nt.note_id = cpv.note_id AND nt.tag_id = tp.tag_id
				WHERE cpv.note_id IN (`+placeholders+`)
				ORDER BY tp.tag_id ASC, tp.sort_order ASC, tp.created_at ASC, tp.id ASC
			`, args...)
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var noteID, propName, kind, optJSON, valJSON string
				if err := rows.Scan(&noteID, &propName, &kind, &optJSON, &valJSON); err != nil {
					return err
				}
				terms := extractCardPropertySearchTerms(propName, kind, optJSON, valJSON)
				if len(terms) > 0 {
					termsByNote[noteID] = append(termsByNote[noteID], terms...)
				}
			}
			return rows.Err()
		}(); err != nil {
			return nil, err
		}
	}
	for noteID, terms := range termsByNote {
		result[noteID] = strings.Join(terms, " ")
	}
	return result, nil
}

func extractCardPropertySearchTerms(propName, kind, optJSON, valJSON string) []string {
	var parsed any
	if err := json.Unmarshal([]byte(valJSON), &parsed); err != nil || parsed == nil {
		return nil
	}
	optLabels := map[string]string{}
	if (kind == "select" || kind == "multi_select") && strings.TrimSpace(optJSON) != "" {
		var opts []domain.TagPropertyOption
		if json.Unmarshal([]byte(optJSON), &opts) == nil {
			for _, opt := range opts {
				if opt.ID != "" && strings.TrimSpace(opt.Label) != "" {
					optLabels[opt.ID] = strings.TrimSpace(opt.Label)
				}
			}
		}
	}
	var out []string
	appendOptionOrRaw := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		if label := optLabels[trimmed]; label != "" {
			out = append(out, label)
			return
		}
		out = append(out, trimmed)
	}
	switch v := parsed.(type) {
	case string:
		appendOptionOrRaw(v)
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok {
				appendOptionOrRaw(s)
			}
		}
	case float64:
		out = append(out, strconv.FormatFloat(v, 'f', -1, 64))
	case bool:
		if v {
			if trimmedName := strings.TrimSpace(propName); trimmedName != "" {
				out = append(out, trimmedName)
			}
			out = append(out, "true")
		}
	}
	return out
}

func extractCanvasSearchContent(rawCanvasState string) string {
	trimmedJSON := strings.TrimSpace(rawCanvasState)
	if trimmedJSON == "" {
		return ""
	}
	var outer struct {
		Data struct {
			Elements []json.RawMessage `json:"elements"`
			Mindmaps json.RawMessage   `json:"notespaceMindmaps"`
		} `json:"data"`
		Elements []json.RawMessage `json:"elements"`
		Mindmaps json.RawMessage   `json:"notespaceMindmaps"`
	}
	if err := json.Unmarshal([]byte(trimmedJSON), &outer); err != nil {
		return ""
	}
	elements := outer.Data.Elements
	if len(elements) == 0 {
		elements = outer.Elements
	}
	var mindmaps []json.RawMessage
	if len(outer.Data.Mindmaps) > 0 {
		_ = json.Unmarshal(outer.Data.Mindmaps, &mindmaps)
	}
	if len(mindmaps) == 0 && len(outer.Mindmaps) > 0 {
		_ = json.Unmarshal(outer.Mindmaps, &mindmaps)
	}
	if len(elements) == 0 && len(mindmaps) == 0 {
		return ""
	}
	type canvasElem struct {
		Type       string `json:"type"`
		IsDeleted  bool   `json:"isDeleted"`
		Text       string `json:"text"`
		Name       string `json:"name"`
		CustomData struct {
			Mindmap struct {
				Label string `json:"label"`
			} `json:"notespaceMindmap"`
			Connection struct {
				Label string `json:"label"`
			} `json:"notespaceConnection"`
			ConnectionLabel string `json:"notespaceConnectionLabel"`
			CodeBlock       struct {
				Code string `json:"code"`
			} `json:"notespaceCodeBlock"`
		} `json:"customData"`
	}
	var chunks []string
	for _, rawElem := range elements {
		var el canvasElem
		if err := json.Unmarshal(rawElem, &el); err != nil || el.IsDeleted {
			continue
		}
		if el.Type == "text" {
			if txt := strings.TrimSpace(el.Text); txt != "" {
				chunks = append(chunks, txt)
			}
		}
		if el.Type == "frame" || el.Type == "magicframe" {
			if name := strings.TrimSpace(el.Name); name != "" {
				chunks = append(chunks, name)
			}
		}
		if label := strings.TrimSpace(el.CustomData.Mindmap.Label); label != "" {
			chunks = append(chunks, label)
		}
		connLabel := strings.TrimSpace(el.CustomData.Connection.Label)
		legacyConnLabel := strings.TrimSpace(el.CustomData.ConnectionLabel)
		if connLabel != "" {
			chunks = append(chunks, connLabel)
		}
		if legacyConnLabel != "" && legacyConnLabel != connLabel {
			chunks = append(chunks, legacyConnLabel)
		}
		if code := strings.TrimSpace(el.CustomData.CodeBlock.Code); code != "" {
			chunks = append(chunks, code)
		}
	}
	type nativeMindmap struct {
		Nodes []struct {
			Text string `json:"text"`
			Note string `json:"note"`
		} `json:"nodes"`
	}
	for _, rawMindmap := range mindmaps {
		var mm nativeMindmap
		if err := json.Unmarshal(rawMindmap, &mm); err != nil {
			continue
		}
		for _, node := range mm.Nodes {
			if txt := strings.TrimSpace(node.Text); txt != "" {
				chunks = append(chunks, txt)
			}
			if note := strings.TrimSpace(node.Note); note != "" {
				chunks = append(chunks, note)
			}
		}
	}
	return strings.Join(chunks, "\n")
}

func syncSearchIndexTx(ctx context.Context, tx sqlite.DBTX) error {
	rows, err := tx.QueryContext(ctx, `SELECT p.id,COALESCE(p.parent_id,''),p.title,p.version
FROM projects p LEFT JOIN workspace_search_meta m ON m.workspace_id=p.id
WHERE m.workspace_id IS NULL OR m.version<>p.version OR m.parent_id<>COALESCE(p.parent_id,'') OR m.title<>p.title`)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	stale := []staleSearchWorkspace{}
	for rows.Next() {
		var value staleSearchWorkspace
		if err := rows.Scan(&value.id, &value.parentID, &value.title, &value.version); err != nil {
			return err
		}
		stale = append(stale, value)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM canvas_note_search_meta WHERE note_id IN (SELECT DISTINCT note_id FROM workspace_search WHERE type='note' AND workspace_id<>'' AND workspace_id NOT IN (SELECT id FROM projects))`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM workspace_search WHERE workspace_id<>'' AND workspace_id NOT IN (SELECT id FROM projects)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM workspace_search_meta WHERE workspace_id NOT IN (SELECT id FROM projects)`); err != nil {
		return err
	}
	for _, value := range stale {
		if err := replaceWorkspaceSearchTx(ctx, tx, value); err != nil {
			return err
		}
	}
	return syncCanvasNotesSearchTx(ctx, tx)
}

func searchTerms(query string) []string {
	return strings.FieldsFunc(strings.TrimSpace(query), func(r rune) bool {
		return r != '_' && !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
}

// searchSnippet keeps a result payload bounded: short content is returned whole, longer content is cut to a
// window of at most limit runes that starts shortly before the earliest query term (or at the start when no
// term is found literally, e.g. a diacritic-folded match), with an ellipsis on every cut side.
func searchSnippet(content, query string, limit int) string {
	runes := []rune(content)
	if len(runes) <= limit {
		return content
	}
	folded := make([]rune, len(runes))
	for i, r := range runes {
		folded[i] = unicode.ToLower(r)
	}
	at := -1
	for _, term := range searchTerms(query) {
		needle := []rune(strings.ToLower(term))
		for i := 0; i+len(needle) <= len(folded) && (at < 0 || i < at); i++ {
			if string(folded[i:i+len(needle)]) == string(needle) {
				at = i
				break
			}
		}
	}
	begin := 0
	if at > 0 {
		begin = max(0, at-limit/4)
	}
	end := min(len(runes), begin+limit)
	begin = max(0, end-limit)
	out := strings.TrimSpace(string(runes[begin:end]))
	if begin > 0 {
		out = "…" + out
	}
	if end < len(runes) {
		out += "…"
	}
	return out
}

func safeFTSQuery(query string) string {
	terms := searchTerms(query)
	parts := make([]string, 0, len(terms))
	for _, term := range terms {
		if term != "" {
			parts = append(parts, `"`+term+`"*`)
		}
	}
	return strings.Join(parts, " AND ")
}
