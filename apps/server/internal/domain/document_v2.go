package domain

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/howlil/notespace/apps/server/internal/domain/legacynote"
)

const (
	DocV2Version     = 2
	MaxDocumentDepth = 64
)

var validBlockIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

// ValidBlockID reports whether id matches the canonical blockId contract.
func ValidBlockID(id string) bool {
	return validBlockIDRe.MatchString(id)
}

// DocV2 is the canonical Block Document JSON v2 root envelope.
type DocV2 struct {
	Type    string    `json:"type"`
	Version int       `json:"version"`
	Content []DocNode `json:"content"`
}

// DocNode is a single block or inline node in a DocV2 tree.
type DocNode struct {
	Type    string         `json:"type"`
	Attrs   map[string]any `json:"attrs,omitempty"`
	Text    string         `json:"text,omitempty"`
	Marks   []DocMark      `json:"marks,omitempty"`
	Content []DocNode      `json:"content,omitempty"`
}

// DocMark is an inline formatting or link mark on a DocNode of type "text".
type DocMark struct {
	Type  string         `json:"type"`
	Attrs map[string]any `json:"attrs,omitempty"`
}

// EmptyDocV2 returns the canonical empty Doc JSON v2 document.
func EmptyDocV2() json.RawMessage {
	return json.RawMessage(`{"type":"doc","version":2,"content":[{"type":"paragraph","attrs":{"blockId":"b00001"}}]}`)
}

// IsDocV2 reports whether raw has the Doc JSON v2 envelope header (type=="doc" && version==2).
func IsDocV2(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return false
	}
	var head struct {
		Type    string `json:"type"`
		Version int    `json:"version"`
	}
	return json.Unmarshal(trimmed, &head) == nil && head.Type == "doc" && head.Version == DocV2Version
}

// ParseLegacyMarkdownDocument strictly validates a pre-v2 Markdown envelope
// ({"type":"markdown","text":...}) and returns its text.
func ParseLegacyMarkdownDocument(raw json.RawMessage) (string, error) {
	if len(raw) == 0 || len(raw) > MaxDocumentBytes || !json.Valid(raw) {
		return "", ErrNoteInvalid
	}
	text, ok := markdownText(raw, true)
	if !ok || !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return "", ErrNoteInvalid
	}
	return text, nil
}

// UpgradeDocumentToV2 upgrades an already-v2 doc (pass-through), a legacy
// Markdown doc, or a retired ProseMirror v1 rich doc into canonical Doc JSON v2.
// The bool reports whether a conversion took place.
func UpgradeDocumentToV2(raw json.RawMessage) (json.RawMessage, bool, error) {
	if IsDocV2(raw) {
		if _, err := ParseDocument(raw); err != nil {
			return nil, false, err
		}
		return raw, false, nil
	}
	if text, err := ParseLegacyMarkdownDocument(raw); err == nil {
		docV2, convErr := ConvertMarkdownToDocV2(text)
		if convErr != nil {
			return nil, false, convErr
		}
		return docV2, true, nil
	}
	if legacynote.IsLegacy(raw) {
		mdRaw, _, err := legacynote.Upgrade(raw)
		if err != nil {
			return nil, false, ErrNoteInvalid
		}
		text, err := ParseLegacyMarkdownDocument(mdRaw)
		if err != nil {
			return nil, false, ErrNoteInvalid
		}
		docV2, convErr := ConvertMarkdownToDocV2(text)
		if convErr != nil {
			return nil, false, convErr
		}
		return docV2, true, nil
	}
	return nil, false, ErrNoteInvalid
}

// parseDocV2 strictly validates raw as a Canonical Block Document JSON v2.
func parseDocV2(raw json.RawMessage) (ParsedDocument, error) {
	if len(raw) == 0 || len(raw) > MaxDocumentBytes || !json.Valid(raw) || !utf8.Valid(raw) {
		return ParsedDocument{}, ErrNoteInvalid
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return ParsedDocument{}, ErrNoteInvalid
	}

	var top map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &top); err != nil {
		return ParsedDocument{}, ErrNoteInvalid
	}
	for k := range top {
		if k != "type" && k != "version" && k != "content" {
			return ParsedDocument{}, ErrNoteInvalid
		}
	}
	rawType, okType := top["type"]
	rawVer, okVer := top["version"]
	rawContent, okContent := top["content"]
	if !okType || !okVer || !okContent {
		return ParsedDocument{}, ErrNoteInvalid
	}

	var docType string
	if err := json.Unmarshal(rawType, &docType); err != nil || docType != "doc" {
		return ParsedDocument{}, ErrNoteInvalid
	}
	var versionNum json.Number
	verDec := json.NewDecoder(bytes.NewReader(rawVer))
	verDec.UseNumber()
	if err := verDec.Decode(&versionNum); err != nil {
		return ParsedDocument{}, ErrNoteInvalid
	}
	verInt, err := versionNum.Int64()
	if err != nil || verInt != DocV2Version {
		return ParsedDocument{}, ErrNoteInvalid
	}
	contentTrim := bytes.TrimSpace(rawContent)
	if len(contentTrim) == 0 || contentTrim[0] != '[' {
		return ParsedDocument{}, ErrNoteInvalid
	}

	var doc DocV2
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	if err := dec.Decode(&doc); err != nil {
		return ParsedDocument{}, ErrNoteInvalid
	}
	if doc.Type != "doc" || doc.Version != DocV2Version || doc.Content == nil {
		return ParsedDocument{}, ErrNoteInvalid
	}

	for i := range doc.Content {
		if !validateBlockNode(doc.Content[i], 1) {
			return ParsedDocument{}, ErrNoteInvalid
		}
	}

	return ParsedDocument{raw: raw, doc: doc}, nil
}

