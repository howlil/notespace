package domain

import (
	"encoding/json"
	"regexp"
	"strings"
	"time"
)

type JournalDayEntry struct {
	Date      string `json:"date"`
	NoteID    string `json:"noteId"`
	IsEmpty   bool   `json:"isEmpty"`
	UpdatedAt string `json:"updatedAt"`
}

type JournalDueTodo struct {
	NoteID    string `json:"noteId"`
	NoteLabel string `json:"noteLabel"`
	TaskIndex int    `json:"taskIndex"`
	BlockID   string `json:"blockId,omitempty"`
	Text      string `json:"text"`
	Checked   bool   `json:"checked"`
	DueDate   string `json:"dueDate"`
}

// JournalDocV2 builds the canonical empty journal Doc JSON v2 with an H1 heading for dateStr.
func JournalDocV2(dateStr string) json.RawMessage {
	doc := DocV2{
		Type:    "doc",
		Version: DocV2Version,
		Content: []DocNode{
			{
				Type:    "heading",
				Attrs:   map[string]any{"blockId": "b00001", "level": 1},
				Content: []DocNode{{Type: "text", Text: dateStr}},
			},
			{
				Type:  "paragraph",
				Attrs: map[string]any{"blockId": "b00002"},
			},
		},
	}
	raw, err := marshalDocV2(doc)
	if err != nil {
		return EmptyDocV2()
	}
	return raw
}

const MaxJournalBatchDates = 100

type BatchEnsureJournalNotesRequest struct {
	Dates []string `json:"dates"`
}

type BatchEnsureJournalNotesResult struct {
	Notes []Note `json:"notes"`
}

type JournalOverview struct {
	Entries  []JournalDayEntry `json:"entries"`
	DueTodos []JournalDueTodo  `json:"dueTodos"`
}

