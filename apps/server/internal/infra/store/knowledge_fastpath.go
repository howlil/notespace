package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

func shouldTryDirectScopeBypass(req domain.RetrieveRequest) bool {
	if !domain.HasHolisticScopeIntent(req.Query) {
		return false
	}
	switch req.Scope.Mode {
	case domain.ScopeSelected, domain.ScopeWhiteboard:
		return true
	case domain.ScopeHybrid:
		return len(req.Scope.NoteIDs) > 0 || req.Scope.WorkspaceID != ""
	default:
		return false
	}
}

func loadDirectScopeChunksTx(ctx context.Context, tx sqlite.DBTX, req domain.RetrieveRequest) ([]domain.EvidenceChunk, bool, error) {
	scopeWhere, scopeArgs := buildScopeWhereClause(req.Scope)
	var chunkCount int
	var totalChars int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(1), COALESCE(SUM(length(c.content)), 0)
		FROM knowledge_chunks c
		WHERE `+scopeWhere, scopeArgs...).Scan(&chunkCount, &totalChars); err != nil {
		return nil, false, err
	}
	maxChunks := max(req.Limit, domain.DirectScopeMaxChunks)
	if chunkCount == 0 || chunkCount > maxChunks || totalChars > domain.DirectScopeMaxChars {
		return nil, false, nil
	}

	rows, err := tx.QueryContext(ctx, `
		SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
			c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
			c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
		FROM knowledge_chunks c
		WHERE `+scopeWhere+`
		ORDER BY c.note_id ASC, c.workspace_id ASC, c.ordinal ASC, c.id ASC`, scopeArgs...)
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = rows.Close() }()

	out := make([]domain.EvidenceChunk, 0, chunkCount+1)
	if req.Scope.WorkspaceID != "" && len(req.Scope.NoteIDs) == 0 {
		if wbOverview, ok := loadWhiteboardOverviewChunkTx(ctx, tx, req.Scope.WorkspaceID); ok {
			out = append(out, wbOverview)
		}
	}
	for rows.Next() {
		var ev domain.EvidenceChunk
		var blockIDsJSON, headingPathJSON string
		if err := rows.Scan(
			&ev.ChunkID, &ev.SourceKind, &ev.WorkspaceID, &ev.NoteID, &ev.ElementID,
			&blockIDsJSON, &headingPathJSON, &ev.PageNumber, &ev.StartSeconds, &ev.EndSeconds,
			&ev.Title, &ev.Content, &ev.ContentHash, &ev.SourceRevision, &ev.SourceSHA256,
		); err != nil {
			return nil, false, err
		}
		_ = json.Unmarshal([]byte(blockIDsJSON), &ev.BlockIDs)
		_ = json.Unmarshal([]byte(headingPathJSON), &ev.HeadingPath)
		if ev.HeadingPath == nil {
			ev.HeadingPath = []string{}
		}
		ev.EvidenceID = fmt.Sprintf("E%d", len(out)+1)
		ev.Score = 1.0
		ev.Signals = []string{"direct_scope"}
		out = append(out, ev)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	for i := range out {
		out[i].EvidenceID = fmt.Sprintf("E%d", i+1)
	}
	return out, true, nil
}

func loadWorkspaceChildBoardTitlesTx(ctx context.Context, tx sqlite.DBTX, workspaceID string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT title FROM projects WHERE parent_id = ? ORDER BY title ASC, id ASC`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var title string
		if err := rows.Scan(&title); err != nil {
			return nil, err
		}
		if t := strings.TrimSpace(title); t != "" {
			out = append(out, t)
		}
	}
	return out, rows.Err()
}