func decodeDocV2Loose(raw json.RawMessage) (DocV2, bool) {
	if !IsDocV2(raw) {
		return DocV2{}, false
	}
	var doc DocV2
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&doc); err != nil || doc.Type != "doc" || doc.Version != DocV2Version {
		return DocV2{}, false
	}
	return doc, true
}

func validTextString(s string) bool {
	return utf8.ValidString(s) && !strings.ContainsRune(s, 0)
}

func validateAttrsNoNUL(attrs map[string]any) bool {
	for k, v := range attrs {
		if !validTextString(k) {
			return false
		}
		if !validateJSONValueNoNUL(v) {
			return false
		}
	}
	return true
}

func validateJSONValueNoNUL(v any) bool {
	switch val := v.(type) {
	case nil, bool, float64, int, int64, json.Number:
		return true
	case string:
		return validTextString(val)
	case []any:
		for _, item := range val {
			if !validateJSONValueNoNUL(item) {
				return false
			}
		}
		return true
	case map[string]any:
		return validateAttrsNoNUL(val)
	default:
		return false
	}
}

// isSafeURL rejects javascript:, data:, vbscript:, file:, and control characters.
func isSafeURL(raw string) bool {
	if !validTextString(raw) {
		return false
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "javascript:") || strings.HasPrefix(lower, "data:") || strings.HasPrefix(lower, "vbscript:") || strings.HasPrefix(lower, "file:") {
		return false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return false
	}
	if parsed.Scheme != "" {
		switch strings.ToLower(parsed.Scheme) {
		case "http", "https", "mailto", "tel", "notespace-asset":
			return true
		default:
			return false
		}
	}
	return true
}

func attrOptionalString(attrs map[string]any, key string) (string, bool) {
	if attrs == nil {
		return "", true
	}
	val, exists := attrs[key]
	if !exists || val == nil {
		return "", true
	}
	s, ok := val.(string)
	if !ok || !validTextString(s) {
		return "", false
	}
	return s, true
}

func attrRequiredString(attrs map[string]any, key string) (string, bool) {
	if attrs == nil {
		return "", false
	}
	val, exists := attrs[key]
	if !exists || val == nil {
		return "", false
	}
	s, ok := val.(string)
	if !ok || !validTextString(s) {
		return "", false
	}
	return s, true
}

func attrOptionalBool(attrs map[string]any, key string) (bool, bool) {
	if attrs == nil {
		return false, true
	}
	val, exists := attrs[key]
	if !exists || val == nil {
		return false, true
	}
	b, ok := val.(bool)
	return b, ok
}

func attrOptionalInt(attrs map[string]any, key string) (int, bool, bool) {
	if attrs == nil {
		return 0, false, true
	}
	val, exists := attrs[key]
	if !exists || val == nil {
		return 0, false, true
	}
	switch n := val.(type) {
	case json.Number:
		i, err := n.Int64()
		if err != nil {
			return 0, false, false
		}
		return int(i), true, true
	case float64:
		if float64(int(n)) != n {
			return 0, false, false
		}
		return int(n), true, true
	case int:
		return n, true, true
	default:
		return 0, false, false
	}
}

func attrOptionalNumberOrString(attrs map[string]any, key string) bool {
	if attrs == nil {
		return true
	}
	val, exists := attrs[key]
	if !exists || val == nil {
		return true
	}
	switch v := val.(type) {
	case string:
		return validTextString(v)
	case json.Number:
		_, err := v.Float64()
		return err == nil
	case float64, int, int64:
		return true
	default:
		return false
	}
}

func validateOptionalBlockID(attrs map[string]any) bool {
	id, ok := attrOptionalString(attrs, "blockId")
	if !ok {
		return false
	}
	if id != "" && !ValidBlockID(id) {
		return false
	}
	return true
}

func validLineHeight(value string) bool {
	return value == "" || value == "1.25" || value == "1.5" || value == "1.75" || value == "2"
}

func validFontFamily(value string) bool {
	return value == "sans" || value == "serif" || value == "mono" || value == "display"
}

func validFontSize(value string) bool {
	if len(value) != 4 || value[2] != 'p' || value[3] != 'x' {
		return false
	}
	if value[0] < '0' || value[0] > '9' || value[1] < '0' || value[1] > '9' {
		return false
	}
	px := int(value[0]-'0')*10 + int(value[1]-'0')
	return px >= 10 && px <= 72
}