var (
	journalDatePrefixRe = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2})\b`)
	journalAtDateRe     = regexp.MustCompile(`(?:^|\s)@(\d{4}-\d{2}-\d{2})\b`)
	journalQueryDateRe  = regexp.MustCompile(`[?&]journalDate=(\d{4}-\d{2}-\d{2})\b`)
	journalTaskLineRe   = regexp.MustCompile(`^(?:[ \t]*>)*[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+\[([ xX])\][ \t]+(.*)$`)
)

// ValidJournalDate reports whether dateStr is a valid YYYY-MM-DD calendar date.
func ValidJournalDate(dateStr string) bool {
	if len(dateStr) != 10 {
		return false
	}
	_, err := time.Parse("2006-01-02", dateStr)
	return err == nil
}

// ExtractJournalDateFromDocument extracts a leading YYYY-MM-DD date from a journal card's title.
func ExtractJournalDateFromDocument(raw json.RawMessage) (string, bool) {
	label := strings.TrimSpace(strings.TrimLeft(SummarizeDocument(raw).Label, "#"))
	match := journalDatePrefixRe.FindStringSubmatch(label)
	if len(match) < 2 || !ValidJournalDate(match[1]) {
		return "", false
	}
	return match[1], true
}

// IsJournalBodyEmpty reports whether a journal document has no body content beyond its date heading.
func IsJournalBodyEmpty(raw json.RawMessage, dateStr string) bool {
	if doc, ok := decodeDocV2Loose(raw); ok {
		return isJournalDocV2BodyEmpty(doc, dateStr)
	}
	text, ok := markdownText(raw, false)
	if !ok {
		return strings.TrimSpace(string(raw)) == ""
	}
	normalized := strings.TrimSpace(strings.ReplaceAll(text, "\r\n", "\n"))
	if normalized == "" {
		return true
	}
	lines := strings.Split(normalized, "\n")
	first := strings.TrimSpace(strings.TrimLeft(lines[0], "#"))
	if first == dateStr {
		rest := strings.TrimSpace(strings.Join(lines[1:], "\n"))
		return rest == ""
	}
	return false
}

func isJournalDocV2BodyEmpty(doc DocV2, dateStr string) bool {
	nonEmptyCount := 0
	var onlyBlock DocNode
	for _, n := range doc.Content {
		if isNodeEmpty(n) {
			continue
		}
		nonEmptyCount++
		if nonEmptyCount == 1 {
			onlyBlock = n
		} else {
			return false
		}
	}
	if nonEmptyCount == 0 {
		return true
	}
	if onlyBlock.Type == "heading" || onlyBlock.Type == "paragraph" {
		first := strings.TrimSpace(strings.TrimLeft(inlineReadableText(onlyBlock.Content), "#"))
		return first == dateStr
	}
	return false
}

// ExtractDueTodosFromDocument scans task list items in source order and collects those
// referencing a journal card link, ?journalDate=YYYY-MM-DD, or @YYYY-MM-DD token.
func ExtractDueTodosFromDocument(noteID, noteLabel string, raw json.RawMessage, journalNoteDates map[string]string) []JournalDueTodo {
	if doc, ok := decodeDocV2Loose(raw); ok {
		return extractDueTodosFromDocV2(noteID, noteLabel, doc, journalNoteDates)
	}
	text, ok := markdownText(raw, false)
	if !ok || strings.TrimSpace(text) == "" {
		return nil
	}
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	inFence := ""
	taskIndex := 0
	var todos []JournalDueTodo

	for _, rawLine := range lines {
		trimmed := strings.TrimSpace(rawLine)
		if fence := fenceOf(trimmed); fence != "" {
			if inFence == "" {
				inFence = fence
			} else if fence[0] == inFence[0] && len(fence) >= len(inFence) {
				inFence = ""
			}
			continue
		}
		if inFence != "" {
			continue
		}
		match := journalTaskLineRe.FindStringSubmatch(rawLine)
		if len(match) < 3 {
			continue
		}
		checked := match[1] == "x" || match[1] == "X"
		body := strings.TrimSpace(match[2])
		dueDate := extractDueDateFromTaskLine(body, journalNoteDates)
		if dueDate != "" {
			displayText := strings.Join(readableLines(body), " ")
			if displayText == "" {
				displayText = body
			}
			todos = append(todos, JournalDueTodo{
				NoteID:    noteID,
				NoteLabel: noteLabel,
				TaskIndex: taskIndex,
				Text:      displayText,
				Checked:   checked,
				DueDate:   dueDate,
			})
		}
		taskIndex++
	}
	return todos
}

func extractDueTodosFromDocV2(noteID, noteLabel string, doc DocV2, journalNoteDates map[string]string) []JournalDueTodo {
	taskIndex := 0
	var todos []JournalDueTodo

	var walk func(nodes []DocNode)
	walk = func(nodes []DocNode) {
		for _, n := range nodes {
			switch n.Type {
			case "codeBlock", "mathBlock", "mermaidBlock":
				continue
			case "taskItem":
				checked, _ := attrOptionalBool(n.Attrs, "checked")
				blockID := nodeBlockID(n)
				// Inspect this taskItem's own non-list blocks for due date & display text.
				ownBlocks := make([]DocNode, 0, len(n.Content))
				nestedBlocks := make([]DocNode, 0)
				for _, child := range n.Content {
					if child.Type == "taskList" || child.Type == "bulletList" || child.Type == "orderedList" {
						nestedBlocks = append(nestedBlocks, child)
					} else {
						ownBlocks = append(ownBlocks, child)
					}
				}
				dueDate := extractDueDateFromDocV2Blocks(ownBlocks, journalNoteDates)
				if dueDate != "" {
					displayText := summarizeDocV2(DocV2{Type: "doc", Version: DocV2Version, Content: ownBlocks}).PlainText
					displayText = collapseWhitespace(displayText)
					todos = append(todos, JournalDueTodo{
						NoteID:    noteID,
						NoteLabel: noteLabel,
						TaskIndex: taskIndex,
						BlockID:   blockID,
						Text:      displayText,
						Checked:   checked,
						DueDate:   dueDate,
					})
				}
				taskIndex++
				if len(nestedBlocks) > 0 {
					walk(nestedBlocks)
				}
			default:
				if len(n.Content) > 0 {
					walk(n.Content)
				}
			}
		}
	}
	walk(doc.Content)
	return todos
}

func extractDueDateFromDocV2Blocks(blocks []DocNode, journalNoteDates map[string]string) string {
	// Priority:
	// 1. noteReference with targetType=="date" or ?journalDate= in link mark
	// 2. noteReference / internal link targeting a known journal note
	// 3. @YYYY-MM-DD in non-code text
	var refDate, noteDate, atDate string

	var walk func(nodes []DocNode)
	walk = func(nodes []DocNode) {
		for _, n := range nodes {
			switch n.Type {
			case "codeBlock", "mathBlock", "mermaidBlock":
				continue
			case "noteReference":
				tt := nodeStringAttr(n, "targetType")
				d := strings.TrimSpace(nodeStringAttr(n, "date"))
				tid := strings.TrimSpace(nodeStringAttr(n, "targetId"))
				if tt == "date" {
					if refDate == "" {
						if ValidJournalDate(d) {
							refDate = d
						} else if ValidJournalDate(tid) {
							refDate = tid
						}
					}
				}
				if noteDate == "" && tid != "" {
					if jDate, exists := journalNoteDates[tid]; exists && ValidJournalDate(jDate) {
						noteDate = jDate
					}
				}
			case "text":
				if hasCodeMark(n.Marks) {
					continue
				}
				if href, ok := linkMarkHref(n.Marks); ok {
					if refDate == "" {
						if match := journalQueryDateRe.FindStringSubmatch(href); len(match) >= 2 && ValidJournalDate(match[1]) {
							refDate = match[1]
						}
					}
					if noteDate == "" {
						if targetID, _, ok := internalNoteTarget(href); ok {
							if jDate, exists := journalNoteDates[targetID]; exists && ValidJournalDate(jDate) {
								noteDate = jDate
							}
						}
					}
				}
				if atDate == "" {
					if match := journalAtDateRe.FindStringSubmatch(n.Text); len(match) >= 2 && ValidJournalDate(match[1]) {
						atDate = match[1]
					}
				}
			default:
				if len(n.Content) > 0 {
					walk(n.Content)
				}
			}
		}
	}
	walk(blocks)

	if refDate != "" {
		return refDate
	}
	if noteDate != "" {
		return noteDate
	}
	return atDate
}

func extractDueDateFromTaskLine(line string, journalNoteDates map[string]string) string {
	stripped := inlineCode.ReplaceAllString(line, "")
	if match := journalQueryDateRe.FindStringSubmatch(stripped); len(match) >= 2 && ValidJournalDate(match[1]) {
		return match[1]
	}
	for _, match := range markdownLink.FindAllStringSubmatch(stripped, -1) {
		if targetID, _, ok := internalNoteTarget(match[3]); ok {
			if dateStr, exists := journalNoteDates[targetID]; exists && ValidJournalDate(dateStr) {
				return dateStr
			}
		}
	}
	if match := journalAtDateRe.FindStringSubmatch(stripped); len(match) >= 2 && ValidJournalDate(match[1]) {
		return match[1]
	}
	return ""
}
