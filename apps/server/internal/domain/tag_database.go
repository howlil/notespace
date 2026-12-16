package domain

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/howlil/notespace/apps/server/internal/domain/apperr"
)

const (
	maxPropertyTextBytes   = 65536
	maxPropertyPhoneRunes  = 64
	maxPropertyEmailRunes  = 320
	maxPropertyURLBytes    = 4096
	maxPropertyArrayItems  = 500
	maxCardOrderGroups     = 500
	maxCardOrderItemsGroup = 5000
)

// ValidateCardPropertyValue strictly validates raw against prop.Kind and
// prop.Options. It returns (canonicalJSON, cleared, err).
// Null, empty byte slice, and empty JSON string "" clear the value cleanly.
func ValidateCardPropertyValue(prop TagProperty, raw json.RawMessage) (json.RawMessage, bool, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return json.RawMessage("null"), true, nil
	}
	if !json.Valid(trimmed) {
		return nil, false, apperr.Invalid("Property value must be valid JSON")
	}
	if bytes.Equal(trimmed, []byte(`""`)) {
		return json.RawMessage("null"), true, nil
	}

	switch prop.Kind {
	case "text":
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return nil, false, apperr.Invalid("Text property value must be a string")
		}
		if len(s) > maxPropertyTextBytes || !utf8.ValidString(s) || strings.ContainsRune(s, 0) {
			return nil, false, apperr.Invalid("Text property value is invalid or too long")
		}
		return marshalCompactJSON(s)

	case "number":
		if trimmed[0] != '-' && (trimmed[0] < '0' || trimmed[0] > '9') {
			return nil, false, apperr.Invalid("Number property value must be a finite JSON number")
		}
		var n float64
		if err := json.Unmarshal(trimmed, &n); err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
			return nil, false, apperr.Invalid("Number property value must be a finite JSON number")
		}
		return trimmed, false, nil

	case "select":
		var optID string
		if err := json.Unmarshal(trimmed, &optID); err != nil {
			return nil, false, apperr.Invalid("Select property value must be an option ID string")
		}
		optID = strings.TrimSpace(optID)
		if optID == "" {
			return json.RawMessage("null"), true, nil
		}
		if !hasTagPropertyOption(prop.Options, optID) {
			return nil, false, apperr.Invalid("Select property option does not exist")
		}
		return marshalCompactJSON(optID)

	case "multi_select":
		if trimmed[0] != '[' {
			return nil, false, apperr.Invalid("Multi-select property value must be an array of option IDs")
		}
		var rawItems []json.RawMessage
		if err := json.Unmarshal(trimmed, &rawItems); err != nil {
			return nil, false, apperr.Invalid("Multi-select property value must be an array of option IDs")
		}
		if len(rawItems) > maxPropertyArrayItems {
			return nil, false, apperr.Invalid("Multi-select property has too many selected options")
		}
		out := make([]string, 0, len(rawItems))
		seen := make(map[string]bool, len(rawItems))
		for _, item := range rawItems {
			var optID string
			if err := json.Unmarshal(item, &optID); err != nil {
				return nil, false, apperr.Invalid("Multi-select option IDs must be strings")
			}
			optID = strings.TrimSpace(optID)
			if optID == "" || !hasTagPropertyOption(prop.Options, optID) {
				return nil, false, apperr.Invalid("Multi-select option does not exist")
			}
			if !seen[optID] {
				seen[optID] = true
				out = append(out, optID)
			}
		}
		return marshalCompactJSON(out)

	case "date":
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return nil, false, apperr.Invalid("Date property value must be an ISO date or datetime string")
		}
		s = strings.TrimSpace(s)
		if s == "" {
			return json.RawMessage("null"), true, nil
		}
		if !isValidISODateOrDateTime(s) {
			return nil, false, apperr.Invalid("Date property value must be a valid ISO date (YYYY-MM-DD) or datetime")
		}
		return marshalCompactJSON(s)

	case "checkbox":
		if !bytes.Equal(trimmed, []byte("true")) && !bytes.Equal(trimmed, []byte("false")) {
			return nil, false, apperr.Invalid("Checkbox property value must be a boolean")
		}
		return trimmed, false, nil

	case "url":
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return nil, false, apperr.Invalid("URL property value must be a string")
		}
		s = strings.TrimSpace(s)
		if s == "" {
			return json.RawMessage("null"), true, nil
		}
		if !isValidPropertyURL(s) {
			return nil, false, apperr.Invalid("URL property value must use http, https, or mailto scheme")
		}
		return marshalCompactJSON(s)

	case "phone":
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return nil, false, apperr.Invalid("Phone property value must be a string")
		}
		s = strings.TrimSpace(s)
		if s == "" {
			return json.RawMessage("null"), true, nil
		}
		if !isValidPropertyPhone(s) {
			return nil, false, apperr.Invalid("Phone property value is not a valid phone number")
		}
		return marshalCompactJSON(s)

	case "email":
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return nil, false, apperr.Invalid("Email property value must be a string")
		}
		s = strings.TrimSpace(s)
		if s == "" {
			return json.RawMessage("null"), true, nil
		}
		if !isValidPropertyEmail(s) {
			return nil, false, apperr.Invalid("Email property value is not a valid email address")
		}
		return marshalCompactJSON(s)

	case "relation":
		if trimmed[0] != '[' {
			return nil, false, apperr.Invalid("Relation property value must be an array of note IDs")
		}
		var rawItems []json.RawMessage
		if err := json.Unmarshal(trimmed, &rawItems); err != nil {
			return nil, false, apperr.Invalid("Relation property value must be an array of note IDs")
		}
		if len(rawItems) > maxPropertyArrayItems {
			return nil, false, apperr.Invalid("Relation property has too many linked notes")
		}
		out := make([]string, 0, len(rawItems))
		seen := make(map[string]bool, len(rawItems))
		for _, item := range rawItems {
			var id string
			if err := json.Unmarshal(item, &id); err != nil {
				return nil, false, apperr.Invalid("Relation note IDs must be non-empty strings")
			}
			id = strings.TrimSpace(id)
			if !ValidID(id, MaxNoteIDLength) {
				return nil, false, apperr.Invalid("Relation note IDs must be non-empty valid identifiers")
			}
			if !seen[id] {
				seen[id] = true
				out = append(out, id)
			}
		}
		return marshalCompactJSON(out)

	case "rollup", "formula":
		return nil, false, apperr.Invalid("Computed properties are read-only")

	default:
		return nil, false, apperr.Invalid("Unsupported property kind")
	}
}