func loadOutlineScopeChunksTx(ctx context.Context, tx sqlite.DBTX, req domain.RetrieveRequest, intent domain.QueryIntent, isHolistic bool) ([]domain.EvidenceChunk, error) {
	scopeWhere, scopeArgs := buildScopeWhereClause(req.Scope)
	extraWhere := ""
	args := append([]any(nil), scopeArgs...)

	if len(intent.Tags) > 0 {
		placeholders := strings.Repeat("?,", len(intent.Tags)-1) + "?"
		extraWhere += ` AND c.note_id IN (SELECT nt.note_id FROM note_tags nt INNER JOIN tags t ON t.id = nt.tag_id WHERE LOWER(t.name) IN (` + placeholders + `))`
		for _, tag := range intent.Tags {
			args = append(args, tag)
		}
	}
	if intent.DateFrom != "" && intent.DateTo != "" {
		extraWhere += ` AND c.note_id IN (
			SELECT n.id FROM canvas_notes n
			LEFT JOIN journal_entries je ON je.note_id = n.id
			WHERE n.deleted_at IS NULL AND (
				(je.journal_date >= ? AND je.journal_date <= ?)
				OR (substr(n.updated_at, 1, 10) >= ? AND substr(n.updated_at, 1, 10) <= ?)
			)
		)`
		args = append(args, intent.DateFrom, intent.DateTo, intent.DateFrom, intent.DateTo)
	}

	out := make([]domain.EvidenceChunk, 0, req.Limit)

	// On single-PDF holistic queries (e.g. "ringkas masing-masing chapter di buku ini"),
	// load the PDF's TOC (pdf_overview) + active page + highlights + evenly sampled chapter passages
	// rather than only ordinal = 0 (cover page).
	if isHolistic && isSingleSelectedNote(req.Scope) && len(intent.Tags) == 0 && intent.DateFrom == "" {
		noteID := req.Scope.NoteIDs[0]
		if hasPDFSourceChunksTx(ctx, tx, noteID) {
			return loadPDFOutlineAndChapterSampleTx(ctx, tx, noteID, req.Scope.ActivePage, max(req.Limit, 12))
		}
	}

	// On Whiteboard holistic queries (e.g. "jelaskan saya ini apa ya" / "mulai belajar dari mana"),
	// prepend the live L1 Whiteboard Structural Manifest (Sections -> Cards, arrows, sub-boards).
	isWhiteboardScoped := req.Scope.Mode == domain.ScopeWhiteboard ||
		(req.Scope.Mode == domain.ScopeHybrid && req.Scope.WorkspaceID != "" && len(req.Scope.NoteIDs) == 0)
	if isHolistic && isWhiteboardScoped && req.Scope.WorkspaceID != "" {
		if wbChunk, ok := loadWhiteboardOverviewChunkTx(ctx, tx, req.Scope.WorkspaceID); ok {
			out = append(out, wbChunk)
		}
	}

	// On global Library / unscoped Hybrid holistic queries (e.g. from /map), prepend the live
	// L0 Global Knowledge Map manifest so AI understands the full Workspace hierarchy and can
	// guide the learner to the right board.
	isGlobalUnscoped := req.Scope.Mode == domain.ScopeLibrary ||
		(req.Scope.Mode == domain.ScopeHybrid && req.Scope.WorkspaceID == "" && len(req.Scope.NoteIDs) == 0)
	if isHolistic && isGlobalUnscoped && len(intent.Tags) == 0 && intent.DateFrom == "" {
		if mapChunk, ok := loadGlobalMapOverviewChunkTx(ctx, tx); ok {
			out = append(out, mapChunk)
		}
	}

	remaining := req.Limit - len(out)
	if remaining <= 0 {
		for i := range out {
			out[i].EvidenceID = fmt.Sprintf("E%d", i+1)
		}
		return out, nil
	}
	args = append(args, remaining)

	// Prioritize L1 board_overview first, then canvas structural chunks, then note ordinal=0 outlines.
	rows, err := tx.QueryContext(ctx, `
		SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
			c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
			c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
		FROM knowledge_chunks c
		WHERE `+scopeWhere+` AND c.ordinal = 0`+extraWhere+`
		ORDER BY
			CASE WHEN c.element_id = 'board_overview' THEN 0 WHEN c.note_id = '' THEN 1 ELSE 2 END ASC,
			c.updated_at DESC,
			c.id ASC
		LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	for rows.Next() {
		var ev domain.EvidenceChunk
		var blockIDsJSON, headingPathJSON string
		if err := rows.Scan(
			&ev.ChunkID, &ev.SourceKind, &ev.WorkspaceID, &ev.NoteID, &ev.ElementID,
			&blockIDsJSON, &headingPathJSON, &ev.PageNumber, &ev.StartSeconds, &ev.EndSeconds,
			&ev.Title, &ev.Content, &ev.ContentHash, &ev.SourceRevision, &ev.SourceSHA256,
		); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(blockIDsJSON), &ev.BlockIDs)
		_ = json.Unmarshal([]byte(headingPathJSON), &ev.HeadingPath)
		if ev.HeadingPath == nil {
			ev.HeadingPath = []string{}
		}
		ev.Score = 0.85
		ev.Signals = []string{"outline_scope"}
		out = append(out, ev)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		out[i].EvidenceID = fmt.Sprintf("E%d", i+1)
	}
	return out, nil
}

func loadWhiteboardOverviewChunkTx(ctx context.Context, tx sqlite.DBTX, workspaceID string) (domain.EvidenceChunk, bool) {
	var title, canvasJSON string
	var canvasVer int
	if err := tx.QueryRowContext(ctx, `
		SELECT p.title, COALESCE(wc.version, 0), COALESCE(wc.canvas_state, '')
		FROM projects p
		LEFT JOIN workspace_canvas wc ON wc.workspace_id = p.id
		WHERE p.id = ?`, workspaceID).Scan(&title, &canvasVer, &canvasJSON); err != nil {
		return domain.EvidenceChunk{}, false
	}
	noteLabels, err := loadWorkspacePlacedNoteLabelsTx(ctx, tx, workspaceID)
	if err != nil {
		noteLabels = map[string]string{}
	}
	childBoards, err := loadWorkspaceChildBoardTitlesTx(ctx, tx, workspaceID)
	if err != nil {
		childBoards = nil
	}
	return domain.BuildWhiteboardOverviewChunk(workspaceID, title, canvasVer, canvasJSON, noteLabels, childBoards)
}

// loadGlobalMapOverviewChunkTx builds a live L0 Global Knowledge Map structural manifest
// from the projects hierarchy, placed card counts, and map_canvas so AI understands /map.
func loadGlobalMapOverviewChunkTx(ctx context.Context, tx sqlite.DBTX) (domain.EvidenceChunk, bool) {
	type wsRow struct {
		id        string
		title     string
		parentID  string
		cardCount int
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT p.id, p.title, COALESCE(p.parent_id, ''),
			COALESCE((SELECT COUNT(1) FROM canvas_note_instances i INNER JOIN canvas_notes n ON n.id=i.note_id WHERE i.workspace_id=p.id AND n.deleted_at IS NULL), 0)
		FROM projects p
		ORDER BY p.parent_id ASC, p.title ASC, p.id ASC
		LIMIT 80`)
	if err != nil {
		return domain.EvidenceChunk{}, false
	}
	defer func() { _ = rows.Close() }()

	var all []wsRow
	childrenByParent := map[string][]wsRow{}
	byID := map[string]wsRow{}
	for rows.Next() {
		var r wsRow
		if rows.Scan(&r.id, &r.title, &r.parentID, &r.cardCount) == nil {
			all = append(all, r)
			byID[r.id] = r
			childrenByParent[r.parentID] = append(childrenByParent[r.parentID], r)
		}
	}
	if len(all) == 0 {
		return domain.EvidenceChunk{}, false
	}

	var lines []string
	lines = append(lines, "Global Knowledge Map (/map) â€” Workspaces & Hierarchy:")
	visited := map[string]bool{}
	var walk func(parentID string, depth int)
	walk = func(parentID string, depth int) {
		if depth > 4 {
			return
		}
		indent := strings.Repeat("  ", depth)
		for _, ws := range childrenByParent[parentID] {
			if visited[ws.id] {
				continue
			}
			visited[ws.id] = true
			lines = append(lines, fmt.Sprintf("%s- %s (%d cards)", indent, strings.TrimSpace(ws.title), ws.cardCount))
			walk(ws.id, depth+1)
		}
	}
	walk("", 0)
	for _, ws := range all {
		if !visited[ws.id] {
			lines = append(lines, fmt.Sprintf("- %s (%d cards)", strings.TrimSpace(ws.title), ws.cardCount))
		}
	}

	// Include top tags across the library for macro-level orientation.
	tagRows, tagErr := tx.QueryContext(ctx, `
		SELECT t.name, COUNT(nt.note_id) AS cnt
		FROM tags t
		INNER JOIN note_tags nt ON nt.tag_id = t.id
		INNER JOIN canvas_notes n ON n.id = nt.note_id AND n.deleted_at IS NULL
		GROUP BY t.id
		ORDER BY cnt DESC, t.name ASC
		LIMIT 12`)
	if tagErr == nil {
		var tagParts []string
		for tagRows.Next() {
			var name string
			var cnt int
			if tagRows.Scan(&name, &cnt) == nil && name != "" {
				tagParts = append(tagParts, fmt.Sprintf("#%s (%d)", name, cnt))
			}
		}
		_ = tagRows.Close()
		if len(tagParts) > 0 {
			lines = append(lines, "Top Tags: "+strings.Join(tagParts, ", "))
		}
	}

	content := domain.TruncateRunes(strings.Join(lines, "\n"), 2400)
	firstWS := all[0]
	return domain.EvidenceChunk{
		ChunkID:     "map_overview",
		SourceKind:  domain.ChunkKindCanvasText,
		WorkspaceID: firstWS.id,
		ElementID:   "map_overview",
		Title:       "Global Knowledge Map",
		HeadingPath: []string{"Map", "Workspaces"},
		Content:     content,
		Score:       0.95,
		Signals:     []string{"map_overview"},
	}, true
}

