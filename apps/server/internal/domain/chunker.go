package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	shortCardMaxRunes        = 1600
	chunkTargetMaxRunes      = 1600
	chunkHardMaxRunes        = 2600
	chunkSplitOverlap        = 150
	chunkBlockOverlapRunes   = 160
	chunkPDFPageOverlapRunes = 180
	codeOwnChunkMinRunes     = 400
	transcriptMaxRunes       = 1200
	transcriptMaxWindowS     = 60.0
)

// ChunkNoteDocument splits a canonical Block Document v2 (or fallback Markdown doc)
// into citation-addressable chunks preserving exact blockIds and heading hierarchy.
func ChunkNoteDocument(note Note, journalDate string, tags []Tag, propText string) []KnowledgeChunk {
	summary := SummarizeDocument(note.Document)
	title := strings.TrimSpace(summary.Label)
	if title == "" && journalDate != "" {
		title = journalDate
	}
	kind := ChunkKindCard
	if NormalizeNoteKind(note.Kind) == NoteKindJournal || journalDate != "" {
		kind = ChunkKindJournal
	}

	metaSuffix := buildNoteChunkMetadataSuffix(tags, propText)

	var baseHeading []string
	if journalDate != "" {
		baseHeading = append(baseHeading, journalDate)
	}
	if title != "" && (len(baseHeading) == 0 || baseHeading[0] != title) {
		baseHeading = append(baseHeading, title)
	}

	// Non-DocV2 fallback (defensive; canonical docs are v2 after migration 0045).
	if !IsDocV2(note.Document) {
		content := strings.TrimSpace(summary.PlainText)
		if metaSuffix != "" {
			if content != "" {
				content += "\n" + metaSuffix
			} else {
				content = metaSuffix
			}
		}
		if content == "" {
			return nil
		}
		pieces := splitLongText(content, chunkHardMaxRunes, chunkSplitOverlap)
		out := make([]KnowledgeChunk, 0, len(pieces))
		for _, piece := range pieces {
			out = append(out, KnowledgeChunk{
				SourceKind:     kind,
				NoteID:         note.ID,
				HeadingPath:    cloneStringSlice(baseHeading),
				Title:          title,
				Content:        piece,
				SourceRevision: note.Revision,
			})
		}
		return finalizeOwnedChunks("note:"+note.ID, out)
	}

	var doc DocV2
	if err := json.Unmarshal(note.Document, &doc); err != nil {
		return nil
	}

	// Check whether the entire note fits in a single short-card chunk without large code/table blocks.
	if isShortWholeCard(doc, summary.PlainText, metaSuffix) {
		blockIDs := collectTopBlockIDs(doc.Content)
		content := strings.TrimSpace(renderBlocksText(doc.Content))
		if metaSuffix != "" {
			if content != "" {
				content += "\n" + metaSuffix
			} else {
				content = metaSuffix
			}
		}
		if content == "" {
			return nil
		}
		return finalizeOwnedChunks("note:"+note.ID, []KnowledgeChunk{{
			SourceKind:     kind,
			NoteID:         note.ID,
			BlockIDs:       blockIDs,
			HeadingPath:    cloneStringSlice(baseHeading),
			Title:          title,
			Content:        content,
			SourceRevision: note.Revision,
		}})
	}

	// Structured heading-aware block grouping for longer / multi-section cards.
	type headingEntry struct {
		level int
		text  string
	}
	var stack []headingEntry
	var out []KnowledgeChunk

	var accLines []string
	var accBlockIDs []string
	accRunes := 0
	sectionTailOverlap := ""

	currentHeadingPath := func() []string {
		path := cloneStringSlice(baseHeading)
		for _, h := range stack {
			if len(path) == 0 || path[len(path)-1] != h.text {
				path = append(path, h.text)
			}
		}
		return path
	}

	flush := func(keepOverlap bool) {
		body := strings.TrimSpace(strings.Join(accLines, "\n"))
		if body == "" {
			accLines = nil
			accBlockIDs = nil
			accRunes = 0
			if !keepOverlap {
				sectionTailOverlap = ""
			}
			return
		}
		nextOverlap := ""
		if keepOverlap {
			nextOverlap = tailOverlapSnippet(body, chunkBlockOverlapRunes)
		}
		if sectionTailOverlap != "" {
			body = sectionTailOverlap + "\n" + body
		}
		path := currentHeadingPath()
		blocks := dedupStrings(accBlockIDs)
		pieces := splitLongText(body, chunkHardMaxRunes, chunkSplitOverlap)
		for _, piece := range pieces {
			out = append(out, KnowledgeChunk{
				SourceKind:     kind,
				NoteID:         note.ID,
				BlockIDs:       cloneStringSlice(blocks),
				HeadingPath:    cloneStringSlice(path),
				Title:          title,
				Content:        piece,
				SourceRevision: note.Revision,
			})
		}
		accLines = nil
		accBlockIDs = nil
		accRunes = 0
		sectionTailOverlap = nextOverlap
	}

	for _, node := range doc.Content {
		blockID := nodeBlockID(node)

		if node.Type == "heading" {
			headingText := strings.TrimSpace(inlineReadableText(node.Content))
			lvl, present, _ := attrOptionalInt(node.Attrs, "level")
			if !present || lvl < 1 {
				lvl = 1
			}
			// Flush current section before entering a new heading section.
			if accRunes > 0 {
				flush(false)
			} else {
				sectionTailOverlap = ""
			}
			for len(stack) > 0 && stack[len(stack)-1].level >= lvl {
				stack = stack[:len(stack)-1]
			}
			if headingText != "" {
				stack = append(stack, headingEntry{level: lvl, text: headingText})
				accLines = append(accLines, headingText)
				accRunes += utf8.RuneCountInString(headingText)
				if blockID != "" {
					accBlockIDs = append(accBlockIDs, blockID)
				}
			}
			continue
		}

		if node.Type == "codeBlock" {
			codeText := renderCodeBlock(node)
			if codeText == "" {
				continue
			}
			codeRunes := utf8.RuneCountInString(codeText)
			if codeRunes >= codeOwnChunkMinRunes {
				flush(false)
				path := currentHeadingPath()
				blocks := []string{}
				if blockID != "" {
					blocks = append(blocks, blockID)
				}
				for _, piece := range splitLongText(codeText, chunkHardMaxRunes, chunkSplitOverlap) {
					out = append(out, KnowledgeChunk{
						SourceKind:     kind,
						NoteID:         note.ID,
						BlockIDs:       cloneStringSlice(blocks),
						HeadingPath:    cloneStringSlice(path),
						Title:          title,
						Content:        piece,
						SourceRevision: note.Revision,
					})
				}
				continue
			}
			if accRunes > 0 && accRunes+codeRunes > chunkTargetMaxRunes {
				flush(true)
			}
			accLines = append(accLines, codeText)
			accRunes += codeRunes
			if blockID != "" {
				accBlockIDs = append(accBlockIDs, blockID)
			}
			continue
		}

		if node.Type == "table" {
			tableChunks := renderTableRowChunks(node, chunkTargetMaxRunes)
			if len(tableChunks) == 0 {
				continue
			}
			if len(tableChunks) > 1 || utf8.RuneCountInString(tableChunks[0]) > chunkTargetMaxRunes/2 {
				flush(false)
				path := currentHeadingPath()
				blocks := []string{}
				if blockID != "" {
					blocks = append(blocks, blockID)
				}
				for _, tc := range tableChunks {
					out = append(out, KnowledgeChunk{
						SourceKind:     kind,
						NoteID:         note.ID,
						BlockIDs:       cloneStringSlice(blocks),
						HeadingPath:    cloneStringSlice(path),
						Title:          title,
						Content:        tc,
						SourceRevision: note.Revision,
					})
				}
				continue
			}
			tcRunes := utf8.RuneCountInString(tableChunks[0])
			if accRunes > 0 && accRunes+tcRunes > chunkTargetMaxRunes {
				flush(true)
			}
			accLines = append(accLines, tableChunks[0])
			accRunes += tcRunes
			if blockID != "" {
				accBlockIDs = append(accBlockIDs, blockID)
			}
			continue
		}

		blockText := strings.TrimSpace(renderBlockNode(node))
		if blockText == "" {
			continue
		}
		blockRunes := utf8.RuneCountInString(blockText)
		if accRunes > 0 && accRunes+blockRunes > chunkTargetMaxRunes {
			flush(true)
		}
		accLines = append(accLines, blockText)
		accRunes += blockRunes
		if blockID != "" {
			accBlockIDs = append(accBlockIDs, blockID)
		}
	}
	flush(false)

	if metaSuffix != "" {
		if len(out) > 0 {
			for i := range out {
				out[i].Content = out[i].Content + "\n" + metaSuffix
			}
		} else {
			out = append(out, KnowledgeChunk{
				SourceKind:     kind,
				NoteID:         note.ID,
				HeadingPath:    cloneStringSlice(baseHeading),
				Title:          title,
				Content:        metaSuffix,
				SourceRevision: note.Revision,
			})
		}
	}

	return finalizeOwnedChunks("note:"+note.ID, out)
}