// NormalizeJSONObject validates an optional JSON object payload (defaulting empty/null to "{}").
func NormalizeJSONObject(raw json.RawMessage) (json.RawMessage, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return json.RawMessage("{}"), nil
	}
	if len(trimmed) > maxPropertyTextBytes || trimmed[0] != '{' || !json.Valid(trimmed) {
		return nil, ErrTagInvalid
	}
	return trimmed, nil
}

func marshalCompactJSON(v any) (json.RawMessage, bool, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, false, apperr.Invalid("Failed to encode property value")
	}
	return json.RawMessage(bytes.TrimSpace(buf.Bytes())), false, nil
}

func hasTagPropertyOption(options []TagPropertyOption, id string) bool {
	for _, opt := range options {
		if opt.ID == id {
			return true
		}
	}
	return false
}

func isValidISODateOrDateTime(s string) bool {
	for _, layout := range []string{
		"2006-01-02",
		time.RFC3339,
		time.RFC3339Nano,
		"2006-01-02T15:04:05",
		"2006-01-02T15:04",
	} {
		if _, err := time.Parse(layout, s); err == nil {
			return true
		}
	}
	return false
}

func isValidPropertyURL(raw string) bool {
	if len(raw) > maxPropertyURLBytes || !utf8.ValidString(raw) {
		return false
	}
	for _, r := range raw {
		if r < 0x20 || r == 0x7f || unicode.IsSpace(r) {
			return false
		}
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return false
	}
	switch strings.ToLower(parsed.Scheme) {
	case "http", "https":
		return parsed.Host != ""
	case "mailto":
		addr := parsed.Opaque
		if addr == "" {
			addr = parsed.Path
		}
		return isValidPropertyEmail(addr)
	default:
		return false
	}
}

func isValidPropertyPhone(raw string) bool {
	if !utf8.ValidString(raw) || utf8.RuneCountInString(raw) > maxPropertyPhoneRunes {
		return false
	}
	hasDigit := false
	for _, r := range raw {
		if r >= '0' && r <= '9' {
			hasDigit = true
			continue
		}
		switch r {
		case '+', '-', '(', ')', '.', ' ', '/', 'x', 'X', '#', '*':
		default:
			return false
		}
	}
	return hasDigit
}