func isSingleSelectedNote(scope domain.RetrievalScope) bool {
	return len(scope.NoteIDs) == 1 && (scope.Mode == domain.ScopeSelected || scope.Mode == domain.ScopeHybrid)
}

func hasPDFSourceChunksTx(ctx context.Context, tx sqlite.DBTX, noteID string) bool {
	var count int
	err := tx.QueryRowContext(ctx, `
		SELECT COUNT(1) FROM knowledge_chunks
		WHERE note_id = ? AND source_kind = ?`, noteID, domain.ChunkKindSourcePDF).Scan(&count)
	return err == nil && count > 0
}

func noteHasUnindexedPDFSourceTx(ctx context.Context, tx sqlite.DBTX, noteID string) bool {
	var docStr string
	var kind string
	if err := tx.QueryRowContext(ctx, `
		SELECT kind, document_state FROM canvas_notes WHERE id = ? AND deleted_at IS NULL`, noteID).Scan(&kind, &docStr); err != nil {
		return false
	}
	lower := strings.ToLower(docStr)
	isPDFCard := kind == "source" ||
		strings.Contains(lower, ".pdf") ||
		strings.Contains(lower, "application/pdf") ||
		strings.Contains(lower, `"kind":"pdf"`) ||
		strings.Contains(lower, `"mediakind":"pdf"`)
	if !isPDFCard {
		return false
	}
	return !hasPDFSourceChunksTx(ctx, tx, noteID)
}