var pdfSyntheticChapterRE = regexp.MustCompile(`(?i)^(chapter|chap\.?|bab|part|bagian|unit|module|modul|section|appendix|lampiran|preface|foreword|introduction|pendahuluan|conclusion|kesimpulan|ringkasan)\b[\s:\.\-0-9ivxlcdm]*.*$`)

// ChunkSourcePDF produces page-anchored chunks when per-page text is available,
// or falls back to paragraph-grouped chunks (PageNumber=0) for legacy flat source text.
func ChunkSourcePDF(noteID, title string, revision int, sourceSHA string, pages []SourceTextPage, flatText string) []KnowledgeChunk {
	return chunkSourcePDF(noteID, title, revision, sourceSHA, len(pages), pages, flatText, nil, false)
}

// ChunkSourcePDFWithOutline produces a structural pdf_overview (TOC / chapter map) chunk
// alongside page-anchored chunks enriched with their enclosing chapter heading.
func ChunkSourcePDFWithOutline(
	noteID, title string,
	revision int,
	sourceSHA string,
	pageCount int,
	pages []SourceTextPage,
	flatText string,
	outline []SourceTextOutlineItem,
) []KnowledgeChunk {
	return chunkSourcePDF(noteID, title, revision, sourceSHA, pageCount, pages, flatText, outline, true)
}

func chunkSourcePDF(
	noteID, title string,
	revision int,
	sourceSHA string,
	pageCount int,
	pages []SourceTextPage,
	flatText string,
	outline []SourceTextOutlineItem,
	includeOverview bool,
) []KnowledgeChunk {
	title = strings.TrimSpace(title)
	var out []KnowledgeChunk

	if includeOverview {
		if overview, ok := BuildPDFOverviewChunk(noteID, title, revision, sourceSHA, pageCount, pages, outline); ok {
			out = append(out, overview)
		}
	}

	if len(pages) > 0 {
		// Pre-sort top-level outline anchors by page so each page chunk inherits its chapter title.
		chapterAnchors := make([]SourceTextOutlineItem, 0, len(outline))
		for _, item := range outline {
			if strings.TrimSpace(item.Title) != "" && item.Page > 0 && item.Level <= 1 {
				chapterAnchors = append(chapterAnchors, item)
			}
		}
		sort.SliceStable(chapterAnchors, func(i, j int) bool {
			return chapterAnchors[i].Page < chapterAnchors[j].Page
		})

		findChapter := func(page int) string {
			matched := ""
			for _, anchor := range chapterAnchors {
				if anchor.Page <= page {
					matched = strings.TrimSpace(anchor.Title)
				} else {
					break
				}
			}
			return matched
		}

		prevPage := -1
		prevTail := ""
		for _, p := range pages {
			txt := strings.TrimSpace(p.Text)
			if txt == "" {
				prevPage = p.Page
				prevTail = ""
				continue
			}
			body := txt
			if prevPage >= 0 && p.Page == prevPage+1 && prevTail != "" {
				body = prevTail + "\n" + txt
			}
			prevPage = p.Page
			prevTail = tailOverlapSnippet(txt, chunkPDFPageOverlapRunes)

			path := []string{}
			if title != "" {
				path = append(path, title)
			}
			if chapter := findChapter(p.Page); chapter != "" {
				path = append(path, chapter)
			}
			path = append(path, fmt.Sprintf("Page %d", p.Page))
			for _, piece := range splitLongText(body, chunkHardMaxRunes, chunkSplitOverlap) {
				out = append(out, KnowledgeChunk{
					SourceKind:     ChunkKindSourcePDF,
					NoteID:         noteID,
					HeadingPath:    cloneStringSlice(path),
					PageNumber:     p.Page,
					Title:          title,
					Content:        piece,
					SourceRevision: revision,
					SourceSHA256:   sourceSHA,
				})
			}
		}
		return finalizeOwnedChunks("pdf:"+noteID, out)
	}

	flatText = strings.TrimSpace(flatText)
	if flatText == "" {
		if len(out) > 0 {
			return finalizeOwnedChunks("pdf:"+noteID, out)
		}
		return nil
	}
	path := []string{}
	if title != "" {
		path = append(path, title)
	}
	for _, piece := range splitLongText(flatText, chunkHardMaxRunes, chunkSplitOverlap) {
		out = append(out, KnowledgeChunk{
			SourceKind:     ChunkKindSourcePDF,
			NoteID:         noteID,
			HeadingPath:    cloneStringSlice(path),
			PageNumber:     0,
			Title:          title,
			Content:        piece,
			SourceRevision: revision,
			SourceSHA256:   sourceSHA,
		})
	}
	return finalizeOwnedChunks("pdf:"+noteID, out)
}