func isValidPropertyEmail(raw string) bool {
	if !utf8.ValidString(raw) || utf8.RuneCountInString(raw) > maxPropertyEmailRunes {
		return false
	}
	for _, r := range raw {
		if r < 0x21 || r == 0x7f || unicode.IsSpace(r) {
			return false
		}
	}
	parts := strings.Split(raw, "@")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return false
	}
	domain := parts[1]
	if strings.HasPrefix(domain, ".") || strings.HasSuffix(domain, ".") || !strings.Contains(domain, ".") {
		return false
	}
	for _, label := range strings.Split(domain, ".") {
		if label == "" {
			return false
		}
	}
	return true
}

// NormalizeTagCardOrder validates and normalizes a tag view's cardOrder map.
func NormalizeTagCardOrder(in map[string][]string) (map[string][]string, error) {
	if len(in) == 0 {
		return map[string][]string{}, nil
	}
	if len(in) > maxCardOrderGroups {
		return nil, ErrTagInvalid
	}
	out := make(map[string][]string, len(in))
	for groupKey, ids := range in {
		if !utf8.ValidString(groupKey) || len(groupKey) > MaxIDLength || strings.ContainsRune(groupKey, 0) {
			return nil, ErrTagInvalid
		}
		if len(ids) > maxCardOrderItemsGroup {
			return nil, ErrTagInvalid
		}
		seen := make(map[string]bool, len(ids))
		clean := make([]string, 0, len(ids))
		for _, rawID := range ids {
			id := strings.TrimSpace(rawID)
			if !ValidID(id, MaxNoteIDLength) {
				return nil, ErrTagInvalid
			}
			if !seen[id] {
				seen[id] = true
				clean = append(clean, id)
			}
		}
		out[groupKey] = clean
	}
	return out, nil
}

// --- Server-Side Tag Database Filter & Multi-Rule Sort (parity with tag-database.ts) ---

func ValidTagFilterOperator(op string) bool {
	switch op {
	case "contains", "does_not_contain", "is", "is_not", "is_empty", "is_not_empty", "gt", "lt", "is_checked", "is_unchecked":
		return true
	default:
		return false
	}
}

func ParseTagFilterGroup(raw string) (*TagFilterGroup, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	var group TagFilterGroup
	if err := json.Unmarshal([]byte(trimmed), &group); err != nil {
		return nil, ErrTagInvalid
	}
	switch group.Conjunction {
	case "":
		group.Conjunction = "and"
	case "and", "or":
	default:
		return nil, ErrTagInvalid
	}
	for i := range group.Rules {
		group.Rules[i].Field = strings.TrimSpace(group.Rules[i].Field)
		group.Rules[i].Operator = strings.TrimSpace(group.Rules[i].Operator)
		if group.Rules[i].Field == "" || !ValidTagFilterOperator(group.Rules[i].Operator) {
			return nil, ErrTagInvalid
		}
	}
	return &group, nil
}

func ParseTagSortRules(raw string) ([]TagSortRule, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	var rules []TagSortRule
	if err := json.Unmarshal([]byte(trimmed), &rules); err != nil {
		return nil, ErrTagInvalid
	}
	for i := range rules {
		rules[i].Field = strings.TrimSpace(rules[i].Field)
		rules[i].Direction = strings.TrimSpace(rules[i].Direction)
		if rules[i].Field == "" {
			return nil, ErrTagInvalid
		}
		if rules[i].Direction == "" {
			rules[i].Direction = "asc"
		}
		if rules[i].Direction != "asc" && rules[i].Direction != "desc" {
			return nil, ErrTagInvalid
		}
	}
	return rules, nil
}

type resolvedTagField struct {
	raw  any
	text string
	kind string
}