func scanKnowledgeEvidenceRows(rows *sql.Rows, score float64, signal string) ([]domain.EvidenceChunk, error) {
	var out []domain.EvidenceChunk
	for rows.Next() {
		var ev domain.EvidenceChunk
		var blockIDsJSON, headingPathJSON string
		if err := rows.Scan(
			&ev.ChunkID, &ev.SourceKind, &ev.WorkspaceID, &ev.NoteID, &ev.ElementID,
			&blockIDsJSON, &headingPathJSON, &ev.PageNumber, &ev.StartSeconds, &ev.EndSeconds,
			&ev.Title, &ev.Content, &ev.ContentHash, &ev.SourceRevision, &ev.SourceSHA256,
		); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(blockIDsJSON), &ev.BlockIDs)
		_ = json.Unmarshal([]byte(headingPathJSON), &ev.HeadingPath)
		if ev.HeadingPath == nil {
			ev.HeadingPath = []string{}
		}
		ev.Score = score
		ev.Signals = []string{signal}
		out = append(out, ev)
	}
	return out, rows.Err()
}

// loadActivePageChunksTx retrieves the PDF overview (TOC) plus chunks on [activePage-1 .. activePage+1]
// and any user highlights on those pages so "jelaskan halaman ini" answers accurately.
// loadPageRangeChunksTx retrieves chunks for an explicitly requested PDF page or page range
// (expanding Â±1 adjacent page for a single page so split paragraphs stay intact) plus highlights
// and the PDF TOC overview chunk for chapter orientation.
func loadPageRangeChunksTx(ctx context.Context, tx sqlite.DBTX, noteID string, startPage, endPage, limit int) ([]domain.EvidenceChunk, error) {
	if startPage == endPage {
		chunks, err := loadActivePageChunksTx(ctx, tx, noteID, startPage, limit)
		if err != nil {
			return nil, err
		}
		for i := range chunks {
			chunks[i].Signals = []string{"explicit_page"}
		}
		return chunks, nil
	}
	if limit <= 0 {
		limit = 10
	}
	out := make([]domain.EvidenceChunk, 0, limit)
	seen := map[string]bool{}

	rows, err := tx.QueryContext(ctx, `
		SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
			c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
			c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
		FROM knowledge_chunks c
		WHERE c.note_id = ? AND c.source_kind = ? AND c.element_id <> 'pdf_overview'
			AND c.page_number BETWEEN ? AND ?
		ORDER BY c.page_number ASC, c.ordinal ASC, c.id ASC
		LIMIT ?`, noteID, domain.ChunkKindSourcePDF, startPage, endPage, max(limit-1, 4))
	if err != nil {
		return nil, err
	}
	pageChunks, err := scanKnowledgeEvidenceRows(rows, 1.0, "explicit_page")
	_ = rows.Close()
	if err != nil {
		return nil, err
	}
	for _, ev := range pageChunks {
		seen[ev.ChunkID] = true
		out = append(out, ev)
	}
	if len(out) == 0 {
		return nil, nil
	}
	if len(out) < limit {
		ovRows, ovErr := tx.QueryContext(ctx, `
			SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
				c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
				c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
			FROM knowledge_chunks c
			WHERE c.note_id = ? AND c.element_id = 'pdf_overview'
			LIMIT 1`, noteID)
		if ovErr == nil {
			ovs, scanErr := scanKnowledgeEvidenceRows(ovRows, 0.85, "explicit_page")
			_ = ovRows.Close()
			if scanErr == nil {
				for _, ev := range ovs {
					if !seen[ev.ChunkID] && len(out) < limit {
						seen[ev.ChunkID] = true
						out = append(out, ev)
					}
				}
			}
		}
	}
	for i := range out {
		out[i].EvidenceID = fmt.Sprintf("E%d", i+1)
	}
	return out, nil
}