func validateBlockNode(n DocNode, depth int) bool {
	if depth > MaxDocumentDepth {
		return false
	}
	if len(n.Marks) > 0 || n.Text != "" {
		return false
	}
	if n.Attrs != nil && !validateAttrsNoNUL(n.Attrs) {
		return false
	}
	if !validateOptionalBlockID(n.Attrs) {
		return false
	}

	switch n.Type {
	case "paragraph":
		if _, ok := attrOptionalString(n.Attrs, "bgColor"); !ok {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "textColor"); !ok {
			return false
		}
		if align, ok := attrOptionalString(n.Attrs, "textAlign"); !ok || (align != "" && align != "left" && align != "center" && align != "right" && align != "justify") {
			return false
		}
		if lh, ok := attrOptionalString(n.Attrs, "lineHeight"); !ok || !validLineHeight(lh) {
			return false
		}
		if indent, present, ok := attrOptionalInt(n.Attrs, "indent"); !ok || (present && (indent < 0 || indent > 6)) {
			return false
		}
		return validateInlineNodes(n.Content, depth+1)

	case "heading":
		lvl, present, ok := attrOptionalInt(n.Attrs, "level")
		if !ok || !present || lvl < 1 || lvl > 6 {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "bgColor"); !ok {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "textColor"); !ok {
			return false
		}
		if align, ok := attrOptionalString(n.Attrs, "textAlign"); !ok || (align != "" && align != "left" && align != "center" && align != "right" && align != "justify") {
			return false
		}
		if lh, ok := attrOptionalString(n.Attrs, "lineHeight"); !ok || !validLineHeight(lh) {
			return false
		}
		if indent, present, ok := attrOptionalInt(n.Attrs, "indent"); !ok || (present && (indent < 0 || indent > 6)) {
			return false
		}
		return validateInlineNodes(n.Content, depth+1)

	case "bulletList":
		for _, child := range n.Content {
			if child.Type != "listItem" || !validateListItem(child, depth+1) {
				return false
			}
		}
		return true

	case "orderedList":
		if start, present, ok := attrOptionalInt(n.Attrs, "start"); !ok || (present && start < 0) {
			return false
		}
		if style, ok := attrOptionalString(n.Attrs, "listStyle"); !ok || (style != "" && style != "decimal" && style != "lower-alpha" && style != "lower-roman") {
			return false
		}
		for _, child := range n.Content {
			if child.Type != "listItem" || !validateListItem(child, depth+1) {
				return false
			}
		}
		return true

	case "taskList":
		for _, child := range n.Content {
			if child.Type != "taskItem" || !validateTaskItem(child, depth+1) {
				return false
			}
		}
		return true

	case "toggle":
		if _, ok := attrOptionalBool(n.Attrs, "open"); !ok {
			return false
		}
		if hl, present, ok := attrOptionalInt(n.Attrs, "headingLevel"); !ok || (present && (hl < 0 || hl > 6)) {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "bgColor"); !ok {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "textColor"); !ok {
			return false
		}
		if len(n.Content) == 0 {
			return false
		}
		hasSummary := false
		for _, child := range n.Content {
			switch child.Type {
			case "toggleSummary":
				if hasSummary || !validateToggleSummary(child, depth+1) {
					return false
				}
				hasSummary = true
			case "toggleContent":
				if !validateToggleContent(child, depth+1) {
					return false
				}
			default:
				return false
			}
		}
		return hasSummary

	case "blockquote":
		if tone, ok := attrOptionalString(n.Attrs, "calloutTone"); !ok || (tone != "" && tone != "note" && tone != "info" && tone != "tip" && tone != "warning" && tone != "danger") {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "bgColor"); !ok {
			return false
		}
		for _, child := range n.Content {
			if !validateBlockNode(child, depth+1) {
				return false
			}
		}
		return true

	case "horizontalRule":
		return len(n.Content) == 0

	case "codeBlock":
		if _, ok := attrOptionalString(n.Attrs, "language"); !ok {
			return false
		}
		if _, ok := attrOptionalBool(n.Attrs, "wrap"); !ok {
			return false
		}
		for _, child := range n.Content {
			if child.Type != "text" || len(child.Content) > 0 || !validTextString(child.Text) {
				return false
			}
		}
		return true

	case "mathBlock":
		if len(n.Content) > 0 {
			return false
		}
		if _, ok := attrRequiredString(n.Attrs, "latex"); !ok {
			return false
		}
		return true

	case "mermaidBlock":
		if len(n.Content) > 0 {
			return false
		}
		if _, ok := attrRequiredString(n.Attrs, "source"); !ok {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "viewMode"); !ok {
			return false
		}
		return true

	case "table":
		if _, ok := attrOptionalBool(n.Attrs, "headerColumn"); !ok {
			return false
		}
		for _, child := range n.Content {
			if child.Type != "tableRow" || !validateTableRow(child, depth+1) {
				return false
			}
		}
		return true

	case "imageBlock":
		if len(n.Content) > 0 {
			return false
		}
		src, ok := attrRequiredString(n.Attrs, "src")
		if !ok || !isSafeURL(src) {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "alt"); !ok {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "caption"); !ok {
			return false
		}
		if !attrOptionalNumberOrString(n.Attrs, "width") {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "assetId"); !ok {
			return false
		}
		return true

	case "mediaBlock":
		if len(n.Content) > 0 {
			return false
		}
		mt, ok := attrRequiredString(n.Attrs, "mediaType")
		if !ok || (mt != "audio" && mt != "video" && mt != "pdf" && mt != "file" && mt != "embed") {
			return false
		}
		src, ok := attrRequiredString(n.Attrs, "src")
		if !ok || !isSafeURL(src) {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "title"); !ok {
			return false
		}
		if !attrOptionalNumberOrString(n.Attrs, "width") {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "assetId"); !ok {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "mimeType"); !ok {
			return false
		}
		if noteID, ok := attrOptionalString(n.Attrs, "noteId"); !ok || (noteID != "" && !ValidID(noteID, MaxNoteIDLength)) {
			return false
		}
		return true

	case "bookmarkBlock":
		if len(n.Content) > 0 {
			return false
		}
		u, ok := attrRequiredString(n.Attrs, "url")
		if !ok || !isSafeURL(u) {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "title"); !ok {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "description"); !ok {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "siteName"); !ok {
			return false
		}
		return true

	case "embedBlock":
		if len(n.Content) > 0 {
			return false
		}
		tt, ok := attrRequiredString(n.Attrs, "targetType")
		if !ok || (tt != "note" && tt != "block") {
			return false
		}
		targetNoteID, ok := attrRequiredString(n.Attrs, "targetNoteId")
		if !ok || !ValidID(targetNoteID, MaxNoteIDLength) {
			return false
		}
		if targetBlockID, ok := attrOptionalString(n.Attrs, "targetBlockId"); !ok || (targetBlockID != "" && !ValidBlockID(targetBlockID)) {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "label"); !ok {
			return false
		}
		return true

	default:
		return false
	}
}

