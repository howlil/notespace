package domain

import (
	"encoding/json"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

var (
	mdBlockIDScanRe       = regexp.MustCompile(`(?:^|\s)\^([A-Za-z0-9_-]{1,128})\b`)
	mdStandaloneBlockIDRe = regexp.MustCompile(`^\s*\^([A-Za-z0-9_-]{1,128})\s*$`)
	mdTrailingBlockIDRe   = regexp.MustCompile(`(?:^|[ \t]+)\^([A-Za-z0-9_-]{1,128})\s*$`)
	mdHeadingRe           = regexp.MustCompile(`^(#{1,6})(?:[ \t]+(.*))?$`)
	mdHRRe                = regexp.MustCompile(`^\s*(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$`)
	mdTaskItemRe          = regexp.MustCompile(`^([ \t]*)(?:[-+*]|\d{1,9}[.)])[ \t]+\[([ xX])\](?:[ \t]+(.*))?$`)
	mdBulletItemRe        = regexp.MustCompile(`^([ \t]*)[-+*][ \t]+(.*)$`)
	mdOrderedItemRe       = regexp.MustCompile(`^([ \t]*)(\d{1,9})[.)][ \t]+(.*)$`)
	mdCalloutRe           = regexp.MustCompile(`^\[!([A-Za-z0-9_-]+)\](?:[ \t]+(.*))?$`)
	mdStandaloneImgRe     = regexp.MustCompile(`^\s*!\[((?:\\.|[^\]\\\n])*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)(?:[ \t]+\^([A-Za-z0-9_-]{1,128}))?\s*$`)
	mdStandaloneMediaRe   = regexp.MustCompile(`(?i)^\s*\[(audio|video|pdf|file|embed):[ \t]*((?:\\.|[^\]\\\n])*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)(?:[ \t]+\^([A-Za-z0-9_-]{1,128}))?\s*$`)
	mdInlineImgRe         = regexp.MustCompile(`(^|[^\\])!\[((?:\\.|[^\]\\\n])*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)`)
	mdAssetIDRe           = regexp.MustCompile(`/assets/([^/?#\s)"']+)`)
	mdDetailsOpenRe       = regexp.MustCompile(`(?i)^\s*<details(\s[^>]*)?>`)
	mdDetailsCloseRe      = regexp.MustCompile(`(?i)</details>\s*$`)
	mdSummaryTagRe        = regexp.MustCompile(`(?is)<summary([^>]*)>(.*?)</summary>`)
	mdSummaryHeadingTagRe = regexp.MustCompile(`(?is)^\s*<h([1-6])[^>]*>(.*?)</h[1-6]>\s*$`)
	mdSummaryHeadingAttr  = regexp.MustCompile(`(?i)data-heading-level\s*=\s*["']?([1-6])["']?`)
	mdInlineMarkTagRe     = regexp.MustCompile(`(?is)^<mark(?:\s+data-tone=["']([^"']+)["'])?[^>]*>(.*?)</mark>`)
	mdInlineSpanColorRe   = regexp.MustCompile(`(?is)^<span\s+data-color=["']([^"']+)["'][^>]*>(.*?)</span>`)
	mdInlineUnderlineRe   = regexp.MustCompile(`(?is)^<u>(.*?)</u>`)
	mdInlineBrRe          = regexp.MustCompile(`(?i)^<br\s*/?>`)
	mdWorkspaceOnlyRe     = regexp.MustCompile(`^/workspaces/([^/?#\s]+)$`)
)

// ConvertMarkdownToDocV2 converts Notespace Markdown into Canonical Block Document JSON v2.
func ConvertMarkdownToDocV2(markdown string) (json.RawMessage, error) {
	normalized := strings.ReplaceAll(markdown, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	if strings.TrimSpace(normalized) == "" {
		return EmptyDocV2(), nil
	}

	p := newMDParser(normalized)
	blocks := p.parseBlocks(strings.Split(normalized, "\n"), 0)
	if len(blocks) == 0 {
		blocks = []DocNode{p.emptyParagraph("")}
	}

	doc := DocV2{
		Type:    "doc",
		Version: DocV2Version,
		Content: blocks,
	}
	return marshalDocV2(doc)
}

type mdParser struct {
	usedIDs map[string]bool
	seq     int
}

func newMDParser(src string) *mdParser {
	used := map[string]bool{}
	for _, m := range mdBlockIDScanRe.FindAllStringSubmatch(src, -1) {
		if len(m) >= 2 && ValidBlockID(m[1]) {
			used[m[1]] = true
		}
	}
	return &mdParser{usedIDs: used}
}

func (p *mdParser) nextBlockID() string {
	for {
		p.seq++
		cand := fmt.Sprintf("b%05d", p.seq)
		if !p.usedIDs[cand] {
			p.usedIDs[cand] = true
			return cand
		}
	}
}

func (p *mdParser) resolveBlockID(explicit string) string {
	if explicit != "" && ValidBlockID(explicit) {
		p.usedIDs[explicit] = true
		return explicit
	}
	return p.nextBlockID()
}

func (p *mdParser) emptyParagraph(blockID string) DocNode {
	return DocNode{
		Type:  "paragraph",
		Attrs: map[string]any{"blockId": p.resolveBlockID(blockID)},
	}
}

func stripTrailingBlockID(line string) (string, string) {
	m := mdTrailingBlockIDRe.FindStringSubmatchIndex(line)
	if m == nil {
		return line, ""
	}
	id := line[m[2]:m[3]]
	// Do not strip if preceded by a backslash escape like \^id.
	if m[0] > 0 && line[m[0]-1] == '\\' {
		return line, ""
	}
	return strings.TrimRight(line[:m[0]], " \t"), id
}

func extractAssetIDFromURL(raw string) string {
	m := mdAssetIDRe.FindStringSubmatch(raw)
	if len(m) >= 2 {
		if unescaped, err := url.PathUnescape(m[1]); err == nil && unescaped != "" {
			return unescaped
		}
		return m[1]
	}
	return ""
}

func (p *mdParser) parseBlocks(lines []string, depth int) []DocNode {
	if depth > MaxDocumentDepth-8 {
		// Safety guard against pathological nesting: flatten remaining text into a paragraph.
		text := strings.TrimSpace(strings.Join(lines, "\n"))
		if text == "" {
			return nil
		}
		return []DocNode{{
			Type:    "paragraph",
			Attrs:   map[string]any{"blockId": p.nextBlockID()},
			Content: []DocNode{{Type: "text", Text: text}},
		}}
	}

	var out []DocNode
	i := 0
	for i < len(lines) {
		line := lines[i]
		trimmed := strings.TrimSpace(line)

		if trimmed == "" {
			i++
			continue
		}

		// 1. Standalone ^blockId line attaches to the immediately preceding block.
		if m := mdStandaloneBlockIDRe.FindStringSubmatch(trimmed); len(m) >= 2 && len(out) > 0 {
			if out[len(out)-1].Attrs == nil {
				out[len(out)-1].Attrs = map[string]any{}
			}
			out[len(out)-1].Attrs["blockId"] = p.resolveBlockID(m[1])
			i++
			continue
		}

		// 2. Fenced code block or mermaid block.
		if fence := fenceOf(trimmed); fence != "" {
			lang := strings.TrimSpace(trimmed[len(fence):])
			if fields := strings.Fields(lang); len(fields) > 0 {
				lang = fields[0]
			} else {
				lang = ""
			}
			i++
			var body []string
			for i < len(lines) {
				curTrim := strings.TrimSpace(lines[i])
				if closeFence := fenceOf(curTrim); closeFence != "" && closeFence[0] == fence[0] && len(closeFence) >= len(fence) && strings.TrimSpace(curTrim[len(closeFence):]) == "" {
					i++
					break
				}
				body = append(body, lines[i])
				i++
			}
			code := strings.Join(body, "\n")
			if strings.EqualFold(lang, "mermaid") {
				out = append(out, DocNode{
					Type: "mermaidBlock",
					Attrs: map[string]any{
						"blockId":  p.nextBlockID(),
						"source":   code,
						"viewMode": "diagram",
					},
				})
			} else {
				attrs := map[string]any{"blockId": p.nextBlockID()}
				if lang != "" {
					attrs["language"] = lang
				}
				node := DocNode{Type: "codeBlock", Attrs: attrs}
				if code != "" {
					node.Content = []DocNode{{Type: "text", Text: code}}
				}
				out = append(out, node)
			}
			continue
		}

		// 3. Display math block ($$...$$ single line or multi-line).
		if strings.HasPrefix(trimmed, "$$") {
			rest := strings.TrimSpace(trimmed[2:])
			if rest != "" && strings.HasSuffix(rest, "$$") && len(rest) >= 2 {
				latex := strings.TrimSpace(rest[:len(rest)-2])
				out = append(out, DocNode{
					Type: "mathBlock",
					Attrs: map[string]any{
						"blockId": p.nextBlockID(),
						"latex":   latex,
					},
				})
				i++
				continue
			}
			if rest == "" {
				i++
				var body []string
				for i < len(lines) {
					if strings.TrimSpace(lines[i]) == "$$" {
						i++
						break
					}
					body = append(body, lines[i])
					i++
				}
				out = append(out, DocNode{
					Type: "mathBlock",
					Attrs: map[string]any{
						"blockId": p.nextBlockID(),
						"latex":   strings.Join(body, "\n"),
					},
				})
				continue
			}
		}

		// 4. <details> toggle block.
		if mdDetailsOpenRe.MatchString(line) {
			toggleNode, nextIdx := p.parseDetails(lines, i, depth)
			out = append(out, toggleNode)
			i = nextIdx
			continue
		}

		// 5. Heading (# .. ######).
		if m := mdHeadingRe.FindStringSubmatch(trimmed); len(m) >= 2 {
			level := len(m[1])
			contentRaw, explicitID := stripTrailingBlockID(strings.TrimSpace(m[2]))
			inlines := p.parseInline(contentRaw, nil)
			node := DocNode{
				Type: "heading",
				Attrs: map[string]any{
					"blockId": p.resolveBlockID(explicitID),
					"level":   level,
				},
				Content: inlines,
			}
			out = append(out, node)
			i++
			continue
		}

		// 6. Horizontal rule (check before bullet list!).
		if mdHRRe.MatchString(trimmed) {
			out = append(out, DocNode{
				Type:  "horizontalRule",
				Attrs: map[string]any{"blockId": p.nextBlockID()},
			})
			i++
			continue
		}

		// 7. Blockquote / Callout.
		if strings.HasPrefix(trimmed, ">") {
			bqNode, nextIdx := p.parseBlockquote(lines, i, depth)
			out = append(out, bqNode)
			i = nextIdx
			continue
		}

		// 8. GFM Table (header row + separator row).
		if i+1 < len(lines) && strings.Contains(line, "|") && tableRule.MatchString(strings.TrimSpace(lines[i+1])) {
			tblNode, nextIdx := p.parseTable(lines, i)
			out = append(out, tblNode)
			i = nextIdx
			continue
		}

		// 9. Lists (task, bullet, ordered).
		if kind, _, _, _ := matchListLine(line); kind != "" {
			listNode, nextIdx := p.parseList(lines, i, depth)
			out = append(out, listNode)
			i = nextIdx
			continue
		}

		// 10. Standalone media block: [audio|video|pdf|file|embed: title](src)
		if m := mdStandaloneMediaRe.FindStringSubmatch(line); len(m) >= 4 && isSafeURL(m[3]) {
			mediaType := strings.ToLower(strings.TrimSpace(m[1]))
			title := unescapeMarkdown(strings.TrimSpace(m[2]))
			src := strings.TrimSpace(m[3])
			explicitID := m[4]
			attrs := map[string]any{
				"blockId":   p.resolveBlockID(explicitID),
				"mediaType": mediaType,
				"src":       src,
			}
			if title != "" {
				attrs["title"] = title
			}
			if assetID := extractAssetIDFromURL(src); assetID != "" {
				attrs["assetId"] = assetID
			}
			out = append(out, DocNode{Type: "mediaBlock", Attrs: attrs})
			i++
			continue
		}

		// 11. Standalone image or internal embed: ![alt](src)
		if m := mdStandaloneImgRe.FindStringSubmatch(line); len(m) >= 3 {
			alt := unescapeMarkdown(m[1])
			src := strings.TrimSpace(m[2])
			explicitID := m[3]
			if blockNode, ok := p.imageOrEmbedBlock(alt, src, explicitID); ok {
				out = append(out, blockNode)
				i++
				continue
			}
		}

		// 12. Paragraph (collect consecutive non-block lines).
		var paraLines []string
		for i < len(lines) {
			cur := lines[i]
			curTrim := strings.TrimSpace(cur)
			if curTrim == "" {
				break
			}
			if len(paraLines) > 0 && startsNewBlock(lines, i) {
				break
			}
			paraLines = append(paraLines, cur)
			i++
		}
		out = append(out, p.buildParagraphBlocks(paraLines)...)
	}

	return out
}

func startsNewBlock(lines []string, i int) bool {
	trimmed := strings.TrimSpace(lines[i])
	if trimmed == "" {
		return true
	}
	if mdStandaloneBlockIDRe.MatchString(trimmed) ||
		fenceOf(trimmed) != "" ||
		strings.HasPrefix(trimmed, "$$") ||
		mdDetailsOpenRe.MatchString(lines[i]) ||
		mdHeadingRe.MatchString(trimmed) ||
		mdHRRe.MatchString(trimmed) ||
		strings.HasPrefix(trimmed, ">") ||
		mdStandaloneMediaRe.MatchString(lines[i]) ||
		mdStandaloneImgRe.MatchString(lines[i]) {
		return true
	}
	if i+1 < len(lines) && strings.Contains(lines[i], "|") && tableRule.MatchString(strings.TrimSpace(lines[i+1])) {
		return true
	}
	if kind, _, _, _ := matchListLine(lines[i]); kind != "" {
		return true
	}
	return false
}

func (p *mdParser) imageOrEmbedBlock(alt, src, explicitID string) (DocNode, bool) {
	if noteID, targetBlockID, ok := internalNoteTarget(src); ok {
		targetType := "note"
		if targetBlockID != "" {
			targetType = "block"
		}
		attrs := map[string]any{
			"blockId":      p.resolveBlockID(explicitID),
			"targetType":   targetType,
			"targetNoteId": noteID,
		}
		if targetBlockID != "" && ValidBlockID(targetBlockID) {
			attrs["targetBlockId"] = targetBlockID
		}
		if strings.TrimSpace(alt) != "" {
			attrs["label"] = alt
		}
		return DocNode{Type: "embedBlock", Attrs: attrs}, true
	}
	if isSafeURL(src) {
		attrs := map[string]any{
			"blockId": p.resolveBlockID(explicitID),
			"src":     src,
		}
		if alt != "" {
			attrs["alt"] = alt
		}
		if assetID := extractAssetIDFromURL(src); assetID != "" {
			attrs["assetId"] = assetID
		}
		return DocNode{Type: "imageBlock", Attrs: attrs}, true
	}
	return DocNode{}, false
}

func (p *mdParser) buildParagraphBlocks(paraLines []string) []DocNode {
	if len(paraLines) == 0 {
		return nil
	}
	// Strip trailing ^blockId from the final line of the paragraph.
	lastIdx := len(paraLines) - 1
	cleanedLast, explicitID := stripTrailingBlockID(paraLines[lastIdx])
	paraLines[lastIdx] = cleanedLast

	// Join lines preserving hard breaks where lines end with "\" or "  ", or newlines.
	var joined strings.Builder
	for idx, l := range paraLines {
		if idx > 0 {
			joined.WriteByte('\n')
		}
		if strings.HasSuffix(l, "\\") && !strings.HasSuffix(l, "\\\\") {
			joined.WriteString(strings.TrimSuffix(l, "\\"))
		} else {
			joined.WriteString(strings.TrimRight(l, " "))
		}
	}
	rawText := joined.String()

	// Check for inline ![alt](src) outside inline code; split into paragraph + image/embed blocks.
	imgMatches := findUnescapedInlineImages(rawText)
	if len(imgMatches) == 0 {
		inlines := p.parseInlineWithNewlines(rawText)
		return []DocNode{{
			Type:    "paragraph",
			Attrs:   map[string]any{"blockId": p.resolveBlockID(explicitID)},
			Content: inlines,
		}}
	}

	var blocks []DocNode
	pos := 0
	usedExplicit := false
	nextID := func() string {
		if !usedExplicit && explicitID != "" {
			usedExplicit = true
			return p.resolveBlockID(explicitID)
		}
		return p.nextBlockID()
	}

	for _, m := range imgMatches {
		before := strings.TrimSpace(rawText[pos:m.start])
		if before != "" {
			blocks = append(blocks, DocNode{
				Type:    "paragraph",
				Attrs:   map[string]any{"blockId": nextID()},
				Content: p.parseInlineWithNewlines(before),
			})
		}
		if blk, ok := p.imageOrEmbedBlock(unescapeMarkdown(m.alt), strings.TrimSpace(m.src), ""); ok {
			blocks = append(blocks, blk)
		} else if m.alt != "" {
			blocks = append(blocks, DocNode{
				Type:    "paragraph",
				Attrs:   map[string]any{"blockId": nextID()},
				Content: p.parseInlineWithNewlines(m.alt),
			})
		}
		pos = m.end
	}
	after := strings.TrimSpace(rawText[pos:])
	if after != "" {
		blocks = append(blocks, DocNode{
			Type:    "paragraph",
			Attrs:   map[string]any{"blockId": nextID()},
			Content: p.parseInlineWithNewlines(after),
		})
	}
	if len(blocks) == 0 {
		blocks = append(blocks, p.emptyParagraph(explicitID))
	}
	return blocks
}

type inlineImgMatch struct {
	start, end int
	alt, src   string
}

func findUnescapedInlineImages(s string) []inlineImgMatch {
	// Skip regions inside inline code backticks.
	codeRanges := findInlineCodeRanges(s)
	inCode := func(idx int) bool {
		for _, r := range codeRanges {
			if idx >= r[0] && idx < r[1] {
				return true
			}
		}
		return false
	}

	var out []inlineImgMatch
	for _, idx := range mdInlineImgRe.FindAllStringSubmatchIndex(s, -1) {
		imgStart := idx[0]
		if idx[2] >= 0 && idx[3] > idx[2] {
			imgStart = idx[3] // skip leading non-backslash char
		}
		if inCode(imgStart) {
			continue
		}
		out = append(out, inlineImgMatch{
			start: imgStart,
			end:   idx[1],
			alt:   s[idx[4]:idx[5]],
			src:   s[idx[6]:idx[7]],
		})
	}
	return out
}

func findInlineCodeRanges(s string) [][2]int {
	var ranges [][2]int
	i := 0
	for i < len(s) {
		if s[i] == '\\' && i+1 < len(s) {
			i += 2
			continue
		}
		if s[i] == '`' {
			start := i
			ticks := 0
			for i < len(s) && s[i] == '`' {
				ticks++
				i++
			}
			closeSeq := strings.Repeat("`", ticks)
			end := strings.Index(s[i:], closeSeq)
			if end >= 0 {
				closeEnd := i + end + ticks
				ranges = append(ranges, [2]int{start, closeEnd})
				i = closeEnd
				continue
			}
		}
		i++
	}
	return ranges
}

func (p *mdParser) parseDetails(lines []string, startIdx int, depth int) (DocNode, int) {
	openTagMatch := mdDetailsOpenRe.FindStringSubmatch(lines[startIdx])
	open := false
	if len(openTagMatch) >= 2 && strings.Contains(strings.ToLower(openTagMatch[1]), "open") {
		open = true
	}

	// Collect all lines until matching </details> accounting for nested <details>.
	nest := 0
	endIdx := startIdx
	var rawChunk []string
	for endIdx < len(lines) {
		l := lines[endIdx]
		rawChunk = append(rawChunk, l)
		lower := strings.ToLower(l)
		nest += strings.Count(lower, "<details")
		nest -= strings.Count(lower, "</details>")
		endIdx++
		if nest <= 0 {
			break
		}
	}

	full := strings.Join(rawChunk, "\n")
	// Strip outer opening <details...> and closing </details>.
	if loc := mdDetailsOpenRe.FindStringIndex(full); loc != nil {
		full = full[loc[1]:]
	}
	full = mdDetailsCloseRe.ReplaceAllString(full, "")

	summaryText := ""
	headingLevel := 0
	bodyRaw := full
	if sm := mdSummaryTagRe.FindStringSubmatchIndex(full); sm != nil {
		summaryAttrs := full[sm[2]:sm[3]]
		summaryInner := strings.TrimSpace(full[sm[4]:sm[5]])
		if hm := mdSummaryHeadingAttr.FindStringSubmatch(summaryAttrs); len(hm) >= 2 {
			headingLevel, _ = strconv.Atoi(hm[1])
		}
		if hTag := mdSummaryHeadingTagRe.FindStringSubmatch(summaryInner); len(hTag) >= 3 {
			headingLevel, _ = strconv.Atoi(hTag[1])
			summaryInner = strings.TrimSpace(hTag[2])
		} else if hMd := mdHeadingRe.FindStringSubmatch(summaryInner); len(hMd) >= 2 && headingLevel == 0 {
			headingLevel = len(hMd[1])
			summaryInner = strings.TrimSpace(hMd[2])
		}
		summaryText = html.UnescapeString(summaryInner)
		bodyRaw = full[:sm[0]] + "\n" + full[sm[1]:]
	}

	summaryNode := DocNode{
		Type:    "toggleSummary",
		Content: p.parseInline(summaryText, nil),
	}
	bodyBlocks := p.parseBlocks(strings.Split(bodyRaw, "\n"), depth+1)
	if len(bodyBlocks) == 0 {
		bodyBlocks = []DocNode{p.emptyParagraph("")}
	}
	contentNode := DocNode{
		Type:    "toggleContent",
		Content: bodyBlocks,
	}

	attrs := map[string]any{
		"blockId": p.nextBlockID(),
		"open":    open,
	}
	if headingLevel > 0 {
		attrs["headingLevel"] = headingLevel
	}
	return DocNode{
		Type:    "toggle",
		Attrs:   attrs,
		Content: []DocNode{summaryNode, contentNode},
	}, endIdx
}

func (p *mdParser) parseBlockquote(lines []string, startIdx int, depth int) (DocNode, int) {
	var inner []string
	i := startIdx
	for i < len(lines) {
		trimmed := strings.TrimLeft(lines[i], " \t")
		if !strings.HasPrefix(trimmed, ">") {
			break
		}
		rest := strings.TrimPrefix(trimmed, ">")
		if strings.HasPrefix(rest, " ") {
			rest = rest[1:]
		}
		inner = append(inner, rest)
		i++
	}

	calloutTone := ""
	if len(inner) > 0 {
		if m := mdCalloutRe.FindStringSubmatch(strings.TrimSpace(inner[0])); len(m) >= 2 {
			calloutTone = normalizeCalloutTone(m[1])
			if rest := strings.TrimSpace(m[2]); rest != "" {
				inner[0] = rest
			} else {
				inner = inner[1:]
			}
		}
	}

	children := p.parseBlocks(inner, depth+1)
	if len(children) == 0 {
		children = []DocNode{p.emptyParagraph("")}
	}
	attrs := map[string]any{"blockId": p.nextBlockID()}
	if calloutTone != "" {
		attrs["calloutTone"] = calloutTone
	}
	return DocNode{
		Type:    "blockquote",
		Attrs:   attrs,
		Content: children,
	}, i
}

func normalizeCalloutTone(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "note":
		return "note"
	case "info", "important", "abstract", "summary":
		return "info"
	case "tip", "hint", "success":
		return "tip"
	case "warning", "warn", "attention":
		return "warning"
	case "danger", "caution", "error", "bug", "failure":
		return "danger"
	default:
		return "note"
	}
}

func (p *mdParser) parseTable(lines []string, startIdx int) (DocNode, int) {
	headerCells := splitTableRow(lines[startIdx])
	sepCells := splitTableRow(lines[startIdx+1])
	alignments := make([]string, len(sepCells))
	for idx, cell := range sepCells {
		c := strings.TrimSpace(cell)
		left := strings.HasPrefix(c, ":")
		right := strings.HasSuffix(c, ":")
		switch {
		case left && right:
			alignments[idx] = "center"
		case right:
			alignments[idx] = "right"
		case left:
			alignments[idx] = "left"
		}
	}

	width := len(headerCells)
	if len(sepCells) > width {
		width = len(sepCells)
	}
	makeRow := func(cells []string, cellType string) DocNode {
		rowChildren := make([]DocNode, 0, width)
		for col := 0; col < width; col++ {
			rawCell := ""
			if col < len(cells) {
				rawCell = strings.TrimSpace(cells[col])
			}
			rawCell = strings.ReplaceAll(rawCell, `\|`, "|")
			cellAttrs := map[string]any{}
			if col < len(alignments) && alignments[col] != "" {
				cellAttrs["textAlign"] = alignments[col]
			}
			para := DocNode{
				Type:    "paragraph",
				Attrs:   map[string]any{"blockId": p.nextBlockID()},
				Content: p.parseInline(rawCell, nil),
			}
			cellNode := DocNode{
				Type:    cellType,
				Content: []DocNode{para},
			}
			if len(cellAttrs) > 0 {
				cellNode.Attrs = cellAttrs
			}
			rowChildren = append(rowChildren, cellNode)
		}
		return DocNode{Type: "tableRow", Content: rowChildren}
	}

	rows := []DocNode{makeRow(headerCells, "tableHeader")}
	i := startIdx + 2
	for i < len(lines) {
		trimmed := strings.TrimSpace(lines[i])
		if trimmed == "" || !strings.Contains(trimmed, "|") || mdStandaloneBlockIDRe.MatchString(trimmed) {
			break
		}
		rows = append(rows, makeRow(splitTableRow(lines[i]), "tableCell"))
		i++
	}

	return DocNode{
		Type:    "table",
		Attrs:   map[string]any{"blockId": p.nextBlockID()},
		Content: rows,
	}, i
}

func splitTableRow(line string) []string {
	trimmed := strings.TrimSpace(line)
	trimmed = strings.TrimPrefix(trimmed, "|")
	if strings.HasSuffix(trimmed, "|") && !strings.HasSuffix(trimmed, `\|`) {
		trimmed = strings.TrimSuffix(trimmed, "|")
	}
	var cells []string
	var cur strings.Builder
	for i := 0; i < len(trimmed); i++ {
		if trimmed[i] == '\\' && i+1 < len(trimmed) && trimmed[i+1] == '|' {
			cur.WriteString(`\|`)
			i++
			continue
		}
		if trimmed[i] == '|' {
			cells = append(cells, cur.String())
			cur.Reset()
			continue
		}
		cur.WriteByte(trimmed[i])
	}
	cells = append(cells, cur.String())
	return cells
}

func countIndent(ws string) int {
	n := 0
	for _, r := range ws {
		if r == '\t' {
			n += 2
		} else {
			n++
		}
	}
	return n
}

func matchListLine(line string) (kind string, indent int, meta string, rest string) {
	if m := mdTaskItemRe.FindStringSubmatch(line); len(m) >= 4 {
		return "taskList", countIndent(m[1]), m[2], m[3]
	}
	if m := mdBulletItemRe.FindStringSubmatch(line); len(m) >= 3 {
		return "bulletList", countIndent(m[1]), "", m[2]
	}
	if m := mdOrderedItemRe.FindStringSubmatch(line); len(m) >= 4 {
		return "orderedList", countIndent(m[1]), m[2], m[3]
	}
	return "", 0, "", ""
}

func dedentLine(line string, remove int) string {
	removed := 0
	idx := 0
	for idx < len(line) && removed < remove {
		if line[idx] == ' ' {
			removed++
			idx++
		} else if line[idx] == '\t' {
			removed += 2
			idx++
		} else {
			break
		}
	}
	return line[idx:]
}

func (p *mdParser) parseList(lines []string, startIdx int, depth int) (DocNode, int) {
	listKind, baseIndent, firstMeta, _ := matchListLine(lines[startIdx])
	listAttrs := map[string]any{"blockId": p.nextBlockID()}
	if listKind == "orderedList" {
		if startNum, err := strconv.Atoi(firstMeta); err == nil && startNum != 1 && startNum >= 0 {
			listAttrs["start"] = startNum
		}
	}

	var items []DocNode
	i := startIdx
	for i < len(lines) {
		kind, indent, meta, rest := matchListLine(lines[i])
		if kind != listKind || indent != baseIndent {
			break
		}
		i++

		var subLines []string
		minChildIndent := -1
		for i < len(lines) {
			if strings.TrimSpace(lines[i]) == "" {
				// Look ahead: only consume blank line if followed by an indented continuation line.
				j := i + 1
				for j < len(lines) && strings.TrimSpace(lines[j]) == "" {
					j++
				}
				if j < len(lines) {
					nextIndent := countIndent(leadingWhitespace(lines[j]))
					if nextIndent > baseIndent {
						subLines = append(subLines, "")
						i++
						continue
					}
				}
				break
			}
			lineIndent := countIndent(leadingWhitespace(lines[i]))
			if lineIndent <= baseIndent {
				break
			}
			if minChildIndent < 0 || lineIndent < minChildIndent {
				minChildIndent = lineIndent
			}
			subLines = append(subLines, lines[i])
			i++
		}

		// Consume a single blank line between loose list items if the next non-blank line continues this list.
		j := i
		for j < len(lines) && strings.TrimSpace(lines[j]) == "" {
			j++
		}
		if j > i && j < len(lines) {
			nextKind, nextIndent, _, _ := matchListLine(lines[j])
			if nextKind == listKind && nextIndent == baseIndent {
				i = j
			}
		}

		cleanRest, explicitID := stripTrailingBlockID(rest)
		var itemChildren []DocNode
		if strings.TrimSpace(cleanRest) != "" {
			itemChildren = append(itemChildren, p.buildParagraphBlocks([]string{cleanRest})...)
		} else {
			itemChildren = append(itemChildren, p.emptyParagraph(""))
		}
		if len(subLines) > 0 && minChildIndent > 0 {
			dedented := make([]string, len(subLines))
			for idx, sl := range subLines {
				dedented[idx] = dedentLine(sl, minChildIndent)
			}
			itemChildren = append(itemChildren, p.parseBlocks(dedented, depth+1)...)
		}

		if listKind == "taskList" {
			checked := meta == "x" || meta == "X"
			items = append(items, DocNode{
				Type: "taskItem",
				Attrs: map[string]any{
					"blockId": p.resolveBlockID(explicitID),
					"checked": checked,
				},
				Content: itemChildren,
			})
		} else {
			items = append(items, DocNode{
				Type:    "listItem",
				Attrs:   map[string]any{"blockId": p.resolveBlockID(explicitID)},
				Content: itemChildren,
			})
		}
	}

	return DocNode{
		Type:    listKind,
		Attrs:   listAttrs,
		Content: items,
	}, i
}

func leadingWhitespace(s string) string {
	i := 0
	for i < len(s) && (s[i] == ' ' || s[i] == '\t') {
		i++
	}
	return s[:i]
}

// --- Inline Markdown Parser ---

func (p *mdParser) parseInlineWithNewlines(text string) []DocNode {
	parts := strings.Split(text, "\n")
	var out []DocNode
	for idx, part := range parts {
		if idx > 0 {
			out = append(out, DocNode{Type: "hardBreak"})
		}
		out = append(out, p.parseInline(part, nil)...)
	}
	return coalesceInlineNodes(out)
}

func (p *mdParser) parseInline(s string, marks []DocMark) []DocNode {
	var out []DocNode
	var buf strings.Builder

	flush := func() {
		if buf.Len() == 0 {
			return
		}
		node := DocNode{Type: "text", Text: buf.String()}
		if len(marks) > 0 {
			copied := make([]DocMark, len(marks))
			copy(copied, marks)
			node.Marks = copied
		}
		out = append(out, node)
		buf.Reset()
	}

	i := 0
	for i < len(s) {
		ch := s[i]

		// 1. Backslash escape.
		if ch == '\\' && i+1 < len(s) && isEscapableASCII(s[i+1]) {
			buf.WriteByte(s[i+1])
			i += 2
			continue
		}

		// 2. Inline code span (`...`).
		if ch == '`' {
			ticks := 0
			for i+ticks < len(s) && s[i+ticks] == '`' {
				ticks++
			}
			closeSeq := strings.Repeat("`", ticks)
			if rel := strings.Index(s[i+ticks:], closeSeq); rel >= 0 {
				flush()
				codeText := s[i+ticks : i+ticks+rel]
				if len(codeText) >= 2 && strings.HasPrefix(codeText, " ") && strings.HasSuffix(codeText, " ") && strings.Trim(codeText, " ") != "" {
					codeText = codeText[1 : len(codeText)-1]
				}
				if codeText != "" {
					codeMarks := appendMark(marks, DocMark{Type: "code"})
					out = append(out, DocNode{Type: "text", Text: codeText, Marks: codeMarks})
				}
				i = i + ticks + rel + ticks
				continue
			}
		}

		// 3. Inline math ($...$, not $$).
		if ch == '$' && (i+1 >= len(s) || s[i+1] != '$') {
			if end := findClosingInlineMath(s, i+1); end > i+1 {
				latex := s[i+1 : end]
				if latex != "" && !strings.HasPrefix(latex, " ") && !strings.HasSuffix(latex, " ") {
					flush()
					out = append(out, DocNode{
						Type:  "inlineMath",
						Attrs: map[string]any{"latex": latex},
					})
					i = end + 1
					continue
				}
			}
		}

		// 4. Inline HTML tags: <br>, <u>, <mark>, <span data-color>.
		if ch == '<' {
			sub := s[i:]
			if m := mdInlineBrRe.FindStringIndex(sub); m != nil {
				flush()
				out = append(out, DocNode{Type: "hardBreak"})
				i += m[1]
				continue
			}
			if m := mdInlineUnderlineRe.FindStringSubmatchIndex(sub); m != nil {
				flush()
				out = append(out, p.parseInline(sub[m[2]:m[3]], appendMark(marks, DocMark{Type: "underline"}))...)
				i += m[1]
				continue
			}
			if m := mdInlineMarkTagRe.FindStringSubmatchIndex(sub); m != nil {
				flush()
				tone := "yellow"
				if m[2] >= 0 && m[3] > m[2] {
					tone = sub[m[2]:m[3]]
				}
				out = append(out, p.parseInline(sub[m[4]:m[5]], appendMark(marks, DocMark{
					Type:  "highlight",
					Attrs: map[string]any{"tone": tone},
				}))...)
				i += m[1]
				continue
			}
			if m := mdInlineSpanColorRe.FindStringSubmatchIndex(sub); m != nil {
				flush()
				color := sub[m[2]:m[3]]
				out = append(out, p.parseInline(sub[m[4]:m[5]], appendMark(marks, DocMark{
					Type:  "textColor",
					Attrs: map[string]any{"color": color},
				}))...)
				i += m[1]
				continue
			}
		}

		// 5. Markdown links [label](href) (and inline ![alt](href) fallback inside inline-only blocks).
		if ch == '[' || (ch == '!' && i+1 < len(s) && s[i+1] == '[') {
			isBang := ch == '!'
			bracketStart := i
			if isBang {
				bracketStart = i + 1
			}
			if labelRaw, hrefRaw, endPos, ok := parseMarkdownLinkAt(s, bracketStart); ok {
				flush()
				if refNode, isRef := buildNoteReferenceNode(unescapeMarkdown(labelRaw), hrefRaw); isRef {
					out = append(out, refNode)
				} else if !isBang && isSafeURL(hrefRaw) {
					linkMarks := appendMark(marks, DocMark{
						Type:  "link",
						Attrs: map[string]any{"href": hrefRaw},
					})
					innerNodes := p.parseInline(labelRaw, linkMarks)
					if len(innerNodes) == 0 && hrefRaw != "" {
						innerNodes = []DocNode{{Type: "text", Text: hrefRaw, Marks: linkMarks}}
					}
					out = append(out, innerNodes...)
				} else {
					// Unsafe URL or inline image fallback: preserve human-readable label safely.
					out = append(out, p.parseInline(labelRaw, marks)...)
				}
				i = endPos
				continue
			}
		}

		// 6. Bold (**...**).
		if ch == '*' && i+1 < len(s) && s[i+1] == '*' {
			if end := findClosingDelim(s, i+2, "**"); end > i+2 {
				flush()
				out = append(out, p.parseInline(s[i+2:end], appendMark(marks, DocMark{Type: "bold"}))...)
				i = end + 2
				continue
			}
		}

		// 7. Strikethrough (~~...~~).
		if ch == '~' && i+1 < len(s) && s[i+1] == '~' {
			if end := findClosingDelim(s, i+2, "~~"); end > i+2 {
				flush()
				out = append(out, p.parseInline(s[i+2:end], appendMark(marks, DocMark{Type: "strike"}))...)
				i = end + 2
				continue
			}
		}

		// 8. Italic (*...*).
		if ch == '*' && (i+1 < len(s) && s[i+1] != '*' && s[i+1] != ' ') {
			if end := findClosingSingleDelim(s, i+1, '*'); end > i+1 {
				flush()
				out = append(out, p.parseInline(s[i+1:end], appendMark(marks, DocMark{Type: "italic"}))...)
				i = end + 1
				continue
			}
		}

		// 9. Italic (_..._) only at word boundaries so snake_case stays intact.
		if ch == '_' && (i == 0 || !isWordByte(s[i-1])) && (i+1 < len(s) && s[i+1] != '_' && s[i+1] != ' ') {
			if end := findClosingWordDelim(s, i+1, '_'); end > i+1 {
				flush()
				out = append(out, p.parseInline(s[i+1:end], appendMark(marks, DocMark{Type: "italic"}))...)
				i = end + 1
				continue
			}
		}

		buf.WriteByte(ch)
		i++
	}

	flush()
	return coalesceInlineNodes(out)
}

func buildNoteReferenceNode(label, href string) (DocNode, bool) {
	parsed, err := url.Parse(strings.TrimSpace(href))
	if err != nil || parsed.Scheme != "" || parsed.Host != "" {
		return DocNode{}, false
	}
	query := parsed.Query()
	jDate := strings.TrimSpace(query.Get("journalDate"))
	noteID, targetBlockID, isNote := internalNoteTarget(href)

	if jDate != "" && ValidJournalDate(jDate) {
		attrs := map[string]any{
			"targetType": "date",
			"date":       jDate,
		}
		if isNote {
			attrs["targetId"] = noteID
		} else {
			attrs["targetId"] = jDate
		}
		if label != "" {
			attrs["label"] = label
		}
		return DocNode{Type: "noteReference", Attrs: attrs}, true
	}

	if isNote {
		// Preserve deep links carrying highlightId or page params as link marks so
		// highlight navigation targets (?page=N&highlightId=... / ?t=S&highlightId=...)
		// survive verbatim while still indexing backlinks via link mark extraction.
		if query.Has("highlightId") || query.Has("page") {
			return DocNode{}, false
		}
		targetType := "note"
		if targetBlockID != "" {
			targetType = "block"
		}
		attrs := map[string]any{
			"targetType": targetType,
			"targetId":   noteID,
		}
		if targetBlockID != "" && ValidBlockID(targetBlockID) {
			attrs["targetBlockId"] = targetBlockID
		}
		if label != "" {
			attrs["label"] = label
		}
		if tStr := strings.TrimSpace(query.Get("t")); tStr != "" {
			if tVal, err := strconv.ParseFloat(tStr, 64); err == nil && tVal >= 0 {
				attrs["timestamp"] = tVal
			} else {
				attrs["timestamp"] = tStr
			}
		}
		return DocNode{Type: "noteReference", Attrs: attrs}, true
	}

	if m := mdWorkspaceOnlyRe.FindStringSubmatch(parsed.EscapedPath()); len(m) >= 2 {
		if wsID, err := url.PathUnescape(m[1]); err == nil && ValidID(wsID, MaxIDLength) {
			attrs := map[string]any{
				"targetType": "workspace",
				"targetId":   wsID,
			}
			if label != "" {
				attrs["label"] = label
			}
			return DocNode{Type: "noteReference", Attrs: attrs}, true
		}
	}

	return DocNode{}, false
}

func parseMarkdownLinkAt(s string, bracketStart int) (label, href string, endPos int, ok bool) {
	if bracketStart >= len(s) || s[bracketStart] != '[' {
		return "", "", 0, false
	}
	depth := 0
	closeBracket := -1
	for i := bracketStart; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			i++
			continue
		}
		if s[i] == '[' {
			depth++
		} else if s[i] == ']' {
			depth--
			if depth == 0 {
				closeBracket = i
				break
			}
		}
	}
	if closeBracket < 0 || closeBracket+1 >= len(s) || s[closeBracket+1] != '(' {
		return "", "", 0, false
	}

	// Parse destination inside (...), allowing optional <...> and optional "title".
	pos := closeBracket + 2
	for pos < len(s) && (s[pos] == ' ' || s[pos] == '\t') {
		pos++
	}
	if pos >= len(s) {
		return "", "", 0, false
	}

	var dest string
	if s[pos] == '<' {
		endAngle := strings.IndexByte(s[pos+1:], '>')
		if endAngle < 0 {
			return "", "", 0, false
		}
		dest = s[pos+1 : pos+1+endAngle]
		pos = pos + 1 + endAngle + 1
	} else {
		destStart := pos
		parenDepth := 0
		for pos < len(s) {
			c := s[pos]
			if c == ' ' || c == '\t' || c == '\n' {
				break
			}
			if c == '(' {
				parenDepth++
			} else if c == ')' {
				if parenDepth == 0 {
					break
				}
				parenDepth--
			}
			pos++
		}
		dest = s[destStart:pos]
	}

	// Skip optional whitespace and optional "title".
	for pos < len(s) && (s[pos] == ' ' || s[pos] == '\t') {
		pos++
	}
	if pos < len(s) && s[pos] == '"' {
		pos++
		for pos < len(s) && s[pos] != '"' {
			if s[pos] == '\\' && pos+1 < len(s) {
				pos += 2
				continue
			}
			pos++
		}
		if pos >= len(s) {
			return "", "", 0, false
		}
		pos++
		for pos < len(s) && (s[pos] == ' ' || s[pos] == '\t') {
			pos++
		}
	}
	if pos >= len(s) || s[pos] != ')' {
		return "", "", 0, false
	}
	return s[bracketStart+1 : closeBracket], strings.TrimSpace(dest), pos + 1, true
}