// loadPDFChapterChunksTx resolves an explicit chapter/bab number from the PDF's stored TOC
// outline and returns pdf_overview + evenly stratified passages across that chapter's page range.
func loadPDFChapterChunksTx(ctx context.Context, tx sqlite.DBTX, noteID string, chapterNum, limit int) ([]domain.EvidenceChunk, int, int, error) {
	var pagesJSON string
	var pageCount int
	err := tx.QueryRowContext(ctx, `SELECT pages_json, page_count FROM note_source_texts WHERE note_id = ?`, noteID).Scan(&pagesJSON, &pageCount)
	if err != nil {
		return nil, 0, 0, nil
	}
	_, outline := decodeSourceTextPages(pagesJSON)
	if len(outline) == 0 {
		return nil, 0, 0, nil
	}

	numPrefix := fmt.Sprintf("%d.", chapterNum)
	numSpace := fmt.Sprintf("%d ", chapterNum)
	chPrefix := fmt.Sprintf("chapter %d", chapterNum)
	babPrefix := fmt.Sprintf("bab %d", chapterNum)

	matchIdx := -1
	for i, item := range outline {
		if item.Page < 1 {
			continue
		}
		lower := strings.ToLower(strings.TrimSpace(item.Title))
		if strings.HasPrefix(lower, numPrefix) || strings.HasPrefix(lower, numSpace) ||
			strings.HasPrefix(lower, chPrefix) || strings.HasPrefix(lower, babPrefix) {
			matchIdx = i
			break
		}
	}
	if matchIdx < 0 {
		return nil, 0, 0, nil
	}

	startPage := outline[matchIdx].Page
	matchLevel := outline[matchIdx].Level
	endPage := pageCount
	if endPage < startPage {
		endPage = startPage + 25
	}
	for j := matchIdx + 1; j < len(outline); j++ {
		if outline[j].Level <= matchLevel && outline[j].Page > startPage {
			endPage = outline[j].Page - 1
			break
		}
	}
	if endPage < startPage {
		endPage = startPage
	}

	if limit <= 0 {
		limit = 10
	}
	out := make([]domain.EvidenceChunk, 0, limit)
	seen := map[string]bool{}

	// 1. Prepend pdf_overview so chapter structure & subsections stay grounded.
	ovRows, ovErr := tx.QueryContext(ctx, `
		SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
			c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
			c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
		FROM knowledge_chunks c
		WHERE c.note_id = ? AND c.element_id = 'pdf_overview'
		LIMIT 1`, noteID)
	if ovErr == nil {
		if ovs, sErr := scanKnowledgeEvidenceRows(ovRows, 1.0, "explicit_chapter"); sErr == nil {
			for _, ev := range ovs {
				seen[ev.ChunkID] = true
				out = append(out, ev)
			}
		}
		_ = ovRows.Close()
	}

	// 2. Load all chunks in the chapter page range and sample evenly across the chapter.
	rows, err := tx.QueryContext(ctx, `
		SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
			c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
			c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
		FROM knowledge_chunks c
		WHERE c.note_id = ? AND c.source_kind = ? AND c.element_id <> 'pdf_overview'
			AND c.page_number BETWEEN ? AND ?
		ORDER BY c.page_number ASC, c.ordinal ASC, c.id ASC`,
		noteID, domain.ChunkKindSourcePDF, startPage, endPage)
	if err != nil {
		return nil, 0, 0, err
	}
	allChapterChunks, err := scanKnowledgeEvidenceRows(rows, 0.95, "explicit_chapter")
	_ = rows.Close()
	if err != nil {
		return nil, 0, 0, err
	}
	if len(allChapterChunks) == 0 {
		return nil, 0, 0, nil
	}

	remaining := limit - len(out)
	if len(allChapterChunks) <= remaining {
		for _, ev := range allChapterChunks {
			if !seen[ev.ChunkID] {
				seen[ev.ChunkID] = true
				out = append(out, ev)
			}
		}
	} else if remaining > 0 {
		for k := 0; k < remaining; k++ {
			idx := (k * (len(allChapterChunks) - 1)) / max(1, remaining-1)
			ev := allChapterChunks[idx]
			if !seen[ev.ChunkID] {
				seen[ev.ChunkID] = true
				out = append(out, ev)
			}
		}
	}

	for i := range out {
		out[i].EvidenceID = fmt.Sprintf("E%d", i+1)
	}
	return out, startPage, endPage, nil
}