func validateListItem(n DocNode, depth int) bool {
	if depth > MaxDocumentDepth || len(n.Marks) > 0 || n.Text != "" {
		return false
	}
	if n.Attrs != nil && !validateAttrsNoNUL(n.Attrs) {
		return false
	}
	if !validateOptionalBlockID(n.Attrs) {
		return false
	}
	for _, child := range n.Content {
		if !validateBlockNode(child, depth+1) {
			return false
		}
	}
	return true
}

func validateTaskItem(n DocNode, depth int) bool {
	if depth > MaxDocumentDepth || len(n.Marks) > 0 || n.Text != "" {
		return false
	}
	if n.Attrs != nil && !validateAttrsNoNUL(n.Attrs) {
		return false
	}
	if !validateOptionalBlockID(n.Attrs) {
		return false
	}
	if _, ok := attrOptionalBool(n.Attrs, "checked"); !ok {
		return false
	}
	for _, child := range n.Content {
		if !validateBlockNode(child, depth+1) {
			return false
		}
	}
	return true
}

func validateToggleSummary(n DocNode, depth int) bool {
	if depth > MaxDocumentDepth || len(n.Marks) > 0 || n.Text != "" {
		return false
	}
	if n.Attrs != nil && !validateAttrsNoNUL(n.Attrs) {
		return false
	}
	if !validateOptionalBlockID(n.Attrs) {
		return false
	}
	return validateInlineNodes(n.Content, depth+1)
}

func validateToggleContent(n DocNode, depth int) bool {
	if depth > MaxDocumentDepth || len(n.Marks) > 0 || n.Text != "" {
		return false
	}
	if n.Attrs != nil && !validateAttrsNoNUL(n.Attrs) {
		return false
	}
	if !validateOptionalBlockID(n.Attrs) {
		return false
	}
	for _, child := range n.Content {
		if !validateBlockNode(child, depth+1) {
			return false
		}
	}
	return true
}

func validateTableRow(n DocNode, depth int) bool {
	if depth > MaxDocumentDepth || len(n.Marks) > 0 || n.Text != "" {
		return false
	}
	if n.Attrs != nil && !validateAttrsNoNUL(n.Attrs) {
		return false
	}
	if !validateOptionalBlockID(n.Attrs) {
		return false
	}
	for _, child := range n.Content {
		if (child.Type != "tableHeader" && child.Type != "tableCell") || !validateTableCell(child, depth+1) {
			return false
		}
	}
	return true
}

func validateTableCell(n DocNode, depth int) bool {
	if depth > MaxDocumentDepth || len(n.Marks) > 0 || n.Text != "" {
		return false
	}
	if n.Attrs != nil && !validateAttrsNoNUL(n.Attrs) {
		return false
	}
	if !validateOptionalBlockID(n.Attrs) {
		return false
	}
	if cs, present, ok := attrOptionalInt(n.Attrs, "colspan"); !ok || (present && cs < 1) {
		return false
	}
	if rs, present, ok := attrOptionalInt(n.Attrs, "rowspan"); !ok || (present && rs < 1) {
		return false
	}
	if n.Attrs != nil {
		if cw, exists := n.Attrs["colwidth"]; exists && cw != nil {
			arr, ok := cw.([]any)
			if !ok {
				return false
			}
			for _, item := range arr {
				switch v := item.(type) {
				case nil, float64, int:
				case json.Number:
					if _, err := v.Float64(); err != nil {
						return false
					}
				default:
					return false
				}
			}
		}
	}
	if _, ok := attrOptionalString(n.Attrs, "backgroundColor"); !ok {
		return false
	}
	if align, ok := attrOptionalString(n.Attrs, "textAlign"); !ok || (align != "" && align != "left" && align != "center" && align != "right" && align != "justify") {
		return false
	}
	for _, child := range n.Content {
		if !validateBlockNode(child, depth+1) {
			return false
		}
	}
	return true
}