func findClosingInlineMath(s string, start int) int {
	for i := start; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			i++
			continue
		}
		if s[i] == '\n' {
			return -1
		}
		if s[i] == '$' {
			return i
		}
	}
	return -1
}

func findClosingDelim(s string, start int, delim string) int {
	for i := start; i+len(delim) <= len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			i++
			continue
		}
		if s[i:i+len(delim)] == delim {
			return i
		}
	}
	return -1
}

func findClosingSingleDelim(s string, start int, delim byte) int {
	for i := start; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			i++
			continue
		}
		if s[i] == delim && (i+1 >= len(s) || s[i+1] != delim) && s[i-1] != ' ' {
			return i
		}
	}
	return -1
}

func findClosingWordDelim(s string, start int, delim byte) int {
	for i := start; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			i++
			continue
		}
		if s[i] == delim && s[i-1] != ' ' && (i+1 >= len(s) || !isWordByte(s[i+1])) {
			return i
		}
	}
	return -1
}

func isWordByte(b byte) bool {
	return unicode.IsLetter(rune(b)) || unicode.IsDigit(rune(b))
}

func isEscapableASCII(b byte) bool {
	return strings.ContainsRune("\\`*_[]<>~$&^!#+-=.|(){}\"'", rune(b))
}

func unescapeMarkdown(s string) string {
	return escapedPunct.ReplaceAllString(s, "$1")
}

func appendMark(marks []DocMark, next DocMark) []DocMark {
	for _, m := range marks {
		if m.Type == next.Type {
			return marks
		}
	}
	out := make([]DocMark, len(marks)+1)
	copy(out, marks)
	out[len(marks)] = next
	return out
}

func coalesceInlineNodes(nodes []DocNode) []DocNode {
	if len(nodes) == 0 {
		return nil
	}
	out := make([]DocNode, 0, len(nodes))
	for _, n := range nodes {
		if n.Type == "text" && n.Text == "" {
			continue
		}
		if n.Type == "text" && len(out) > 0 && out[len(out)-1].Type == "text" && sameDocMarks(out[len(out)-1].Marks, n.Marks) {
			out[len(out)-1].Text += n.Text
			continue
		}
		out = append(out, n)
	}
	return out
}

func sameDocMarks(a, b []DocMark) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].Type != b[i].Type || len(a[i].Attrs) != len(b[i].Attrs) {
			return false
		}
		for k, va := range a[i].Attrs {
			if vb, ok := b[i].Attrs[k]; !ok || fmt.Sprint(va) != fmt.Sprint(vb) {
				return false
			}
		}
	}
	return true
}