func formatTagPropertyDisplayValue(prop TagProperty, raw any, cardTitleByID map[string]string) string {
	if raw == nil {
		return ""
	}
	if s, ok := raw.(string); ok && s == "" {
		return ""
	}
	switch prop.Kind {
	case "checkbox":
		if b, ok := raw.(bool); ok {
			if b {
				return "true"
			}
			return "false"
		}
		return ""
	case "select":
		id := fmt.Sprint(raw)
		for _, opt := range prop.Options {
			if opt.ID == id {
				return opt.Label
			}
		}
		return id
	case "multi_select":
		arr, ok := raw.([]any)
		if !ok {
			return ""
		}
		parts := make([]string, 0, len(arr))
		for _, item := range arr {
			id := fmt.Sprint(item)
			label := id
			for _, opt := range prop.Options {
				if opt.ID == id {
					label = opt.Label
					break
				}
			}
			if label != "" {
				parts = append(parts, label)
			}
		}
		return strings.Join(parts, ", ")
	case "relation":
		var ids []string
		switch v := raw.(type) {
		case []any:
			for _, item := range v {
				ids = append(ids, fmt.Sprint(item))
			}
		default:
			ids = []string{fmt.Sprint(raw)}
		}
		parts := make([]string, 0, len(ids))
		for _, id := range ids {
			if title := cardTitleByID[id]; title != "" {
				parts = append(parts, title)
			} else if id != "" {
				parts = append(parts, id)
			}
		}
		return strings.Join(parts, ", ")
	default:
		switch v := raw.(type) {
		case float64:
			return strconv.FormatFloat(v, 'f', -1, 64)
		case string:
			return v
		default:
			return fmt.Sprint(v)
		}
	}
}

// TagFilterNeedsMembership reports whether filterGroup needs card workspace
// placements and/or tag memberships hydrated before evaluation.
func TagFilterNeedsMembership(filterGroup *TagFilterGroup) (needsWorkspaces bool, needsTags bool) {
	if filterGroup == nil {
		return false, false
	}
	for _, rule := range filterGroup.Rules {
		switch rule.Field {
		case "workspace_id":
			needsWorkspaces = true
		case "tag_id":
			needsTags = true
		}
	}
	return needsWorkspaces, needsTags
}

func resolveTagFieldRaw(
	card NoteSummary,
	field string,
	valuesByPropID map[string]any,
	propertiesByID map[string]TagProperty,
	cardTitleByID map[string]string,
) resolvedTagField {
	switch field {
	case "title":
		return resolvedTagField{raw: card.Label, text: card.Label, kind: "system_text"}
	case "created_at":
		return resolvedTagField{raw: card.CreatedAt, text: card.CreatedAt, kind: "system_date"}
	case "updated_at":
		return resolvedTagField{raw: card.UpdatedAt, text: card.UpdatedAt, kind: "system_date"}
	case "kind":
		k := NormalizeNoteKind(card.Kind)
		return resolvedTagField{raw: k, text: k, kind: "select"}
	case "workspace_id":
		ids := make([]any, 0, len(card.WorkspaceIDs))
		for _, id := range card.WorkspaceIDs {
			ids = append(ids, id)
		}
		return resolvedTagField{raw: ids, text: strings.Join(card.WorkspaceIDs, ", "), kind: "multi_select"}
	case "tag_id":
		ids := make([]any, 0, len(card.Tags))
		names := make([]string, 0, len(card.Tags))
		for _, t := range card.Tags {
			ids = append(ids, t.ID)
			names = append(names, t.Name)
		}
		return resolvedTagField{raw: ids, text: strings.Join(names, ", "), kind: "multi_select"}
	}
	raw := valuesByPropID[field]
	prop, ok := propertiesByID[field]
	if !ok {
		if raw == nil {
			return resolvedTagField{raw: nil, text: "", kind: "text"}
		}
		return resolvedTagField{raw: raw, text: fmt.Sprint(raw), kind: "text"}
	}
	return resolvedTagField{
		raw:  raw,
		text: formatTagPropertyDisplayValue(prop, raw, cardTitleByID),
		kind: prop.Kind,
	}
}

func asFiniteFloat(raw any) (float64, bool) {
	switch v := raw.(type) {
	case float64:
		return v, !math.IsNaN(v) && !math.IsInf(v, 0)
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	case string:
		s := strings.TrimSpace(v)
		if s == "" {
			return 0, false
		}
		f, err := strconv.ParseFloat(s, 64)
		return f, err == nil && !math.IsNaN(f) && !math.IsInf(f, 0)
	default:
		return 0, false
	}
}