func validateInlineNodes(nodes []DocNode, depth int) bool {
	if depth > MaxDocumentDepth {
		return false
	}
	for _, n := range nodes {
		if !validateInlineNode(n, depth) {
			return false
		}
	}
	return true
}

func validateInlineNode(n DocNode, depth int) bool {
	if depth > MaxDocumentDepth || len(n.Content) > 0 {
		return false
	}
	if n.Attrs != nil && !validateAttrsNoNUL(n.Attrs) {
		return false
	}
	switch n.Type {
	case "text":
		if !validTextString(n.Text) {
			return false
		}
		for _, m := range n.Marks {
			if !validateMark(m) {
				return false
			}
		}
		return true

	case "hardBreak":
		return n.Text == ""

	case "inlineMath":
		if n.Text != "" {
			return false
		}
		_, ok := attrRequiredString(n.Attrs, "latex")
		return ok

	case "noteReference":
		if n.Text != "" {
			return false
		}
		tt, ok := attrRequiredString(n.Attrs, "targetType")
		if !ok || (tt != "note" && tt != "block" && tt != "workspace" && tt != "date") {
			return false
		}
		targetID, ok := attrOptionalString(n.Attrs, "targetId")
		if !ok {
			return false
		}
		dateStr, ok := attrOptionalString(n.Attrs, "date")
		if !ok {
			return false
		}
		if tt == "date" {
			if dateStr == "" && targetID == "" {
				return false
			}
			if targetID != "" && !ValidID(targetID, MaxNoteIDLength) {
				return false
			}
		} else {
			if targetID == "" || !ValidID(targetID, MaxNoteIDLength) {
				return false
			}
		}
		if targetBlockID, ok := attrOptionalString(n.Attrs, "targetBlockId"); !ok || (targetBlockID != "" && !ValidBlockID(targetBlockID)) {
			return false
		}
		if _, ok := attrOptionalString(n.Attrs, "label"); !ok {
			return false
		}
		if !attrOptionalNumberOrString(n.Attrs, "timestamp") {
			return false
		}
		return true

	default:
		return false
	}
}

func validateMark(m DocMark) bool {
	if m.Attrs != nil && !validateAttrsNoNUL(m.Attrs) {
		return false
	}
	switch m.Type {
	case "bold", "italic", "underline", "strike", "code", "superscript", "subscript":
		return true
	case "fontSize":
		size, ok := attrRequiredString(m.Attrs, "size")
		return ok && validFontSize(size)
	case "fontFamily":
		family, ok := attrRequiredString(m.Attrs, "family")
		return ok && validFontFamily(family)
	case "textColor":
		_, ok := attrRequiredString(m.Attrs, "color")
		return ok
	case "highlight":
		_, ok := attrRequiredString(m.Attrs, "tone")
		return ok
	case "link":
		href, ok := attrRequiredString(m.Attrs, "href")
		if !ok || !isSafeURL(href) {
			return false
		}
		if _, ok := attrOptionalString(m.Attrs, "target"); !ok {
			return false
		}
		if _, ok := attrOptionalString(m.Attrs, "rel"); !ok {
			return false
		}
		if _, ok := attrOptionalString(m.Attrs, "class"); !ok {
			return false
		}
		return true
	default:
		return false
	}
}

// --- Doc JSON v2 Summarization, Emptiness, References, Media URLs ---

func nodeBlockID(n DocNode) string {
	if n.Attrs == nil {
		return ""
	}
	id, _ := n.Attrs["blockId"].(string)
	return id
}

func nodeStringAttr(n DocNode, key string) string {
	if n.Attrs == nil {
		return ""
	}
	s, _ := n.Attrs[key].(string)
	return s
}

func inlineReadableText(nodes []DocNode) string {
	var b strings.Builder
	for _, n := range nodes {
		switch n.Type {
		case "text":
			b.WriteString(n.Text)
		case "hardBreak":
			b.WriteByte(' ')
		case "inlineMath":
			b.WriteString(nodeStringAttr(n, "latex"))
		case "noteReference":
			if label := strings.TrimSpace(nodeStringAttr(n, "label")); label != "" {
				b.WriteString(label)
			} else if d := strings.TrimSpace(nodeStringAttr(n, "date")); d != "" {
				b.WriteString(d)
			}
		}
	}
	return collapseWhitespace(b.String())
}