// BuildPDFOverviewChunk constructs a compact structural Table of Contents chunk (ElementID="pdf_overview")
// from the embedded PDF outline, or falls back to synthetic chapter heading extraction / page sampling.
func BuildPDFOverviewChunk(
	noteID, title string,
	revision int,
	sourceSHA string,
	pageCount int,
	pages []SourceTextPage,
	outline []SourceTextOutlineItem,
) (KnowledgeChunk, bool) {
	if pageCount <= 0 {
		pageCount = len(pages)
	}
	if len(outline) == 0 && len(pages) == 0 {
		return KnowledgeChunk{}, false
	}

	title = strings.TrimSpace(title)
	headerTitle := title
	if headerTitle == "" {
		headerTitle = "PDF Document"
	}

	var lines []string
	if pageCount > 0 {
		lines = append(lines, fmt.Sprintf("PDF Document Overview: %s (%d pages)", headerTitle, pageCount))
	} else {
		lines = append(lines, fmt.Sprintf("PDF Document Overview: %s", headerTitle))
	}

	const maxOverviewRunes = 6400
	if len(outline) > 0 {
		lines = append(lines, "Table of Contents:")
		headerRunes := utf8.RuneCountInString(strings.Join(lines, "\n"))

		formatOutlineLine := func(item SourceTextOutlineItem) string {
			label := strings.TrimSpace(item.Title)
			if label == "" {
				return ""
			}
			indent := strings.Repeat("  ", min(item.Level, 3))
			if item.Page > 0 {
				return fmt.Sprintf("%s- %s (p.%d)", indent, label, item.Page)
			}
			return fmt.Sprintf("%s- %s", indent, label)
		}

		// Measure total runes at each depth (Level <= 2, Level <= 1, Level == 0) so we pick
		// the deepest level whose ENTIRE outline fits without truncating late chapters/appendices.
		levelRunes := [3]int{}
		levelCounts := [3]int{}
		for _, item := range outline {
			line := formatOutlineLine(item)
			if line == "" {
				continue
			}
			cost := utf8.RuneCountInString(line) + 1
			if item.Level <= 0 {
				levelRunes[0] += cost
				levelCounts[0]++
			}
			if item.Level <= 1 {
				levelRunes[1] += cost
				levelCounts[1]++
			}
			if item.Level <= 2 {
				levelRunes[2] += cost
				levelCounts[2]++
			}
		}

		budget := maxOverviewRunes - headerRunes
		switch {
		case levelCounts[2] > 0 && levelRunes[2] <= budget:
			for _, item := range outline {
				if item.Level > 2 {
					continue
				}
				if line := formatOutlineLine(item); line != "" {
					lines = append(lines, line)
				}
			}
		case levelCounts[1] > 0 && levelRunes[1] <= budget:
			for _, item := range outline {
				if item.Level > 1 {
					continue
				}
				if line := formatOutlineLine(item); line != "" {
					lines = append(lines, line)
				}
			}
		case levelCounts[0] > 0:
			// Guarantee 100% of top-level chapters/parts/appendices fit first; then distribute
			// any remaining rune budget fairly across chapters for Level-1 sub-section previews.
			type chapterGroup struct {
				topLine string
				subs    []string
			}
			groups := make([]chapterGroup, 0, levelCounts[0])
			for _, item := range outline {
				line := formatOutlineLine(item)
				if line == "" {
					continue
				}
				if item.Level <= 0 {
					groups = append(groups, chapterGroup{topLine: line})
				} else if item.Level == 1 && len(groups) > 0 {
					groups[len(groups)-1].subs = append(groups[len(groups)-1].subs, line)
				}
			}

			usedRunes := headerRunes
			topLines := make([]string, 0, len(groups))
			for _, g := range groups {
				cost := utf8.RuneCountInString(g.topLine) + 1
				if usedRunes+cost > maxOverviewRunes {
					topLines = append(topLines, "  … (additional chapters truncated)")
					break
				}
				topLines = append(topLines, g.topLine)
				usedRunes += cost
			}

			// Fair round-robin allocation of remaining budget to Level-1 sub-items across all chapters.
			includedSubs := make([][]string, len(groups))
			if len(topLines) == len(groups) && maxOverviewRunes-usedRunes >= 200 {
				for subIdx := 0; subIdx < 6; subIdx++ {
					addedAny := false
					for gi, g := range groups {
						if subIdx >= len(g.subs) {
							continue
						}
						subLine := g.subs[subIdx]
						cost := utf8.RuneCountInString(subLine) + 1
						if usedRunes+cost > maxOverviewRunes {
							continue
						}
						includedSubs[gi] = append(includedSubs[gi], subLine)
						usedRunes += cost
						addedAny = true
					}
					if !addedAny {
						break
					}
				}
			}

			for gi, topLine := range topLines {
				lines = append(lines, topLine)
				if gi < len(includedSubs) && len(includedSubs[gi]) > 0 {
					lines = append(lines, includedSubs[gi]...)
				}
			}
		default:
			// Outline has no Level-0 items (e.g. flat Level-1+ bookmarks): bounded linear scan.
			usedRunes := headerRunes
			for _, item := range outline {
				line := formatOutlineLine(item)
				if line == "" {
					continue
				}
				cost := utf8.RuneCountInString(line) + 1
				if usedRunes+cost > maxOverviewRunes {
					lines = append(lines, "  … (additional outline entries truncated)")
					break
				}
				lines = append(lines, line)
				usedRunes += cost
			}
		}
	} else {
		// Synthetic chapter heading extraction from page openings.
		var synthetic []string
		seenPage := map[int]bool{}
		for _, p := range pages {
			if seenPage[p.Page] {
				continue
			}
			txt := strings.TrimSpace(p.Text)
			if txt == "" {
				continue
			}
			// Check first 3 non-empty lines of the page for chapter/section markers.
			rawLines := strings.Split(txt, "\n")
			checked := 0
			for _, rl := range rawLines {
				cand := strings.TrimSpace(rl)
				if cand == "" {
					continue
				}
				checked++
				if utf8.RuneCountInString(cand) <= 120 && pdfSyntheticChapterRE.MatchString(cand) {
					synthetic = append(synthetic, fmt.Sprintf("- %s (p.%d)", cand, p.Page))
					seenPage[p.Page] = true
					break
				}
				if checked >= 3 {
					break
				}
			}
			if len(synthetic) >= 40 {
				break
			}
		}
		if len(synthetic) > 0 {
			lines = append(lines, "Detected Chapters / Sections:")
			lines = append(lines, synthetic...)
		} else {
			// Only synthesize a page-progression overview for larger documents where direct_scope won't fit everything.
			nonEmpty := make([]SourceTextPage, 0, len(pages))
			for _, p := range pages {
				if strings.TrimSpace(p.Text) != "" {
					nonEmpty = append(nonEmpty, p)
				}
			}
			if len(nonEmpty) < 5 {
				return KnowledgeChunk{}, false
			}
			lines = append(lines, "Document Page Progression:")
			sampleCount := min(12, len(nonEmpty))
			for i := 0; i < sampleCount; i++ {
				idx := 0
				if sampleCount > 1 {
					idx = (i * (len(nonEmpty) - 1)) / (sampleCount - 1)
				}
				p := nonEmpty[idx]
				snippet := strings.Join(strings.Fields(strings.TrimSpace(p.Text)), " ")
				snippet = TruncateRunes(snippet, 140)
				lines = append(lines, fmt.Sprintf("- p.%d: %s", p.Page, snippet))
			}
		}
	}

	content := TruncateRunes(strings.Join(lines, "\n"), maxOverviewRunes)
	path := []string{}
	if title != "" {
		path = append(path, title)
	}
	path = append(path, "Table of Contents")

	return KnowledgeChunk{
		SourceKind:     ChunkKindSourcePDF,
		NoteID:         noteID,
		ElementID:      "pdf_overview",
		HeadingPath:    path,
		PageNumber:     1,
		Title:          title,
		Content:        content,
		SourceRevision: revision,
		SourceSHA256:   sourceSHA,
	}, true
}

// TranscriptSegmentsSHA256 computes a stable fingerprint over transcript segments
// so live freshness verification detects regenerated transcripts even if note revision is unchanged.
func TranscriptSegmentsSHA256(segments []TranscriptSegment) string {
	if len(segments) == 0 {
		return ""
	}
	h := sha256.New()
	for _, seg := range segments {
		_, _ = h.Write([]byte(fmt.Sprintf("%.3f|%.3f|%s\x00", seg.StartSeconds, seg.EndSeconds, strings.TrimSpace(seg.Text))))
	}
	return hex.EncodeToString(h.Sum(nil))
}