// filterDay returns the calendar day (YYYY-MM-DD) a date field falls on, or "" when
// it has none. Created/updated timestamps are shifted into the viewer's offset.
func filterDay(resolved resolvedTagField, utcOffsetMinutes int) string {
	text := strings.TrimSpace(resolved.text)
	if text == "" {
		return ""
	}
	if resolved.kind == "system_date" {
		if t, err := time.Parse(time.RFC3339Nano, text); err == nil {
			return t.In(time.FixedZone("", utcOffsetMinutes*60)).Format(time.DateOnly)
		}
	}
	if len(text) >= len(time.DateOnly) {
		if _, err := time.Parse(time.DateOnly, text[:len(time.DateOnly)]); err == nil {
			return text[:len(time.DateOnly)]
		}
	}
	return text
}

func multiSelectHasOption(raw any, optionID string) bool {
	arr, ok := raw.([]any)
	if !ok {
		return false
	}
	for _, item := range arr {
		if fmt.Sprint(item) == optionID {
			return true
		}
	}
	return false
}

func evaluateTagFilterRule(
	card NoteSummary,
	rule TagFilterRule,
	valuesByPropID map[string]any,
	propertiesByID map[string]TagProperty,
	cardTitleByID map[string]string,
	utcOffsetMinutes int,
) bool {
	resolved := resolveTagFieldRaw(card, rule.Field, valuesByPropID, propertiesByID, cardTitleByID)
	needle := strings.ToLower(strings.TrimSpace(rule.Value))
	hay := strings.ToLower(strings.TrimSpace(resolved.text))
	arrEmpty := false
	if arr, ok := resolved.raw.([]any); ok && len(arr) == 0 {
		arrEmpty = true
	}
	isEmpty := resolved.raw == nil || hay == "" || arrEmpty

	if resolved.kind == "system_date" || resolved.kind == "date" {
		day := filterDay(resolved, utcOffsetMinutes)
		want := strings.TrimSpace(rule.Value)
		if len(want) > len(time.DateOnly) {
			want = want[:len(time.DateOnly)]
		}
		switch rule.Operator {
		case "is":
			return day != "" && day == want
		case "is_not":
			return day != want
		case "gt":
			return day != "" && day > want
		case "lt":
			return day != "" && day < want
		}
	}
	if resolved.kind == "multi_select" {
		switch rule.Operator {
		case "is":
			return multiSelectHasOption(resolved.raw, rule.Value)
		case "is_not":
			return !multiSelectHasOption(resolved.raw, rule.Value)
		}
	}

	switch rule.Operator {
	case "is_empty":
		return isEmpty
	case "is_not_empty":
		return !isEmpty
	case "is_checked":
		b, ok := resolved.raw.(bool)
		return ok && b
	case "is_unchecked":
		b, ok := resolved.raw.(bool)
		return !ok || !b
	case "contains":
		return strings.Contains(hay, needle)
	case "does_not_contain":
		return !strings.Contains(hay, needle)
	case "is":
		if resolved.kind == "select" {
			rawStr := ""
			if resolved.raw != nil {
				rawStr = fmt.Sprint(resolved.raw)
			}
			return rawStr == rule.Value || hay == needle
		}
		if resolved.kind == "number" {
			na, okA := asFiniteFloat(resolved.raw)
			nb, okB := asFiniteFloat(rule.Value)
			return okA && okB && na == nb
		}
		return hay == needle
	case "is_not":
		if resolved.kind == "select" {
			rawStr := ""
			if resolved.raw != nil {
				rawStr = fmt.Sprint(resolved.raw)
			}
			return rawStr != rule.Value && hay != needle
		}
		if resolved.kind == "number" {
			na, okA := asFiniteFloat(resolved.raw)
			nb, okB := asFiniteFloat(rule.Value)
			if !okA || !okB {
				return true
			}
			return na != nb
		}
		return hay != needle
	case "gt":
		if resolved.kind == "number" {
			na, okA := asFiniteFloat(resolved.raw)
			nb, okB := asFiniteFloat(rule.Value)
			return okA && okB && na > nb
		}
		return resolved.text > rule.Value
	case "lt":
		if resolved.kind == "number" {
			na, okA := asFiniteFloat(resolved.raw)
			nb, okB := asFiniteFloat(rule.Value)
			return okA && okB && na < nb
		}
		return resolved.text < rule.Value
	default:
		return true
	}
}