func summarizeDocV2(doc DocV2) DocumentSummary {
	var lines []string
	var walk func(nodes []DocNode)
	walk = func(nodes []DocNode) {
		for _, n := range nodes {
			switch n.Type {
			case "paragraph", "heading", "toggleSummary":
				if line := inlineReadableText(n.Content); line != "" {
					lines = append(lines, line)
				}
			case "bulletList", "orderedList", "taskList", "listItem", "taskItem", "toggle", "toggleContent", "blockquote":
				walk(n.Content)
			case "codeBlock":
				var raw strings.Builder
				for _, child := range n.Content {
					raw.WriteString(child.Text)
				}
				for _, line := range strings.Split(strings.ReplaceAll(raw.String(), "\r\n", "\n"), "\n") {
					lines = appendLine(lines, line)
				}
			case "mathBlock":
				for _, line := range strings.Split(strings.ReplaceAll(nodeStringAttr(n, "latex"), "\r\n", "\n"), "\n") {
					lines = appendLine(lines, line)
				}
			case "mermaidBlock":
				for _, line := range strings.Split(strings.ReplaceAll(nodeStringAttr(n, "source"), "\r\n", "\n"), "\n") {
					lines = appendLine(lines, line)
				}
			case "table":
				for _, row := range n.Content {
					if row.Type != "tableRow" {
						continue
					}
					var cellParts []string
					for _, cell := range row.Content {
						var sub []string
						collectCellLines(cell.Content, &sub)
						if joined := strings.Join(sub, " "); joined != "" {
							cellParts = append(cellParts, joined)
						}
					}
					lines = appendLine(lines, strings.Join(cellParts, " "))
				}
			case "imageBlock":
				if alt := collapseWhitespace(nodeStringAttr(n, "alt")); alt != "" {
					lines = append(lines, alt)
				}
				if capText := collapseWhitespace(nodeStringAttr(n, "caption")); capText != "" {
					lines = append(lines, capText)
				}
			case "mediaBlock":
				if title := collapseWhitespace(nodeStringAttr(n, "title")); title != "" {
					lines = append(lines, title)
				}
			case "bookmarkBlock":
				if title := collapseWhitespace(nodeStringAttr(n, "title")); title != "" {
					lines = append(lines, title)
				} else if u := collapseWhitespace(nodeStringAttr(n, "url")); u != "" {
					lines = append(lines, u)
				}
				if desc := collapseWhitespace(nodeStringAttr(n, "description")); desc != "" {
					lines = append(lines, desc)
				}
			case "embedBlock":
				if label := collapseWhitespace(nodeStringAttr(n, "label")); label != "" {
					lines = append(lines, label)
				}
			}
		}
	}
	walk(doc.Content)

	plain := strings.Join(lines, "\n")
	summary := DocumentSummary{
		PlainText: plain,
		Excerpt:   TruncateRunes(plain, MaxExcerptRunes),
		IsEmpty:   isDocV2Empty(doc),
	}
	if len(lines) > 0 {
		summary.Label = TruncateRunes(lines[0], MaxLabelRunes)
	}
	return summary
}

func collectCellLines(nodes []DocNode, out *[]string) {
	for _, n := range nodes {
		switch n.Type {
		case "paragraph", "heading":
			if line := inlineReadableText(n.Content); line != "" {
				*out = append(*out, line)
			}
		default:
			collectCellLines(n.Content, out)
		}
	}
}

func isDocV2Empty(doc DocV2) bool {
	if len(doc.Content) == 0 {
		return true
	}
	for _, n := range doc.Content {
		if !isNodeEmpty(n) {
			return false
		}
	}
	return true
}

func isNodeEmpty(n DocNode) bool {
	switch n.Type {
	case "paragraph":
		for _, child := range n.Content {
			switch child.Type {
			case "text":
				if strings.TrimSpace(child.Text) != "" {
					return false
				}
			case "hardBreak":
				continue
			default:
				return false
			}
		}
		return true
	default:
		return false
	}
}

func hasCodeMark(marks []DocMark) bool {
	for _, m := range marks {
		if m.Type == "code" {
			return true
		}
	}
	return false
}

func linkMarkHref(marks []DocMark) (string, bool) {
	for _, m := range marks {
		if m.Type == "link" && m.Attrs != nil {
			if href, ok := m.Attrs["href"].(string); ok && href != "" {
				return href, true
			}
		}
	}
	return "", false
}

