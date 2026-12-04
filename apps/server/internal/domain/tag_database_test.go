package domain

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain/apperr"
)

func TestValidateCardPropertyValueAllTenKinds(t *testing.T) {
	selectProp := TagProperty{
		ID:   "p-select",
		Kind: "select",
		Options: []TagPropertyOption{
			{ID: "opt-a", Label: "Alpha", Color: "blue"},
			{ID: "opt-b", Label: "Beta", Color: "green"},
		},
	}
	multiProp := TagProperty{
		ID:      "p-multi",
		Kind:    "multi_select",
		Options: selectProp.Options,
	}

	validCases := []struct {
		name    string
		prop    TagProperty
		raw     string
		cleared bool
	}{
		{"null clears", TagProperty{Kind: "number"}, `null`, true},
		{"empty clears", TagProperty{Kind: "text"}, `""`, true},
		{"text valid", TagProperty{Kind: "text"}, `"hello world"`, false},
		{"number int", TagProperty{Kind: "number"}, `42`, false},
		{"number float", TagProperty{Kind: "number"}, `-3.14`, false},
		{"select valid", selectProp, `"opt-a"`, false},
		{"multi_select valid", multiProp, `["opt-a","opt-b"]`, false},
		{"multi_select empty", multiProp, `[]`, false},
		{"date iso date", TagProperty{Kind: "date"}, `"2026-12-03"`, false},
		{"date rfc3339", TagProperty{Kind: "date"}, `"2026-12-03T10:30:00Z"`, false},
		{"checkbox true", TagProperty{Kind: "checkbox"}, `true`, false},
		{"checkbox false", TagProperty{Kind: "checkbox"}, `false`, false},
		{"url https", TagProperty{Kind: "url"}, `"https://example.com/path?a=1"`, false},
		{"url mailto", TagProperty{Kind: "url"}, `"mailto:alice@example.com"`, false},
		{"phone valid", TagProperty{Kind: "phone"}, `"+1 (555) 123-4567"`, false},
		{"email valid", TagProperty{Kind: "email"}, `"alice+tag@sub.example.org"`, false},
		{"relation valid", TagProperty{Kind: "relation"}, `["note-1","note-2"]`, false},
		{"relation empty", TagProperty{Kind: "relation"}, `[]`, false},
	}
	for _, tc := range validCases {
		t.Run("valid/"+tc.name, func(t *testing.T) {
			canonical, cleared, err := ValidateCardPropertyValue(tc.prop, json.RawMessage(tc.raw))
			if err != nil {
				t.Fatalf("unexpected error for %s: %v", tc.raw, err)
			}
			if cleared != tc.cleared {
				t.Fatalf("cleared = %v, want %v (canonical=%s)", cleared, tc.cleared, canonical)
			}
		})
	}

	invalidCases := []struct {
		name string
		prop TagProperty
		raw  string
	}{
		{"invalid json", TagProperty{Kind: "text"}, `{bad`},
		{"text number", TagProperty{Kind: "text"}, `123`},
		{"number string", TagProperty{Kind: "number"}, `"42"`},
		{"number bool", TagProperty{Kind: "number"}, `true`},
		{"select missing opt", selectProp, `"opt-missing"`},
		{"select array", selectProp, `["opt-a"]`},
		{"multi_select missing opt", multiProp, `["opt-a","opt-missing"]`},
		{"multi_select non-string", multiProp, `[123]`},
		{"multi_select scalar", multiProp, `"opt-a"`},
		{"date invalid", TagProperty{Kind: "date"}, `"not-a-date"`},
		{"date number", TagProperty{Kind: "date"}, `20261203`},
		{"checkbox string", TagProperty{Kind: "checkbox"}, `"true"`},
		{"checkbox number", TagProperty{Kind: "checkbox"}, `1`},
		{"url javascript", TagProperty{Kind: "url"}, `"javascript:alert(1)"`},
		{"url data", TagProperty{Kind: "url"}, `"data:text/html,hi"`},
		{"url relative", TagProperty{Kind: "url"}, `"/relative/path"`},
		{"phone letters", TagProperty{Kind: "phone"}, `"call-me-now"`},
		{"email missing domain", TagProperty{Kind: "email"}, `"alice@localhost"`},
		{"email spaces", TagProperty{Kind: "email"}, `"alice smith@example.com"`},
		{"relation scalar", TagProperty{Kind: "relation"}, `"note-1"`},
		{"relation empty item", TagProperty{Kind: "relation"}, `[""]`},
		{"relation slash id", TagProperty{Kind: "relation"}, `["bad/id"]`},
	}
	for _, tc := range invalidCases {
		t.Run("invalid/"+tc.name, func(t *testing.T) {
			_, _, err := ValidateCardPropertyValue(tc.prop, json.RawMessage(tc.raw))
			if !errors.Is(err, apperr.ErrInvalid) {
				t.Fatalf("error = %v, want apperr.ErrInvalid", err)
			}
		})
	}
}

func TestTagDatabaseFilterAndMultiRuleSort(t *testing.T) {
	props := map[string]TagProperty{
		"p-score": {ID: "p-score", Kind: "number"},
		"p-done":  {ID: "p-done", Kind: "checkbox"},
		"p-status": {
			ID:   "p-status",
			Kind: "select",
			Options: []TagPropertyOption{
				{ID: "opt-open", Label: "Open"},
				{ID: "opt-closed", Label: "Closed"},
			},
		},
	}
	cards := []NoteSummary{
		{ID: "c1", Label: "Task 10", CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-03T00:00:00Z"},
		{ID: "c2", Label: "Task 2", CreatedAt: "2026-01-02T00:00:00Z", UpdatedAt: "2026-01-02T00:00:00Z"},
		{ID: "c3", Label: "Task 1", CreatedAt: "2026-01-03T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z"},
	}
	vals := map[string]map[string]any{
		"c1": {"p-score": float64(5), "p-done": false, "p-status": "opt-open"},
		"c2": {"p-score": float64(5), "p-done": true, "p-status": "opt-closed"},
		"c3": {"p-score": float64(20), "p-done": false, "p-status": "opt-open"},
	}

	filterGroup, err := ParseTagFilterGroup(`{"conjunction":"and","rules":[{"field":"p-status","operator":"is","value":"opt-open"},{"field":"p-score","operator":"gt","value":"4"}]}`)
	if err != nil {
		t.Fatal(err)
	}
	var kept []NoteSummary
	for _, c := range cards {
		if EvaluateTagFilter(c, vals[c.ID], props, filterGroup, nil) {
			kept = append(kept, c)
		}
	}
	if len(kept) != 2 || kept[0].ID != "c1" || kept[1].ID != "c3" {
		t.Fatalf("filtered cards = %+v, want c1, c3", kept)
	}

	sortRules, err := ParseTagSortRules(`[{"field":"p-score","direction":"asc"},{"field":"title","direction":"asc"}]`)
	if err != nil {
		t.Fatal(err)
	}
	sorted := SortTagCards(cards, vals, props, sortRules, nil)
	// Score 5 ties broken by natural title asc ("Task 2" < "Task 10"), then score 20 ("Task 1").
	if sorted[0].ID != "c2" || sorted[1].ID != "c1" || sorted[2].ID != "c3" {
		t.Fatalf("sorted order = [%s, %s, %s], want [c2, c1, c3]", sorted[0].ID, sorted[1].ID, sorted[2].ID)
	}
}
