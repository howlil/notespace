package store

import (
	"context"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

const (
	graphSeedLimit           = 5
	graphMaxExpansionChunks  = 8
	neighborExpandTopK       = 3
	neighborExpandedMaxRunes = 3200
)

// queryKnowledgeGraphExpansionTx performs a strictly scope-isolated 1-hop graph traversal
// from top retrieval seeds over note_references (including block-level target_block_id links)
// and note_highlights (highlight -> source note), returning newly discovered in-scope chunks.
func queryKnowledgeGraphExpansionTx(
	ctx context.Context,
	tx sqlite.DBTX,
	req domain.RetrieveRequest,
	seeds []domain.EvidenceChunk,
	limit int,
) ([]domain.EvidenceChunk, error) {
	if len(seeds) == 0 || limit <= 0 {
		return nil, nil
	}
	if limit > graphMaxExpansionChunks {
		limit = graphMaxExpansionChunks
	}

	seedChunkIDs := make(map[string]bool, len(seeds))
	seedNoteIDs := make([]string, 0, min(len(seeds), graphSeedLimit))
	seenSeedNote := make(map[string]bool, graphSeedLimit)
	for _, s := range seeds {
		seedChunkIDs[s.ChunkID] = true
		if s.NoteID != "" && !seenSeedNote[s.NoteID] && len(seedNoteIDs) < graphSeedLimit {
			seenSeedNote[s.NoteID] = true
			seedNoteIDs = append(seedNoteIDs, s.NoteID)
		}
	}
	if len(seedNoteIDs) == 0 {
		return nil, nil
	}

	type neighborTarget struct {
		noteID        string
		targetBlockID string
		pageNumber    int
	}
	targets := make([]neighborTarget, 0, 12)
	seenTarget := make(map[string]bool, 12)
	addTarget := func(noteID, blockID string, page int) {
		if noteID == "" || seenSeedNote[noteID] {
			return
		}
		key := noteID + "|" + blockID
		if seenTarget[key] {
			return
		}
		seenTarget[key] = true
		targets = append(targets, neighborTarget{noteID: noteID, targetBlockID: blockID, pageNumber: page})
	}

	placeholders := strings.Repeat("?,", len(seedNoteIDs)-1) + "?"
	seedArgs := make([]any, len(seedNoteIDs))
	for i, id := range seedNoteIDs {
		seedArgs[i] = id
	}

	// 1. Outgoing note_references (card/block links from seed -> target).
	outRows, err := tx.QueryContext(ctx, `
		SELECT target_note_id, COALESCE(target_block_id, '')
		FROM note_references
		WHERE source_note_id IN (`+placeholders+`)
		ORDER BY occurrence_index ASC
		LIMIT 16`, seedArgs...)
	if err != nil {
		return nil, err
	}
	for outRows.Next() {
		var tid, tblk string
		if outRows.Scan(&tid, &tblk) == nil {
			addTarget(tid, tblk, 0)
		}
	}
	_ = outRows.Close()

	// 2. Incoming note_references (backlinks referencing seed notes).
	inRows, err := tx.QueryContext(ctx, `
		SELECT source_note_id, COALESCE(source_block_id, '')
		FROM note_references
		WHERE target_note_id IN (`+placeholders+`)
		ORDER BY occurrence_index ASC
		LIMIT 16`, seedArgs...)
	if err != nil {
		return nil, err
	}
	for inRows.Next() {
		var sid, sblk string
		if inRows.Scan(&sid, &sblk) == nil {
			addTarget(sid, sblk, 0)
		}
	}
	_ = inRows.Close()

	// 3. Highlight -> source note anchors.
	hlRows, err := tx.QueryContext(ctx, `
		SELECT source_note_id, page
		FROM note_highlights
		WHERE highlight_note_id IN (`+placeholders+`) AND source_note_id <> ''
		LIMIT 8`, seedArgs...)
	if err != nil {
		return nil, err
	}
	for hlRows.Next() {
		var srcID string
		var page int
		if hlRows.Scan(&srcID, &page) == nil {
			addTarget(srcID, "", page)
		}
	}
	_ = hlRows.Close()

	if len(targets) == 0 {
		return nil, nil
	}

	// Collect unique target note IDs and query strictly inside buildScopeWhereClause(req.Scope).
	targetNoteIDs := make([]string, 0, len(targets))
	seenTN := map[string]bool{}
	preferredBlock := map[string]string{}
	preferredPage := map[string]int{}
	for _, tg := range targets {
		if !seenTN[tg.noteID] {
			seenTN[tg.noteID] = true
			targetNoteIDs = append(targetNoteIDs, tg.noteID)
		}
		if tg.targetBlockID != "" && preferredBlock[tg.noteID] == "" {
			preferredBlock[tg.noteID] = tg.targetBlockID
		}
		if tg.pageNumber > 0 && preferredPage[tg.noteID] == 0 {
			preferredPage[tg.noteID] = tg.pageNumber
		}
	}

	scopeWhere, scopeArgs := buildScopeWhereClause(req.Scope)
	tPlaceholders := strings.Repeat("?,", len(targetNoteIDs)-1) + "?"
	args := make([]any, 0, len(targetNoteIDs)+len(scopeArgs))
	for _, id := range targetNoteIDs {
		args = append(args, id)
	}
	args = append(args, scopeArgs...)

	rows, err := tx.QueryContext(ctx, `
		SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
			c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
			c.title, c.content, c.content_hash, c.source_revision, c.source_sha256, c.ordinal
		FROM knowledge_chunks c
		WHERE c.note_id IN (`+tPlaceholders+`) AND `+scopeWhere+`
		ORDER BY c.note_id ASC, c.ordinal ASC`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	// Pick the best chunk per linked target note (matching preferred blockId or pageNumber, else ordinal 0).
	bestByNote := make(map[string]domain.EvidenceChunk, len(targetNoteIDs))
	matchedExactByNote := make(map[string]bool, len(targetNoteIDs))

	for rows.Next() {
		var ev domain.EvidenceChunk
		var blockIDsJSON, headingPathJSON string
		var ordinal int
		if err := rows.Scan(
			&ev.ChunkID, &ev.SourceKind, &ev.WorkspaceID, &ev.NoteID, &ev.ElementID,
			&blockIDsJSON, &headingPathJSON, &ev.PageNumber, &ev.StartSeconds, &ev.EndSeconds,
			&ev.Title, &ev.Content, &ev.ContentHash, &ev.SourceRevision, &ev.SourceSHA256, &ordinal,
		); err != nil {
			return nil, err
		}
		if seedChunkIDs[ev.ChunkID] {
			continue
		}
		_ = json.Unmarshal([]byte(blockIDsJSON), &ev.BlockIDs)
		_ = json.Unmarshal([]byte(headingPathJSON), &ev.HeadingPath)
		if ev.HeadingPath == nil {
			ev.HeadingPath = []string{}
		}
		ev.Signals = []string{"graph"}

		isExactTarget := false
		if wantBlk := preferredBlock[ev.NoteID]; wantBlk != "" {
			for _, bid := range ev.BlockIDs {
				if bid == wantBlk {
					isExactTarget = true
					break
				}
			}
		}
		if !isExactTarget && preferredPage[ev.NoteID] > 0 && ev.PageNumber == preferredPage[ev.NoteID] {
			isExactTarget = true
		}

		if _, exists := bestByNote[ev.NoteID]; !exists {
			bestByNote[ev.NoteID] = ev
			matchedExactByNote[ev.NoteID] = isExactTarget
		} else if isExactTarget && !matchedExactByNote[ev.NoteID] {
			bestByNote[ev.NoteID] = ev
			matchedExactByNote[ev.NoteID] = true
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	out := make([]domain.EvidenceChunk, 0, min(len(bestByNote), limit))
	for _, nid := range targetNoteIDs {
		if ev, ok := bestByNote[nid]; ok {
			out = append(out, ev)
			if len(out) >= limit {
				break
			}
		}
	}
	return out, nil
}

// expandNeighborWindowTx enriches Top-K multi-chunk winners with parent-section context:
//   - For Doc v2 Card & Journal chunks: assembles contiguous sibling child chunks sharing the
//     same heading section (true parent-child retrieval) outward from the winning chunk up to
//     neighborExpandedMaxRunes while deduplicating overlap lines.
//   - For PDF & Transcript chunks: expands immediate ordinal-1 / ordinal+1 neighbors within scope.
func expandNeighborWindowTx(
	ctx context.Context,
	tx sqlite.DBTX,
	req domain.RetrieveRequest,
	chunks []domain.EvidenceChunk,
) ([]domain.EvidenceChunk, error) {
	if len(chunks) == 0 {
		return chunks, nil
	}

	existingChunkIDs := make(map[string]bool, len(chunks))
	for _, c := range chunks {
		existingChunkIDs[c.ChunkID] = true
	}

	scopeWhere, scopeArgs := buildScopeWhereClause(req.Scope)
	limit := min(len(chunks), neighborExpandTopK)
	out := append([]domain.EvidenceChunk(nil), chunks...)

	for i := 0; i < limit; i++ {
		ev := out[i]
		if ev.NoteID == "" {
			continue
		}
		switch ev.SourceKind {
		case domain.ChunkKindCard, domain.ChunkKindJournal, domain.ChunkKindSourcePDF, domain.ChunkKindTranscript:
		default:
			continue
		}
		curRunes := utf8.RuneCountInString(ev.Content)
		if curRunes >= neighborExpandedMaxRunes-200 {
			continue
		}

		var curOrdinal int
		var curHeadingJSON string
		if err := tx.QueryRowContext(ctx,
			`SELECT ordinal, heading_path_json FROM knowledge_chunks WHERE id=?`, ev.ChunkID,
		).Scan(&curOrdinal, &curHeadingJSON); err != nil {
			continue
		}

		type siblingRow struct {
			id      string
			ordinal int
			blocks  []string
			content string
		}

		isSectionParentMode := ev.SourceKind == domain.ChunkKindCard || ev.SourceKind == domain.ChunkKindJournal
		var siblings []siblingRow
		if isSectionParentMode {
			args := make([]any, 0, 3+len(scopeArgs))
			args = append(args, ev.NoteID, ev.SourceKind, curHeadingJSON)
			args = append(args, scopeArgs...)
			rows, err := tx.QueryContext(ctx, `
				SELECT c.id, c.ordinal, c.block_ids_json, c.content
				FROM knowledge_chunks c
				WHERE c.note_id = ?
					AND c.source_kind = ?
					AND c.heading_path_json = ?
					AND `+scopeWhere+`
				ORDER BY c.ordinal ASC`, args...)
			if err != nil {
				return out, err
			}
			for rows.Next() {
				var row siblingRow
				var blockJSON string
				if err := rows.Scan(&row.id, &row.ordinal, &blockJSON, &row.content); err != nil {
					_ = rows.Close()
					return out, err
				}
				_ = json.Unmarshal([]byte(blockJSON), &row.blocks)
				row.content = strings.TrimSpace(row.content)
				siblings = append(siblings, row)
			}
			if err := rows.Err(); err != nil {
				_ = rows.Close()
				return out, err
			}
			_ = rows.Close()
		} else {
			args := make([]any, 0, 4+len(scopeArgs))
			args = append(args, ev.NoteID, ev.SourceKind, curOrdinal-1, curOrdinal+1)
			args = append(args, scopeArgs...)
			rows, err := tx.QueryContext(ctx, `
				SELECT c.id, c.ordinal, c.block_ids_json, c.content
				FROM knowledge_chunks c
				WHERE c.note_id = ?
					AND c.source_kind = ?
					AND c.ordinal IN (?, ?)
					AND `+scopeWhere+`
				ORDER BY c.ordinal ASC`, args...)
			if err != nil {
				return out, err
			}
			for rows.Next() {
				var row siblingRow
				var blockJSON string
				if err := rows.Scan(&row.id, &row.ordinal, &blockJSON, &row.content); err != nil {
					_ = rows.Close()
					return out, err
				}
				_ = json.Unmarshal([]byte(blockJSON), &row.blocks)
				row.content = strings.TrimSpace(row.content)
				siblings = append(siblings, row)
			}
			if err := rows.Err(); err != nil {
				_ = rows.Close()
				return out, err
			}
			_ = rows.Close()
		}

		// Expand symmetrically outward from curOrdinal across contiguous ordinals within budget.
		byOrd := make(map[int]siblingRow, len(siblings))
		for _, s := range siblings {
			byOrd[s.ordinal] = s
		}

		var prevChunks []siblingRow
		var nextChunks []siblingRow
		leftOrd := curOrdinal - 1
		rightOrd := curOrdinal + 1
		maxSteps := 1
		if isSectionParentMode {
			maxSteps = 4
		}
		leftBlocked := false
		rightBlocked := false
		for step := 0; step < maxSteps && (!leftBlocked || !rightBlocked); step++ {
			if !leftBlocked {
				if row, ok := byOrd[leftOrd]; ok && !existingChunkIDs[row.id] && row.content != "" {
					nRunes := utf8.RuneCountInString(row.content)
					if curRunes+nRunes <= neighborExpandedMaxRunes {
						prevChunks = append(prevChunks, row)
						curRunes += nRunes
						leftOrd--
					} else {
						leftBlocked = true
					}
				} else {
					leftBlocked = true
				}
			}
			if !rightBlocked {
				if row, ok := byOrd[rightOrd]; ok && !existingChunkIDs[row.id] && row.content != "" {
					nRunes := utf8.RuneCountInString(row.content)
					if curRunes+nRunes <= neighborExpandedMaxRunes {
						nextChunks = append(nextChunks, row)
						curRunes += nRunes
						rightOrd++
					} else {
						rightBlocked = true
					}
				} else {
					rightBlocked = true
				}
			}
		}

		if len(prevChunks) > 0 || len(nextChunks) > 0 {
			// Reverse prevChunks so they are in ascending ordinal order.
			for l, r := 0, len(prevChunks)-1; l < r; l, r = l+1, r-1 {
				prevChunks[l], prevChunks[r] = prevChunks[r], prevChunks[l]
			}
			assembled := ""
			var extraBlocks []string
			for _, p := range prevChunks {
				assembled = stitchChunkText(assembled, p.content)
				extraBlocks = append(extraBlocks, p.blocks...)
			}
			assembled = stitchChunkText(assembled, ev.Content)
			for _, n := range nextChunks {
				assembled = stitchChunkText(assembled, n.content)
				extraBlocks = append(extraBlocks, n.blocks...)
			}
			ev.Content = assembled
			if len(extraBlocks) > 0 {
				seenBlk := map[string]bool{}
				merged := make([]string, 0, len(ev.BlockIDs)+len(extraBlocks))
				for _, b := range ev.BlockIDs {
					if !seenBlk[b] {
						seenBlk[b] = true
						merged = append(merged, b)
					}
				}
				for _, b := range extraBlocks {
					if b != "" && !seenBlk[b] {
						seenBlk[b] = true
						merged = append(merged, b)
					}
				}
				ev.BlockIDs = merged
			}
			if isSectionParentMode {
				ev.Signals = appendUniqueSignal(ev.Signals, "parent_section")
			}
			out[i] = ev
		}
	}
	return out, nil
}

// stitchChunkText joins adjacent chunk bodies while trimming duplicated line-level overlap
// introduced by sliding-window tail overlap during chunking.
func stitchChunkText(left, right string) string {
	left = strings.TrimSpace(left)
	right = strings.TrimSpace(right)
	if left == "" {
		return right
	}
	if right == "" {
		return left
	}
	leftLines := strings.Split(left, "\n")
	rightLines := strings.Split(right, "\n")
	maxOverlap := min(4, min(len(leftLines), len(rightLines)))
	overlap := 0
	for k := maxOverlap; k >= 1; k-- {
		match := true
		for i := 0; i < k; i++ {
			if strings.TrimSpace(leftLines[len(leftLines)-k+i]) != strings.TrimSpace(rightLines[i]) {
				match = false
				break
			}
		}
		if match {
			overlap = k
			break
		}
	}
	if overlap > 0 {
		trimmedRight := strings.TrimSpace(strings.Join(rightLines[overlap:], "\n"))
		if trimmedRight == "" {
			return left
		}
		return left + "\n\n" + trimmedRight
	}
	return left + "\n\n" + right
}

func appendUniqueSignal(signals []string, sig string) []string {
	for _, existing := range signals {
		if existing == sig {
			return signals
		}
	}
	return append(append([]string(nil), signals...), sig)
}