func extractDocV2NoteReferences(doc DocV2) []ExtractedNoteReference {
	var refs []ExtractedNoteReference

	var walk func(nodes []DocNode, enclosingBlockID string)
	walk = func(nodes []DocNode, enclosingBlockID string) {
		for _, n := range nodes {
			curBlockID := nodeBlockID(n)
			if curBlockID == "" {
				curBlockID = enclosingBlockID
			}
			switch n.Type {
			case "codeBlock", "mathBlock", "mermaidBlock":
				// Never extract references from code/math/mermaid blocks.
				continue

			case "paragraph", "heading", "toggleSummary":
				excerpt := TruncateRunes(inlineReadableText(n.Content), MaxExcerptRunes)
				prevLinkHref := ""
				for _, child := range n.Content {
					switch child.Type {
					case "noteReference":
						prevLinkHref = ""
						tt := nodeStringAttr(child, "targetType")
						targetID := strings.TrimSpace(nodeStringAttr(child, "targetId"))
						targetBlockID := strings.TrimSpace(nodeStringAttr(child, "targetBlockId"))
						if (tt == "note" || tt == "block" || tt == "date") && targetID != "" && ValidID(targetID, MaxNoteIDLength) {
							kind := BacklinkKindLink
							if tt == "block" || targetBlockID != "" {
								kind = BacklinkKindBlockRef
							}
							refs = append(refs, ExtractedNoteReference{
								TargetNoteID:  targetID,
								Kind:          kind,
								Excerpt:       excerpt,
								SourceBlockID: curBlockID,
								TargetBlockID: targetBlockID,
							})
						}
					case "text":
						if hasCodeMark(child.Marks) {
							prevLinkHref = ""
							continue
						}
						href, ok := linkMarkHref(child.Marks)
						if !ok {
							prevLinkHref = ""
							continue
						}
						if href == prevLinkHref {
							continue
						}
						prevLinkHref = href
						if targetID, targetBlockID, isNote := internalNoteTarget(href); isNote {
							kind := BacklinkKindLink
							if targetBlockID != "" {
								kind = BacklinkKindBlockRef
							}
							refs = append(refs, ExtractedNoteReference{
								TargetNoteID:  targetID,
								Kind:          kind,
								Excerpt:       excerpt,
								SourceBlockID: curBlockID,
								TargetBlockID: targetBlockID,
							})
						}
					default:
						prevLinkHref = ""
					}
				}

			case "embedBlock":
				targetNoteID := strings.TrimSpace(nodeStringAttr(n, "targetNoteId"))
				targetBlockID := strings.TrimSpace(nodeStringAttr(n, "targetBlockId"))
				label := TruncateRunes(collapseWhitespace(nodeStringAttr(n, "label")), MaxExcerptRunes)
				if ValidID(targetNoteID, MaxNoteIDLength) {
					refs = append(refs, ExtractedNoteReference{
						TargetNoteID:  targetNoteID,
						Kind:          BacklinkKindEmbed,
						Excerpt:       label,
						SourceBlockID: curBlockID,
						TargetBlockID: targetBlockID,
					})
				}

			case "mediaBlock":
				noteID := strings.TrimSpace(nodeStringAttr(n, "noteId"))
				title := TruncateRunes(collapseWhitespace(nodeStringAttr(n, "title")), MaxExcerptRunes)
				if noteID != "" && ValidID(noteID, MaxNoteIDLength) {
					refs = append(refs, ExtractedNoteReference{
						TargetNoteID:  noteID,
						Kind:          BacklinkKindLink,
						Excerpt:       title,
						SourceBlockID: curBlockID,
					})
				}

			default:
				if len(n.Content) > 0 {
					walk(n.Content, curBlockID)
				}
			}
		}
	}

	walk(doc.Content, "")
	return refs
}

func extractDocV2MediaURLs(doc DocV2) []string {
	var urls []string
	var walk func(nodes []DocNode)
	walk = func(nodes []DocNode) {
		for _, n := range nodes {
			switch n.Type {
			case "mediaBlock", "imageBlock":
				if src := strings.TrimSpace(nodeStringAttr(n, "src")); src != "" {
					urls = append(urls, src)
				}
			case "bookmarkBlock":
				if u := strings.TrimSpace(nodeStringAttr(n, "url")); u != "" {
					urls = append(urls, u)
				}
			case "text":
				if href, ok := linkMarkHref(n.Marks); ok {
					urls = append(urls, href)
				}
				if strings.Contains(n.Text, "http") || strings.Contains(n.Text, "/api/workspaces/") {
					urls = append(urls, n.Text)
				}
			}
			if len(n.Content) > 0 {
				walk(n.Content)
			}
		}
	}
	walk(doc.Content)
	return urls
}

// AuthoredTextV2 collects all human-authored strings from a DocV2 in document order,
// used to verify lossless migration from legacy Markdown.
func AuthoredTextV2(raw json.RawMessage) string {
	doc, ok := decodeDocV2Loose(raw)
	if !ok {
		return ""
	}
	var b strings.Builder
	var walk func(nodes []DocNode)
	walk = func(nodes []DocNode) {
		for _, n := range nodes {
			switch n.Type {
			case "text":
				b.WriteString(n.Text)
				b.WriteByte(' ')
			case "inlineMath", "mathBlock":
				b.WriteString(nodeStringAttr(n, "latex"))
				b.WriteByte(' ')
			case "mermaidBlock":
				b.WriteString(nodeStringAttr(n, "source"))
				b.WriteByte(' ')
			case "noteReference":
				b.WriteString(nodeStringAttr(n, "label"))
				b.WriteByte(' ')
				b.WriteString(nodeStringAttr(n, "date"))
				b.WriteByte(' ')
			case "imageBlock":
				b.WriteString(nodeStringAttr(n, "alt"))
				b.WriteByte(' ')
				b.WriteString(nodeStringAttr(n, "caption"))
				b.WriteByte(' ')
			case "mediaBlock":
				b.WriteString(nodeStringAttr(n, "mediaType"))
				b.WriteByte(' ')
				b.WriteString(nodeStringAttr(n, "title"))
				b.WriteByte(' ')
			case "bookmarkBlock":
				b.WriteString(nodeStringAttr(n, "title"))
				b.WriteByte(' ')
				b.WriteString(nodeStringAttr(n, "description"))
				b.WriteByte(' ')
				b.WriteString(nodeStringAttr(n, "siteName"))
				b.WriteByte(' ')
				b.WriteString(nodeStringAttr(n, "url"))
				b.WriteByte(' ')
			case "embedBlock":
				b.WriteString(nodeStringAttr(n, "label"))
				b.WriteByte(' ')
			}
			if len(n.Content) > 0 {
				walk(n.Content)
			}
		}
	}
	walk(doc.Content)
	return b.String()
}