// EvaluateTagFilter reports whether card matches filterGroup using the exact
// semantics of apps/web/src/modules/note-editor/model/tag-database.ts.
func EvaluateTagFilter(
	card NoteSummary,
	valuesByPropID map[string]any,
	propertiesByID map[string]TagProperty,
	filterGroup *TagFilterGroup,
	cardTitleByID map[string]string,
) bool {
	if filterGroup == nil || len(filterGroup.Rules) == 0 {
		return true
	}
	offset := filterGroup.UTCOffsetMinutes
	if filterGroup.Conjunction == "or" {
		for _, rule := range filterGroup.Rules {
			if evaluateTagFilterRule(card, rule, valuesByPropID, propertiesByID, cardTitleByID, offset) {
				return true
			}
		}
		return false
	}
	for _, rule := range filterGroup.Rules {
		if !evaluateTagFilterRule(card, rule, valuesByPropID, propertiesByID, cardTitleByID, offset) {
			return false
		}
	}
	return true
}

// SortTagCards returns a newly sorted slice of cards ordered by sortRules,
// matching apps/web/src/modules/note-editor/model/tag-database.ts.
func SortTagCards(
	cards []NoteSummary,
	valuesByCardID map[string]map[string]any,
	propertiesByID map[string]TagProperty,
	sortRules []TagSortRule,
	cardTitleByID map[string]string,
) []NoteSummary {
	out := make([]NoteSummary, len(cards))
	copy(out, cards)
	if len(sortRules) == 0 {
		return out
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		mapA := valuesByCardID[a.ID]
		mapB := valuesByCardID[b.ID]
		for _, rule := range sortRules {
			valA := resolveTagFieldRaw(a, rule.Field, mapA, propertiesByID, cardTitleByID)
			valB := resolveTagFieldRaw(b, rule.Field, mapB, propertiesByID, cardTitleByID)
			cmp := 0
			switch valA.kind {
			case "number":
				na, okA := asFiniteFloat(valA.raw)
				nb, okB := asFiniteFloat(valB.raw)
				switch {
				case !okA && !okB:
					cmp = 0
				case !okA:
					cmp = 1
				case !okB:
					cmp = -1
				case na < nb:
					cmp = -1
				case na > nb:
					cmp = 1
				}
			case "checkbox":
				ba, _ := valA.raw.(bool)
				bb, _ := valB.raw.(bool)
				if ba != bb {
					if ba {
						cmp = 1
					} else {
						cmp = -1
					}
				}
			default:
				cmp = compareNaturalFold(valA.text, valB.text)
			}
			if cmp != 0 {
				if rule.Direction == "desc" {
					return cmp > 0
				}
				return cmp < 0
			}
		}
		return false
	})
	return out
}

// compareNaturalFold performs case-insensitive natural/numeric comparison
// matching JS localeCompare(..., { numeric: true, sensitivity: "base" }).
func compareNaturalFold(a, b string) int {
	ra := []rune(strings.ToLower(a))
	rb := []rune(strings.ToLower(b))
	ia, ib := 0, 0
	for ia < len(ra) && ib < len(rb) {
		da := unicode.IsDigit(ra[ia])
		db := unicode.IsDigit(rb[ib])
		if da && db {
			ea := ia
			for ea < len(ra) && unicode.IsDigit(ra[ea]) {
				ea++
			}
			eb := ib
			for eb < len(rb) && unicode.IsDigit(rb[eb]) {
				eb++
			}
			sa := strings.TrimLeft(string(ra[ia:ea]), "0")
			sb := strings.TrimLeft(string(rb[ib:eb]), "0")
			if len(sa) != len(sb) {
				if len(sa) < len(sb) {
					return -1
				}
				return 1
			}
			if sa != sb {
				if sa < sb {
					return -1
				}
				return 1
			}
			if (ea - ia) != (eb - ib) {
				if (ea - ia) < (eb - ib) {
					return -1
				}
				return 1
			}
			ia, ib = ea, eb
			continue
		}
		if ra[ia] != rb[ib] {
			if ra[ia] < rb[ib] {
				return -1
			}
			return 1
		}
		ia++
		ib++
	}
	if len(ra) < len(rb) {
		return -1
	}
	if len(ra) > len(rb) {
		return 1
	}
	return 0
}