func loadActivePageChunksTx(ctx context.Context, tx sqlite.DBTX, noteID string, activePage int, limit int) ([]domain.EvidenceChunk, error) {
	if limit <= 0 {
		limit = 8
	}
	out := make([]domain.EvidenceChunk, 0, limit)
	seen := map[string]bool{}

	// 1. Exact & adjacent page chunks (prioritize exact activePage first).
	minPage := max(1, activePage-1)
	maxPage := activePage + 1
	rows, err := tx.QueryContext(ctx, `
		SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
			c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
			c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
		FROM knowledge_chunks c
		WHERE c.note_id = ? AND c.source_kind = ? AND c.element_id <> 'pdf_overview'
			AND c.page_number BETWEEN ? AND ?
		ORDER BY ABS(c.page_number - ?) ASC, c.ordinal ASC, c.id ASC
		LIMIT ?`, noteID, domain.ChunkKindSourcePDF, minPage, maxPage, activePage, max(limit-2, 4))
	if err != nil {
		return nil, err
	}
	pageChunks, err := scanKnowledgeEvidenceRows(rows, 1.0, "active_page")
	_ = rows.Close()
	if err != nil {
		return nil, err
	}
	for _, ev := range pageChunks {
		if ev.PageNumber != activePage {
			ev.Score = 0.88
		}
		seen[ev.ChunkID] = true
		out = append(out, ev)
	}

	if len(out) == 0 {
		return nil, nil
	}

	// 2. Include highlights on the active page window if space permits.
	if len(out) < limit {
		hlRows, hlErr := tx.QueryContext(ctx, `
			SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
				c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
				c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
			FROM knowledge_chunks c
			INNER JOIN note_highlights nh ON nh.highlight_note_id = c.note_id
			INNER JOIN canvas_notes hn ON hn.id = nh.highlight_note_id AND hn.deleted_at IS NULL
			WHERE c.source_kind = 'highlight' AND nh.source_note_id = ? AND nh.page BETWEEN ? AND ?
			ORDER BY ABS(nh.page - ?) ASC, c.id ASC
			LIMIT 2`, noteID, minPage, maxPage, activePage)
		if hlErr == nil {
			hls, scanErr := scanKnowledgeEvidenceRows(hlRows, 0.92, "active_page")
			_ = hlRows.Close()
			if scanErr == nil {
				for _, ev := range hls {
					if !seen[ev.ChunkID] && len(out) < limit {
						seen[ev.ChunkID] = true
						out = append(out, ev)
					}
				}
			}
		}
	}

	// 3. Include pdf_overview for surrounding book/chapter orientation.
	if len(out) < limit {
		ovRows, ovErr := tx.QueryContext(ctx, `
			SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
				c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
				c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
			FROM knowledge_chunks c
			WHERE c.note_id = ? AND c.element_id = 'pdf_overview'
			LIMIT 1`, noteID)
		if ovErr == nil {
			ovs, scanErr := scanKnowledgeEvidenceRows(ovRows, 0.85, "active_page")
			_ = ovRows.Close()
			if scanErr == nil {
				for _, ev := range ovs {
					if !seen[ev.ChunkID] && len(out) < limit {
						seen[ev.ChunkID] = true
						out = append(out, ev)
					}
				}
			}
		}
	}

	for i := range out {
		out[i].EvidenceID = fmt.Sprintf("E%d", i+1)
	}
	return out, nil
}