// PreservesAuthoredAlnum reports whether every letter and digit of want appears in got in order.
func PreservesAuthoredAlnum(want, got string) bool {
	g := []rune(got)
	pos := 0
	for _, r := range want {
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			continue
		}
		for pos < len(g) && g[pos] != r {
			pos++
		}
		if pos == len(g) {
			return false
		}
		pos++
	}
	return true
}

func marshalDocV2(doc DocV2) (json.RawMessage, error) {
	if doc.Content == nil {
		doc.Content = []DocNode{}
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(doc); err != nil {
		return nil, fmt.Errorf("encode doc v2: %w", err)
	}
	raw := json.RawMessage(bytes.TrimSpace(buf.Bytes()))
	if _, err := parseDocV2(raw); err != nil {
		return nil, err
	}
	return raw, nil
}

// NewUUIDv4 returns a random RFC 4122 version-4 UUID string.
func NewUUIDv4() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func cloneJSONValue(v any) any {
	switch val := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(val))
		for k, elem := range val {
			out[k] = cloneJSONValue(elem)
		}
		return out
	case []any:
		out := make([]any, len(val))
		for i, elem := range val {
			out[i] = cloneJSONValue(elem)
		}
		return out
	default:
		return val
	}
}

func cloneDocNodeWithNewBlockIDs(node DocNode) DocNode {
	cloned := DocNode{
		Type: node.Type,
		Text: node.Text,
	}
	if node.Attrs != nil {
		attrs := make(map[string]any, len(node.Attrs))
		for k, v := range node.Attrs {
			if k == "blockId" {
				if id, ok := v.(string); ok && id != "" {
					attrs[k] = NewUUIDv4()
					continue
				}
			}
			attrs[k] = cloneJSONValue(v)
		}
		cloned.Attrs = attrs
	}
	if len(node.Marks) > 0 {
		cloned.Marks = make([]DocMark, len(node.Marks))
		for i, m := range node.Marks {
			mark := DocMark{Type: m.Type}
			if m.Attrs != nil {
				markAttrs := make(map[string]any, len(m.Attrs))
				for k, v := range m.Attrs {
					markAttrs[k] = cloneJSONValue(v)
				}
				mark.Attrs = markAttrs
			}
			cloned.Marks[i] = mark
		}
	}
	if len(node.Content) > 0 {
		cloned.Content = make([]DocNode, len(node.Content))
		for i, child := range node.Content {
			cloned.Content[i] = cloneDocNodeWithNewBlockIDs(child)
		}
	}
	return cloned
}

func hasLinkOrCodeMark(marks []DocMark) bool {
	for _, m := range marks {
		if m.Type == "link" || m.Type == "code" {
			return true
		}
	}
	return false
}

func appendCopySuffixToTitle(nodes []DocNode) bool {
	const copySuffix = " (Copy)"
	for i := range nodes {
		n := &nodes[i]
		if n.Type == "heading" || n.Type == "paragraph" {
			if inlineReadableText(n.Content) == "" {
				continue
			}
			if len(n.Content) > 0 {
				last := &n.Content[len(n.Content)-1]
				if last.Type == "text" && !hasLinkOrCodeMark(last.Marks) {
					last.Text += copySuffix
					return true
				}
			}
			n.Content = append(n.Content, DocNode{Type: "text", Text: copySuffix})
			return true
		}
	}
	return false
}

// CloneDocumentV2WithNewBlockIDs deep-clones a valid Doc JSON v2 document,
// regenerating every attrs.blockId with a fresh UUID and cleanly appending
// " (Copy)" to the first non-empty heading or paragraph title.
func CloneDocumentV2WithNewBlockIDs(raw json.RawMessage) (json.RawMessage, error) {
	parsed, err := parseDocV2(raw)
	if err != nil {
		return nil, err
	}
	cloned := DocV2{
		Type:    parsed.doc.Type,
		Version: parsed.doc.Version,
		Content: make([]DocNode, len(parsed.doc.Content)),
	}
	for i, child := range parsed.doc.Content {
		cloned.Content[i] = cloneDocNodeWithNewBlockIDs(child)
	}
	appendCopySuffixToTitle(cloned.Content)
	return marshalDocV2(cloned)
}