// ChunkTranscript groups consecutive transcript segments into bounded timestamped windows.
func ChunkTranscript(noteID, title string, revision int, segments []TranscriptSegment) []KnowledgeChunk {
	title = strings.TrimSpace(title)
	transcriptSHA := TranscriptSegmentsSHA256(segments)
	var out []KnowledgeChunk
	var lines []string
	var startSec, endSec float64
	accRunes := 0
	hasStart := false

	flush := func() {
		body := strings.TrimSpace(strings.Join(lines, " "))
		if body == "" {
			lines = nil
			accRunes = 0
			hasStart = false
			return
		}
		path := []string{}
		if title != "" {
			path = append(path, title)
		}
		path = append(path, fmt.Sprintf("%s–%s", formatTimestamp(startSec), formatTimestamp(endSec)))
		out = append(out, KnowledgeChunk{
			SourceKind:     ChunkKindTranscript,
			NoteID:         noteID,
			HeadingPath:    path,
			StartSeconds:   startSec,
			EndSeconds:     endSec,
			Title:          title,
			Content:        body,
			SourceRevision: revision,
			SourceSHA256:   transcriptSHA,
		})
		lines = nil
		accRunes = 0
		hasStart = false
	}

	for _, seg := range segments {
		txt := strings.TrimSpace(seg.Text)
		if txt == "" {
			continue
		}
		r := utf8.RuneCountInString(txt)
		if hasStart && (accRunes+r > transcriptMaxRunes || (seg.EndSeconds-startSec) > transcriptMaxWindowS) {
			flush()
		}
		if !hasStart {
			startSec = seg.StartSeconds
			endSec = seg.EndSeconds
			hasStart = true
		} else if seg.EndSeconds > endSec {
			endSec = seg.EndSeconds
		}
		lines = append(lines, txt)
		accRunes += r + 1
	}
	flush()
	return finalizeOwnedChunks("transcript:"+noteID, out)
}

// ChunkHighlight builds a highlight chunk combining surrounding quote context and user commentary.
func ChunkHighlight(h NoteHighlight, highlightNote Note, sourceTitle string) []KnowledgeChunk {
	summary := SummarizeDocument(highlightNote.Document)
	title := strings.TrimSpace(summary.Label)
	if title == "" {
		title = strings.TrimSpace(sourceTitle)
	}

	var parts []string
	quoteLine := strings.TrimSpace(strings.Join(filterNonEmpty([]string{
		strings.TrimSpace(h.QuotePrefix),
		strings.TrimSpace(h.Quote),
		strings.TrimSpace(h.QuoteSuffix),
	}), " "))
	if quoteLine != "" {
		parts = append(parts, quoteLine)
	}
	if noteText := strings.TrimSpace(summary.PlainText); noteText != "" && !strings.Contains(quoteLine, noteText) {
		parts = append(parts, noteText)
	}
	content := strings.TrimSpace(strings.Join(parts, "\n"))
	if content == "" {
		return nil
	}

	var path []string
	if st := strings.TrimSpace(sourceTitle); st != "" {
		path = append(path, st)
	}
	switch {
	case h.Page > 0:
		path = append(path, fmt.Sprintf("Highlight (Page %d)", h.Page))
	case h.TimestampSeconds > 0:
		path = append(path, fmt.Sprintf("Highlight (%s)", formatTimestamp(h.TimestampSeconds)))
	default:
		path = append(path, "Highlight")
	}

	var blockIDs []string
	if IsDocV2(highlightNote.Document) {
		var doc DocV2
		if json.Unmarshal(highlightNote.Document, &doc) == nil {
			blockIDs = collectTopBlockIDs(doc.Content)
		}
	}

	return finalizeOwnedChunks("highlight:"+highlightNote.ID, []KnowledgeChunk{{
		SourceKind:     ChunkKindHighlight,
		NoteID:         highlightNote.ID,
		BlockIDs:       blockIDs,
		HeadingPath:    path,
		PageNumber:     h.Page,
		StartSeconds:   h.TimestampSeconds,
		Title:          title,
		Content:        content,
		SourceRevision: highlightNote.Revision,
		SourceSHA256:   h.SourceSHA256,
	}})
}

type canvasFrameBox struct {
	id    string
	name  string
	x, y  float64
	w, h  float64
	area  float64
	order int
}

// ChunkCanvasScene extracts spatial chunks from a Workspace canvas: an L1 structural
// board overview manifest, framed/standalone text, canvas code blocks, native mindmaps
// (with ancestor paths), and labeled connections.
func ChunkCanvasScene(workspaceID, workspaceTitle string, workspaceVersion int, rawCanvasState string, noteLabels map[string]string) []KnowledgeChunk {
	return ChunkCanvasSceneWithHierarchy(workspaceID, workspaceTitle, workspaceVersion, rawCanvasState, noteLabels, nil)
}