// loadPDFOutlineAndChapterSampleTx returns pdf_overview (TOC) + optional active page + highlights
// + evenly stratified chapter/page opening chunks across the full PDF so book-level summaries
// and cross-language queries always receive representative book coverage.
func loadPDFOutlineAndChapterSampleTx(ctx context.Context, tx sqlite.DBTX, noteID string, activePage int, limit int) ([]domain.EvidenceChunk, error) {
	if limit <= 0 {
		limit = 12
	}
	out := make([]domain.EvidenceChunk, 0, limit)
	seen := map[string]bool{}

	// 1. Prepend pdf_overview (full Table of Contents / synthetic chapter map).
	ovRows, err := tx.QueryContext(ctx, `
		SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
			c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
			c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
		FROM knowledge_chunks c
		WHERE c.note_id = ? AND c.element_id = 'pdf_overview'
		LIMIT 1`, noteID)
	if err != nil {
		return nil, err
	}
	ovs, err := scanKnowledgeEvidenceRows(ovRows, 1.0, "outline_scope")
	_ = ovRows.Close()
	if err != nil {
		return nil, err
	}
	for _, ev := range ovs {
		seen[ev.ChunkID] = true
		out = append(out, ev)
	}

	// 2. Include user's current reading page if known.
	if activePage > 0 && len(out) < limit {
		apRows, apErr := tx.QueryContext(ctx, `
			SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
				c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
				c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
			FROM knowledge_chunks c
			WHERE c.note_id = ? AND c.source_kind = ? AND c.element_id <> 'pdf_overview' AND c.page_number = ?
			ORDER BY c.ordinal ASC
			LIMIT 1`, noteID, domain.ChunkKindSourcePDF, activePage)
		if apErr == nil {
			aps, scanErr := scanKnowledgeEvidenceRows(apRows, 0.94, "outline_scope")
			_ = apRows.Close()
			if scanErr == nil {
				for _, ev := range aps {
					if !seen[ev.ChunkID] && len(out) < limit {
						seen[ev.ChunkID] = true
						out = append(out, ev)
					}
				}
			}
		}
	}

	// 3. Include up to 2 highlights on this PDF so the user's own takeaways stay in context.
	if len(out) < limit-2 {
		hlRows, hlErr := tx.QueryContext(ctx, `
			SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
				c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
				c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
			FROM knowledge_chunks c
			INNER JOIN note_highlights nh ON nh.highlight_note_id = c.note_id
			INNER JOIN canvas_notes hn ON hn.id = nh.highlight_note_id AND hn.deleted_at IS NULL
			WHERE c.source_kind = 'highlight' AND nh.source_note_id = ?
			ORDER BY nh.page ASC, c.id ASC
			LIMIT 2`, noteID)
		if hlErr == nil {
			hls, scanErr := scanKnowledgeEvidenceRows(hlRows, 0.90, "outline_scope")
			_ = hlRows.Close()
			if scanErr == nil {
				for _, ev := range hls {
					if !seen[ev.ChunkID] && len(out) < limit {
						seen[ev.ChunkID] = true
						out = append(out, ev)
					}
				}
			}
		}
	}

	// 4. Stratified sampling across chapters (or evenly across pages when no outline headings exist).
	remaining := limit - len(out)
	if remaining > 0 {
		allRows, allErr := tx.QueryContext(ctx, `
			SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
				c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
				c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
			FROM knowledge_chunks c
			WHERE c.note_id = ? AND c.source_kind = ? AND c.element_id <> 'pdf_overview'
			ORDER BY c.page_number ASC, c.ordinal ASC, c.id ASC`, noteID, domain.ChunkKindSourcePDF)
		if allErr != nil {
			return nil, allErr
		}
		allPages, scanErr := scanKnowledgeEvidenceRows(allRows, 0.85, "outline_scope")
		_ = allRows.Close()
		if scanErr != nil {
			return nil, scanErr
		}

		// Prefer first chunk of each distinct chapter heading (HeadingPath length >= 3: [title, chapter, "Page N"]).
		chapterStarts := make([]domain.EvidenceChunk, 0, 24)
		lastChapter := ""
		for _, ev := range allPages {
			if seen[ev.ChunkID] {
				continue
			}
			if len(ev.HeadingPath) >= 3 {
				ch := strings.TrimSpace(ev.HeadingPath[1])
				if ch != "" && ch != lastChapter {
					lastChapter = ch
					chapterStarts = append(chapterStarts, ev)
				}
			}
		}

		pool := chapterStarts
		if len(pool) < 2 {
			// Fall back to first chunk of each page evenly distributed across the document.
			perPage := make([]domain.EvidenceChunk, 0, len(allPages))
			lastPage := -1
			for _, ev := range allPages {
				if seen[ev.ChunkID] {
					continue
				}
				if ev.PageNumber != lastPage {
					lastPage = ev.PageNumber
					perPage = append(perPage, ev)
				}
			}
			pool = perPage
		}

		if len(pool) > 0 {
			pickCount := min(remaining, len(pool))
			for i := 0; i < pickCount; i++ {
				idx := 0
				if pickCount > 1 {
					idx = (i * (len(pool) - 1)) / (pickCount - 1)
				}
				ev := pool[idx]
				if !seen[ev.ChunkID] {
					seen[ev.ChunkID] = true
					out = append(out, ev)
				}
			}
		}
	}

	for i := range out {
		out[i].EvidenceID = fmt.Sprintf("E%d", i+1)
	}
	return out, nil
}