// ChunkCanvasSceneWithHierarchy extracts spatial chunks plus a deterministic L1 Whiteboard
// Structural Manifest (Sections -> Cards, unlabeled & labeled arrow flows, mindmap roots,
// and child sub-boards) so holistic/orientation questions understand the full board layout.
func ChunkCanvasSceneWithHierarchy(workspaceID, workspaceTitle string, workspaceVersion int, rawCanvasState string, noteLabels map[string]string, childBoardTitles []string) []KnowledgeChunk {
	trimmedJSON := strings.TrimSpace(rawCanvasState)
	workspaceTitle = strings.TrimSpace(workspaceTitle)
	if trimmedJSON == "" && len(noteLabels) == 0 && len(childBoardTitles) == 0 {
		return nil
	}
	var outer struct {
		Data struct {
			Elements []json.RawMessage `json:"elements"`
			Mindmaps json.RawMessage   `json:"notespaceMindmaps"`
		} `json:"data"`
		Elements []json.RawMessage `json:"elements"`
		Mindmaps json.RawMessage   `json:"notespaceMindmaps"`
	}
	if trimmedJSON != "" {
		if err := json.Unmarshal([]byte(trimmedJSON), &outer); err != nil && len(noteLabels) == 0 && len(childBoardTitles) == 0 {
			return nil
		}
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

	type binding struct {
		ElementID string `json:"elementId"`
	}
	type canvasElem struct {
		ID           string   `json:"id"`
		Type         string   `json:"type"`
		IsDeleted    bool     `json:"isDeleted"`
		X            float64  `json:"x"`
		Y            float64  `json:"y"`
		Width        float64  `json:"width"`
		Height       float64  `json:"height"`
		Text         string   `json:"text"`
		Name         string   `json:"name"`
		FrameID      string   `json:"frameId"`
		StartBinding *binding `json:"startBinding"`
		EndBinding   *binding `json:"endBinding"`
		CustomData   struct {
			Note struct {
				NoteID string `json:"noteId"`
			} `json:"notespaceNote"`
			Mindmap struct {
				Label string `json:"label"`
			} `json:"notespaceMindmap"`
			Connection struct {
				Label string `json:"label"`
			} `json:"notespaceConnection"`
			ConnectionLabel string `json:"notespaceConnectionLabel"`
			CodeBlock       struct {
				Code     string `json:"code"`
				Language string `json:"language"`
			} `json:"notespaceCodeBlock"`
		} `json:"customData"`
	}

	parsedElems := make([]canvasElem, 0, len(elements))
	frameTitles := map[string]string{}
	elemLabels := map[string]string{}
	var frames []canvasFrameBox

	for _, rawElem := range elements {
		var el canvasElem
		if err := json.Unmarshal(rawElem, &el); err != nil || el.IsDeleted {
			continue
		}
		parsedElems = append(parsedElems, el)
		if el.Type == "frame" || el.Type == "magicframe" {
			name := strings.TrimSpace(el.Name)
			if name == "" {
				name = "Untitled Section"
			}
			frameTitles[el.ID] = name
			elemLabels[el.ID] = name
			if el.Width > 0 && el.Height > 0 {
				frames = append(frames, canvasFrameBox{
					id:    el.ID,
					name:  name,
					x:     el.X,
					y:     el.Y,
					w:     el.Width,
					h:     el.Height,
					area:  el.Width * el.Height,
					order: len(frames),
				})
			}
		}
		if el.CustomData.Note.NoteID != "" {
			if lbl := strings.TrimSpace(noteLabels[el.CustomData.Note.NoteID]); lbl != "" {
				elemLabels[el.ID] = lbl
			}
		}
		if el.Type == "text" {
			if txt := strings.TrimSpace(el.Text); txt != "" {
				elemLabels[el.ID] = TruncateRunes(txt, 80)
			}
		}
		if lbl := strings.TrimSpace(el.CustomData.Mindmap.Label); lbl != "" {
			elemLabels[el.ID] = lbl
		}
	}

	// Resolve geometric frame membership when a card sits visually inside a Section rectangle
	// without an explicit Excalidraw frameId binding.
	resolveFrameID := func(el canvasElem) string {
		if el.FrameID != "" {
			return el.FrameID
		}
		if el.Width <= 0 && el.Height <= 0 {
			return ""
		}
		cx := el.X + el.Width/2
		cy := el.Y + el.Height/2
		bestID := ""
		bestArea := 0.0
		for _, f := range frames {
			if cx >= f.x && cx <= f.x+f.w && cy >= f.y && cy <= f.y+f.h {
				if bestID == "" || f.area < bestArea {
					bestID = f.id
					bestArea = f.area
				}
			}
		}
		return bestID
	}

	var out []KnowledgeChunk
	framedTexts := map[string][]canvasElem{}
	var framedOrder []string
	sectionCards := map[string][]string{}
	var sectionCardOrder []string
	var unframedCards []string
	seenPlacedNoteID := map[string]bool{}
	var flowLines []string
	seenFlow := map[string]bool{}

	for _, el := range parsedElems {
		if noteID := el.CustomData.Note.NoteID; noteID != "" && !seenPlacedNoteID[noteID] {
			seenPlacedNoteID[noteID] = true
			label := strings.TrimSpace(noteLabels[noteID])
			if label == "" {
				label = "Untitled Card"
			}
			if fid := resolveFrameID(el); fid != "" {
				if _, exists := sectionCards[fid]; !exists {
					sectionCardOrder = append(sectionCardOrder, fid)
				}
				sectionCards[fid] = append(sectionCards[fid], label)
			} else {
				unframedCards = append(unframedCards, label)
			}
		}

		if el.Type == "text" {
			txt := strings.TrimSpace(el.Text)
			if txt == "" {
				continue
			}
			fid := resolveFrameID(el)
			if fid != "" {
				if _, exists := framedTexts[fid]; !exists {
					framedOrder = append(framedOrder, fid)
				}
				framedTexts[fid] = append(framedTexts[fid], el)
				continue
			}
			path := filterNonEmpty([]string{workspaceTitle})
			out = append(out, KnowledgeChunk{
				SourceKind:     ChunkKindCanvasText,
				WorkspaceID:    workspaceID,
				ElementID:      el.ID,
				HeadingPath:    path,
				Title:          workspaceTitle,
				Content:        txt,
				SourceRevision: workspaceVersion,
			})
			continue
		}

		if code := strings.TrimSpace(el.CustomData.CodeBlock.Code); code != "" {
			lang := strings.TrimSpace(el.CustomData.CodeBlock.Language)
			body := code
			if lang != "" {
				body = fmt.Sprintf("[%s]\n%s", lang, code)
			}
			path := filterNonEmpty([]string{workspaceTitle, frameTitles[resolveFrameID(el)]})
			for _, piece := range splitLongText(body, chunkHardMaxRunes, chunkSplitOverlap) {
				out = append(out, KnowledgeChunk{
					SourceKind:     ChunkKindCanvasText,
					WorkspaceID:    workspaceID,
					ElementID:      el.ID,
					HeadingPath:    cloneStringSlice(path),
					Title:          workspaceTitle,
					Content:        piece,
					SourceRevision: workspaceVersion,
				})
			}
		}

		connLabel := strings.TrimSpace(el.CustomData.Connection.Label)
		if connLabel == "" {
			connLabel = strings.TrimSpace(el.CustomData.ConnectionLabel)
		}
		src := ""
		dst := ""
		if el.StartBinding != nil {
			src = elemLabels[el.StartBinding.ElementID]
		}
		if el.EndBinding != nil {
			dst = elemLabels[el.EndBinding.ElementID]
		}
		if connLabel != "" {
			var content string
			switch {
			case src != "" && dst != "":
				content = fmt.Sprintf("%s —[%s]→ %s", src, connLabel, dst)
			case src != "":
				content = fmt.Sprintf("%s —[%s]", src, connLabel)
			case dst != "":
				content = fmt.Sprintf("[%s]→ %s", connLabel, dst)
			default:
				content = connLabel
			}
			if !seenFlow[content] && len(flowLines) < 24 {
				seenFlow[content] = true
				flowLines = append(flowLines, content)
			}
			path := filterNonEmpty([]string{workspaceTitle, "Connections"})
			out = append(out, KnowledgeChunk{
				SourceKind:     ChunkKindConnection,
				WorkspaceID:    workspaceID,
				ElementID:      el.ID,
				HeadingPath:    path,
				Title:          workspaceTitle,
				Content:        content,
				SourceRevision: workspaceVersion,
			})
		} else if el.Type == "arrow" && src != "" && dst != "" && src != dst {
			// Capture unlabeled directional flow (Card A -> Card B) in the L1 Board Manifest.
			flow := fmt.Sprintf("%s → %s", src, dst)
			if !seenFlow[flow] && len(flowLines) < 24 {
				seenFlow[flow] = true
				flowLines = append(flowLines, flow)
			}
		}

		if legacyLabel := strings.TrimSpace(el.CustomData.Mindmap.Label); legacyLabel != "" {
			path := filterNonEmpty([]string{workspaceTitle, "Mindmap"})
			out = append(out, KnowledgeChunk{
				SourceKind:     ChunkKindMindmap,
				WorkspaceID:    workspaceID,
				ElementID:      el.ID,
				HeadingPath:    path,
				Title:          workspaceTitle,
				Content:        legacyLabel,
				SourceRevision: workspaceVersion,
			})
		}
	}

	// Include any placed note labels from SQLite that were not matched to a parsed canvas element.
	if len(noteLabels) > len(seenPlacedNoteID) {
		extraIDs := make([]string, 0, len(noteLabels)-len(seenPlacedNoteID))
		for nid := range noteLabels {
			if !seenPlacedNoteID[nid] {
				extraIDs = append(extraIDs, nid)
			}
		}
		sort.Strings(extraIDs)
		for _, nid := range extraIDs {
			if lbl := strings.TrimSpace(noteLabels[nid]); lbl != "" {
				unframedCards = append(unframedCards, lbl)
			}
		}
	}

	// Emit framed text chunks grouped per frame/section.
	for _, frameID := range framedOrder {
		els := framedTexts[frameID]
		frameTitle := frameTitles[frameID]
		var lines []string
		if frameTitle != "" {
			lines = append(lines, frameTitle)
		}
		for _, el := range els {
			if txt := strings.TrimSpace(el.Text); txt != "" {
				lines = append(lines, txt)
			}
		}
		body := strings.TrimSpace(strings.Join(lines, "\n"))
		if body == "" {
			continue
		}
		path := filterNonEmpty([]string{workspaceTitle, frameTitle})
		for _, piece := range splitLongText(body, chunkHardMaxRunes, chunkSplitOverlap) {
			out = append(out, KnowledgeChunk{
				SourceKind:     ChunkKindCanvasText,
				WorkspaceID:    workspaceID,
				ElementID:      frameID,
				HeadingPath:    cloneStringSlice(path),
				Title:          workspaceTitle,
				Content:        piece,
				SourceRevision: workspaceVersion,
			})
		}
	}

	// Native mindmaps: emit node + ancestor path chunks and record root topics for the L1 manifest.
	var mindmapRoots []string
	type nativeMindmapNode struct {
		ID       string `json:"id"`
		ParentID string `json:"parentId"`
		Text     string `json:"text"`
	}
	type nativeMindmap struct {
		ID    string              `json:"id"`
		Nodes []nativeMindmapNode `json:"nodes"`
	}
	for _, rawMindmap := range mindmaps {
		var mm nativeMindmap
		if err := json.Unmarshal(rawMindmap, &mm); err != nil || len(mm.Nodes) == 0 {
			continue
		}
		byID := make(map[string]nativeMindmapNode, len(mm.Nodes))
		children := make(map[string][]nativeMindmapNode, len(mm.Nodes))
		for _, n := range mm.Nodes {
			byID[n.ID] = n
			if n.ParentID != "" {
				children[n.ParentID] = append(children[n.ParentID], n)
			} else if rt := strings.TrimSpace(n.Text); rt != "" {
				mindmapRoots = append(mindmapRoots, rt)
			}
		}
		ancestorPath := func(nodeID string) []string {
			var rev []string
			seen := map[string]bool{}
			cur := nodeID
			for cur != "" && !seen[cur] {
				seen[cur] = true
				n, ok := byID[cur]
				if !ok {
					break
				}
				if txt := strings.TrimSpace(n.Text); txt != "" {
					rev = append(rev, txt)
				}
				cur = n.ParentID
			}
			for i, j := 0, len(rev)-1; i < j; i, j = i+1, j-1 {
				rev[i], rev[j] = rev[j], rev[i]
			}
			return rev
		}

		for _, n := range mm.Nodes {
			txt := strings.TrimSpace(n.Text)
			if txt == "" {
				continue
			}
			kids := children[n.ID]
			if len(kids) == 0 && n.ParentID != "" {
				if p, ok := byID[n.ParentID]; ok && strings.TrimSpace(p.Text) != "" {
					continue
				}
			}
			ancestors := ancestorPath(n.ID)
			path := filterNonEmpty(append([]string{workspaceTitle}, ancestors...))
			var lines []string
			lines = append(lines, strings.Join(ancestors, " > "))
			for _, kid := range kids {
				if kt := strings.TrimSpace(kid.Text); kt != "" {
					lines = append(lines, "- "+kt)
				}
			}
			out = append(out, KnowledgeChunk{
				SourceKind:     ChunkKindMindmap,
				WorkspaceID:    workspaceID,
				ElementID:      mm.ID + ":" + n.ID,
				HeadingPath:    path,
				Title:          workspaceTitle,
				Content:        strings.Join(lines, "\n"),
				SourceRevision: workspaceVersion,
			})
		}
	}

	// Return spatial chunks cleanly (L1 Whiteboard Structural Overview is built on-demand via
	// BuildWhiteboardOverviewChunk so it never bloats vector embeddings or duplicates keyword BM25 hits).
	return finalizeOwnedChunks("workspace:"+workspaceID, out)
}

// BuildWhiteboardOverviewChunk synthesizes a live L1 Whiteboard Structural Manifest
// (Sections -> Cards via frameId or geometric containment, unlabeled & labeled arrow flows,
// mindmap roots, and child sub-boards) on demand for holistic orientation & study-path queries.
func BuildWhiteboardOverviewChunk(workspaceID, workspaceTitle string, workspaceVersion int, rawCanvasState string, noteLabels map[string]string, childBoardTitles []string) (EvidenceChunk, bool) {
	trimmedJSON := strings.TrimSpace(rawCanvasState)
	workspaceTitle = strings.TrimSpace(workspaceTitle)
	if trimmedJSON == "" && len(noteLabels) == 0 && len(childBoardTitles) == 0 {
		return EvidenceChunk{}, false
	}
	var outer struct {
		Data struct {
			Elements []json.RawMessage `json:"elements"`
			Mindmaps json.RawMessage   `json:"notespaceMindmaps"`
		} `json:"data"`
		Elements []json.RawMessage `json:"elements"`
		Mindmaps json.RawMessage   `json:"notespaceMindmaps"`
	}
	if trimmedJSON != "" {
		_ = json.Unmarshal([]byte(trimmedJSON), &outer)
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

	type binding struct {
		ElementID string `json:"elementId"`
	}
	type canvasElem struct {
		ID           string   `json:"id"`
		Type         string   `json:"type"`
		IsDeleted    bool     `json:"isDeleted"`
		X            float64  `json:"x"`
		Y            float64  `json:"y"`
		Width        float64  `json:"width"`
		Height       float64  `json:"height"`
		Text         string   `json:"text"`
		Name         string   `json:"name"`
		FrameID      string   `json:"frameId"`
		StartBinding *binding `json:"startBinding"`
		EndBinding   *binding `json:"endBinding"`
		CustomData   struct {
			Note struct {
				NoteID string `json:"noteId"`
			} `json:"notespaceNote"`
			Mindmap struct {
				Label string `json:"label"`
			} `json:"notespaceMindmap"`
			Connection struct {
				Label string `json:"label"`
			} `json:"notespaceConnection"`
			ConnectionLabel string `json:"notespaceConnectionLabel"`
		} `json:"customData"`
	}

	parsedElems := make([]canvasElem, 0, len(elements))
	frameTitles := map[string]string{}
	elemLabels := map[string]string{}
	var frames []canvasFrameBox
	for _, rawElem := range elements {
		var el canvasElem
		if err := json.Unmarshal(rawElem, &el); err != nil || el.IsDeleted {
			continue
		}
		parsedElems = append(parsedElems, el)
		if el.Type == "frame" || el.Type == "magicframe" {
			name := strings.TrimSpace(el.Name)
			if name == "" {
				name = "Untitled Section"
			}
			frameTitles[el.ID] = name
			elemLabels[el.ID] = name
			if el.Width > 0 && el.Height > 0 {
				frames = append(frames, canvasFrameBox{
					id: el.ID, name: name, x: el.X, y: el.Y, w: el.Width, h: el.Height, area: el.Width * el.Height, order: len(frames),
				})
			}
		}
		if el.CustomData.Note.NoteID != "" {
			if lbl := strings.TrimSpace(noteLabels[el.CustomData.Note.NoteID]); lbl != "" {
				elemLabels[el.ID] = lbl
			}
		}
		if el.Type == "text" {
			if txt := strings.TrimSpace(el.Text); txt != "" {
				elemLabels[el.ID] = TruncateRunes(txt, 80)
			}
		}
		if lbl := strings.TrimSpace(el.CustomData.Mindmap.Label); lbl != "" {
			elemLabels[el.ID] = lbl
		}
	}

	resolveFrameID := func(el canvasElem) string {
		if el.FrameID != "" {
			return el.FrameID
		}
		if el.Width <= 0 && el.Height <= 0 {
			return ""
		}
		cx, cy := el.X+el.Width/2, el.Y+el.Height/2
		bestID := ""
		bestArea := 0.0
		for _, f := range frames {
			if cx >= f.x && cx <= f.x+f.w && cy >= f.y && cy <= f.y+f.h {
				if bestID == "" || f.area < bestArea {
					bestID = f.id
					bestArea = f.area
				}
			}
		}
		return bestID
	}

	sectionCards := map[string][]string{}
	var sectionCardOrder []string
	var unframedCards []string
	seenPlacedNoteID := map[string]bool{}
	var flowLines []string
	seenFlow := map[string]bool{}

	for _, el := range parsedElems {
		if noteID := el.CustomData.Note.NoteID; noteID != "" && !seenPlacedNoteID[noteID] {
			seenPlacedNoteID[noteID] = true
			label := strings.TrimSpace(noteLabels[noteID])
			if label == "" {
				label = "Untitled Card"
			}
			if fid := resolveFrameID(el); fid != "" {
				if _, exists := sectionCards[fid]; !exists {
					sectionCardOrder = append(sectionCardOrder, fid)
				}
				sectionCards[fid] = append(sectionCards[fid], label)
			} else {
				unframedCards = append(unframedCards, label)
			}
		}
		connLabel := strings.TrimSpace(el.CustomData.Connection.Label)
		if connLabel == "" {
			connLabel = strings.TrimSpace(el.CustomData.ConnectionLabel)
		}
		src, dst := "", ""
		if el.StartBinding != nil {
			src = elemLabels[el.StartBinding.ElementID]
		}
		if el.EndBinding != nil {
			dst = elemLabels[el.EndBinding.ElementID]
		}
		if connLabel != "" {
			flow := connLabel
			if src != "" && dst != "" {
				flow = fmt.Sprintf("%s —[%s]→ %s", src, connLabel, dst)
			} else if src != "" {
				flow = fmt.Sprintf("%s —[%s]", src, connLabel)
			} else if dst != "" {
				flow = fmt.Sprintf("[%s]→ %s", connLabel, dst)
			}
			if !seenFlow[flow] && len(flowLines) < 24 {
				seenFlow[flow] = true
				flowLines = append(flowLines, flow)
			}
		} else if el.Type == "arrow" && src != "" && dst != "" && src != dst {
			flow := fmt.Sprintf("%s → %s", src, dst)
			if !seenFlow[flow] && len(flowLines) < 24 {
				seenFlow[flow] = true
				flowLines = append(flowLines, flow)
			}
		}
	}

	if len(noteLabels) > len(seenPlacedNoteID) {
		extraIDs := make([]string, 0, len(noteLabels)-len(seenPlacedNoteID))
		for nid := range noteLabels {
			if !seenPlacedNoteID[nid] {
				extraIDs = append(extraIDs, nid)
			}
		}
		sort.Strings(extraIDs)
		for _, nid := range extraIDs {
			if lbl := strings.TrimSpace(noteLabels[nid]); lbl != "" {
				unframedCards = append(unframedCards, lbl)
			}
		}
	}

	var mindmapRoots []string
	type mmNode struct {
		ParentID string `json:"parentId"`
		Text     string `json:"text"`
	}
	type mmDoc struct {
		Nodes []mmNode `json:"nodes"`
	}
	for _, rawMM := range mindmaps {
		var mm mmDoc
		if json.Unmarshal(rawMM, &mm) == nil {
			for _, n := range mm.Nodes {
				if n.ParentID == "" {
					if rt := strings.TrimSpace(n.Text); rt != "" {
						mindmapRoots = append(mindmapRoots, rt)
					}
				}
			}
		}
	}

	manifest := buildWhiteboardManifestContent(
		workspaceTitle, childBoardTitles, frames, frameTitles,
		sectionCardOrder, sectionCards, unframedCards, mindmapRoots, flowLines,
	)
	if manifest == "" {
		return EvidenceChunk{}, false
	}
	return EvidenceChunk{
		ChunkID:        "board_overview_" + workspaceID,
		SourceKind:     ChunkKindCanvasText,
		WorkspaceID:    workspaceID,
		ElementID:      "board_overview",
		HeadingPath:    filterNonEmpty([]string{workspaceTitle, "Whiteboard Overview"}),
		Title:          workspaceTitle,
		Content:        manifest,
		SourceRevision: workspaceVersion,
		Score:          0.95,
		Signals:        []string{"board_overview"},
	}, true
}

func buildWhiteboardManifestContent(
	workspaceTitle string,
	childBoardTitles []string,
	frames []canvasFrameBox,
	frameTitles map[string]string,
	sectionCardOrder []string,
	sectionCards map[string][]string,
	unframedCards []string,
	mindmapRoots []string,
	flowLines []string,
) string {
	hasContent := len(childBoardTitles) > 0 || len(sectionCards) > 0 || len(unframedCards) > 0 || len(frames) > 0 || len(mindmapRoots) > 0 || len(flowLines) > 0
	if !hasContent {
		return ""
	}
	var lines []string
	if workspaceTitle != "" {
		lines = append(lines, "Whiteboard Overview: "+workspaceTitle)
	} else {
		lines = append(lines, "Whiteboard Overview")
	}
	if len(childBoardTitles) > 0 {
		lines = append(lines, "Sub-boards: "+strings.Join(dedupStrings(childBoardTitles), ", "))
	}

	// List every Section/Frame along with the Cards placed inside it.
	seenFrame := map[string]bool{}
	var sectionLines []string
	for _, f := range frames {
		if seenFrame[f.id] {
			continue
		}
		seenFrame[f.id] = true
		cards := sectionCards[f.id]
		if len(cards) > 0 {
			sectionLines = append(sectionLines, fmt.Sprintf("- Section %q: %s", f.name, strings.Join(cards, "; ")))
		} else {
			sectionLines = append(sectionLines, fmt.Sprintf("- Section %q", f.name))
		}
	}
	for _, fid := range sectionCardOrder {
		if seenFrame[fid] {
			continue
		}
		seenFrame[fid] = true
		name := frameTitles[fid]
		if name == "" {
			name = "Section"
		}
		sectionLines = append(sectionLines, fmt.Sprintf("- Section %q: %s", name, strings.Join(sectionCards[fid], "; ")))
	}
	if len(sectionLines) > 0 {
		lines = append(lines, "Sections & Cards:")
		lines = append(lines, sectionLines...)
	}
	if len(unframedCards) > 0 {
		lines = append(lines, "Cards on Whiteboard: "+strings.Join(unframedCards, "; "))
	}
	if len(mindmapRoots) > 0 {
		lines = append(lines, "Mindmaps: "+strings.Join(dedupStrings(mindmapRoots), "; "))
	}
	if len(flowLines) > 0 {
		lines = append(lines, "Visual Connections:")
		for _, fl := range flowLines {
			lines = append(lines, "- "+fl)
		}
	}
	return TruncateRunes(strings.Join(lines, "\n"), chunkHardMaxRunes)
}

func finalizeOwnedChunks(ownerKey string, chunks []KnowledgeChunk) []KnowledgeChunk {
	if len(chunks) == 0 {
		return nil
	}
	dupCount := make(map[string]int, len(chunks))
	out := make([]KnowledgeChunk, 0, len(chunks))
	for i := range chunks {
		c := chunks[i]
		c.Content = strings.TrimSpace(c.Content)
		if c.Content == "" {
			continue
		}
		if c.HeadingPath == nil {
			c.HeadingPath = []string{}
		}
		c.Ordinal = len(out)
		c.ContentHash = ChunkContentHash(c)
		idx := dupCount[c.ContentHash]
		dupCount[c.ContentHash] = idx + 1
		c.ID = DeterministicChunkID(ownerKey, c.ContentHash, idx)
		out = append(out, c)
	}
	return out
}

func buildNoteChunkMetadataSuffix(tags []Tag, propText string) string {
	var parts []string
	if len(tags) > 0 {
		names := make([]string, 0, len(tags))
		for _, t := range tags {
			if name := strings.TrimSpace(t.Name); name != "" {
				names = append(names, "#"+name)
			}
		}
		sort.Strings(names)
		if len(names) > 0 {
			parts = append(parts, "Tags: "+strings.Join(names, " "))
		}
	}
	if propText = strings.TrimSpace(propText); propText != "" {
		parts = append(parts, "Properties: "+propText)
	}
	return strings.Join(parts, "\n")
}

func isShortWholeCard(doc DocV2, plainText, metaSuffix string) bool {
	total := utf8.RuneCountInString(plainText) + utf8.RuneCountInString(metaSuffix)
	if total > shortCardMaxRunes {
		return false
	}
	headingCount := 0
	for _, n := range doc.Content {
		switch n.Type {
		case "heading":
			headingCount++
			if headingCount > 1 {
				return false
			}
		case "codeBlock":
			if utf8.RuneCountInString(renderCodeBlock(n)) >= codeOwnChunkMinRunes {
				return false
			}
		case "table":
			if len(n.Content) > 8 {
				return false
			}
		}
	}
	return true
}

func collectTopBlockIDs(nodes []DocNode) []string {
	var ids []string
	for _, n := range nodes {
		if id := nodeBlockID(n); id != "" {
			ids = append(ids, id)
		}
	}
	return dedupStrings(ids)
}

func renderBlocksText(nodes []DocNode) string {
	var lines []string
	for _, n := range nodes {
		if s := strings.TrimSpace(renderBlockNode(n)); s != "" {
			lines = append(lines, s)
		}
	}
	return strings.Join(lines, "\n")
}

func renderBlockNode(n DocNode) string {
	switch n.Type {
	case "paragraph", "heading", "toggleSummary":
		return strings.TrimSpace(inlineReadableText(n.Content))
	case "codeBlock":
		return renderCodeBlock(n)
	case "mathBlock":
		return strings.TrimSpace(nodeStringAttr(n, "latex"))
	case "mermaidBlock":
		return strings.TrimSpace(nodeStringAttr(n, "code"))
	case "bulletList", "orderedList", "taskList":
		var lines []string
		for _, item := range n.Content {
			if sub := strings.TrimSpace(renderBlocksText(item.Content)); sub != "" {
				lines = append(lines, "- "+sub)
			}
		}
		return strings.Join(lines, "\n")
	case "blockquote", "callout", "toggleBlock", "toggleContent", "listItem", "taskItem":
		return renderBlocksText(n.Content)
	case "table":
		return strings.Join(renderTableRowChunks(n, chunkHardMaxRunes), "\n")
	case "imageBlock":
		return strings.TrimSpace(strings.Join(filterNonEmpty([]string{
			collapseWhitespace(nodeStringAttr(n, "alt")),
			collapseWhitespace(nodeStringAttr(n, "caption")),
		}), " "))
	case "mediaBlock":
		return collapseWhitespace(nodeStringAttr(n, "title"))
	case "bookmarkBlock":
		return strings.TrimSpace(strings.Join(filterNonEmpty([]string{
			collapseWhitespace(nodeStringAttr(n, "title")),
			collapseWhitespace(nodeStringAttr(n, "url")),
			collapseWhitespace(nodeStringAttr(n, "description")),
		}), " "))
	case "embedBlock":
		return collapseWhitespace(nodeStringAttr(n, "label"))
	default:
		if len(n.Content) > 0 {
			return renderBlocksText(n.Content)
		}
		return ""
	}
}

func renderCodeBlock(n DocNode) string {
	var sb strings.Builder
	for _, child := range n.Content {
		if child.Type == "text" {
			sb.WriteString(child.Text)
		}
	}
	code := strings.TrimSpace(sb.String())
	if code == "" {
		return ""
	}
	lang := strings.TrimSpace(nodeStringAttr(n, "language"))
	if lang != "" {
		return fmt.Sprintf("```%s\n%s\n```", lang, code)
	}
	return code
}

func renderTableRowChunks(table DocNode, maxRunes int) []string {
	var rows []string
	for _, row := range table.Content {
		if row.Type != "tableRow" {
			continue
		}
		var cells []string
		for _, cell := range row.Content {
			var sub []string
			collectCellLines(cell.Content, &sub)
			cells = append(cells, strings.TrimSpace(strings.Join(sub, " ")))
		}
		line := strings.TrimSpace(strings.Join(cells, " | "))
		if line != "" {
			rows = append(rows, line)
		}
	}
	if len(rows) == 0 {
		return nil
	}
	header := rows[0]
	if len(rows) == 1 {
		return []string{header}
	}
	var chunks []string
	cur := []string{header}
	curRunes := utf8.RuneCountInString(header)
	for _, row := range rows[1:] {
		r := utf8.RuneCountInString(row) + 1
		if len(cur) > 1 && curRunes+r > maxRunes {
			chunks = append(chunks, strings.Join(cur, "\n"))
			cur = []string{header, row}
			curRunes = utf8.RuneCountInString(header) + r
		} else {
			cur = append(cur, row)
			curRunes += r
		}
	}
	if len(cur) > 0 {
		chunks = append(chunks, strings.Join(cur, "\n"))
	}
	return chunks
}

func splitLongText(text string, maxRunes, overlap int) []string {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil
	}
	runes := []rune(text)
	if len(runes) <= maxRunes {
		return []string{text}
	}
	if overlap >= maxRunes/2 {
		overlap = maxRunes / 4
	}
	var pieces []string
	start := 0
	for start < len(runes) {
		end := min(len(runes), start+maxRunes)
		if end < len(runes) {
			// Prefer breaking on newline, sentence end, or whitespace within the last 25% of the window.
			floor := start + (maxRunes*3)/4
			cut := -1
			for i := end; i > floor; i-- {
				r := runes[i-1]
				if r == '\n' {
					cut = i
					break
				}
				if (r == '.' || r == '!' || r == '?') && i < len(runes) && unicode.IsSpace(runes[i]) {
					cut = i
					break
				}
			}
			if cut < 0 {
				for i := end; i > floor; i-- {
					if unicode.IsSpace(runes[i-1]) {
						cut = i
						break
					}
				}
			}
			if cut > start {
				end = cut
			}
		}
		piece := strings.TrimSpace(string(runes[start:end]))
		if piece != "" {
			pieces = append(pieces, piece)
		}
		if end >= len(runes) {
			break
		}
		next := end - overlap
		if next <= start {
			next = end
		}
		start = next
	}
	return pieces
}

func tailOverlapSnippet(text string, maxRunes int) string {
	text = strings.TrimSpace(text)
	if text == "" || maxRunes <= 0 {
		return ""
	}
	runes := []rune(text)
	if len(runes) <= maxRunes {
		return text
	}
	start := len(runes) - maxRunes
	// Advance to the next clean word/sentence boundary within the first third of the tail.
	limit := min(len(runes), start+maxRunes/3)
	for i := start; i < limit; i++ {
		if unicode.IsSpace(runes[i]) {
			start = i + 1
			break
		}
	}
	if start >= len(runes) {
		return ""
	}
	return strings.TrimSpace(string(runes[start:]))
}

func formatTimestamp(seconds float64) string {
	if seconds < 0 {
		seconds = 0
	}
	total := int(seconds)
	h := total / 3600
	m := (total % 3600) / 60
	s := total % 60
	if h > 0 {
		return fmt.Sprintf("%d:%02d:%02d", h, m, s)
	}
	return fmt.Sprintf("%02d:%02d", m, s)
}

func cloneStringSlice(in []string) []string {
	if len(in) == 0 {
		return []string{}
	}
	out := make([]string, len(in))
	copy(out, in)
	return out
}

func dedupStrings(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		if s == "" {
			continue
		}
		if _, ok := seen[s]; ok {
			continue
		}
		seen[s] = struct{}{}
		out = append(out, s)
	}
	return out
}

func filterNonEmpty(in []string) []string {
	out := make([]string, 0, len(in))
	for _, s := range in {
		if t := strings.TrimSpace(s); t != "" {
			out = append(out, t)
		}
	}
	return out
}