// loadPDFTOCOnlyChunksTx returns the complete pdf_overview Table of Contents chunk (plus up to
// 2 user highlights on that PDF) so TOC-only questions avoid loading 8-10 extra chapter pages.
func loadPDFTOCOnlyChunksTx(ctx context.Context, tx sqlite.DBTX, noteID string) ([]domain.EvidenceChunk, error) {
	ovRows, err := tx.QueryContext(ctx, `
		SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
			c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
			c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
		FROM knowledge_chunks c
		WHERE c.note_id = ? AND c.element_id = 'pdf_overview'
		LIMIT 1`, noteID)
	if err != nil {
		return nil, err
	}
	out, err := scanKnowledgeEvidenceRows(ovRows, 1.0, "pdf_toc")
	_ = ovRows.Close()
	if err != nil || len(out) == 0 {
		return nil, err
	}

	hlRows, hlErr := tx.QueryContext(ctx, `
		SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
			c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
			c.title, c.content, c.content_hash, c.source_revision, c.source_sha256
		FROM knowledge_chunks c
		INNER JOIN note_highlights nh ON nh.highlight_note_id = c.note_id
		INNER JOIN canvas_notes hn ON hn.id = nh.highlight_note_id AND hn.deleted_at IS NULL
		WHERE c.source_kind = 'highlight' AND nh.source_note_id = ?
		ORDER BY nh.page ASC, c.id ASC
		LIMIT 2`, noteID)
	if hlErr == nil {
		hls, scanErr := scanKnowledgeEvidenceRows(hlRows, 0.90, "pdf_toc")
		_ = hlRows.Close()
		if scanErr == nil {
			out = append(out, hls...)
		}
	}

	for i := range out {
		out[i].EvidenceID = fmt.Sprintf("E%d", i+1)
	}
	return out, nil
}
