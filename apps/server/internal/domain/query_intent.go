package domain

import (
	"regexp"
	"strings"
	"time"
)

// QueryIntent captures deterministic structured cues extracted from a user's question
// (explicit #tags, temporal date windows, and collection-level aggregation intent).
type QueryIntent struct {
	Tags          []string
	DateFrom      string // inclusive YYYY-MM-DD when a temporal hint was found
	DateTo        string // inclusive YYYY-MM-DD
	IsAggregation bool
}

var (
	queryHashtagRe = regexp.MustCompile(`(?:^|\s)#([A-Za-z0-9][A-Za-z0-9_-]{1,40})`)
	queryISODateRe = regexp.MustCompile(`\b(20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\b`)
)

var aggregationIntentPhrases = []string{
	"rangkum semua", "ringkas semua", "semua catatan", "daftar semua", "bandingkan semua",
	"rekap semua", "semua poin", "keseluruhan catatan", "seluruh whiteboard", "seluruh library",
	"summarize all", "summarise all", "all notes", "list all", "compare all",
	"across all notes", "entire whiteboard", "whole whiteboard", "overview of all",
}

// ParseQueryIntent extracts explicit tag filters, date windows, and aggregation signals
// deterministically without invoking an LLM.
func ParseQueryIntent(rawQuery string, now time.Time) QueryIntent {
	var intent QueryIntent
	trimmed := strings.TrimSpace(rawQuery)
	if trimmed == "" {
		return intent
	}
	lower := strings.ToLower(trimmed)

	// 1. Extract explicit #tags.
	seenTag := map[string]bool{}
	for _, m := range queryHashtagRe.FindAllStringSubmatch(trimmed, -1) {
		tag := strings.ToLower(strings.TrimSpace(m[1]))
		if tag != "" && !seenTag[tag] {
			seenTag[tag] = true
			intent.Tags = append(intent.Tags, tag)
		}
	}

	// 2. Extract temporal hints (explicit ISO date or relative ID/EN ranges).
	if iso := queryISODateRe.FindStringSubmatch(trimmed); len(iso) == 2 {
		intent.DateFrom = iso[1]
		intent.DateTo = iso[1]
	} else if !now.IsZero() {
		today := now.UTC()
		switch {
		case strings.Contains(lower, "hari ini") || strings.Contains(lower, "today"):
			d := today.Format("2006-01-02")
			intent.DateFrom, intent.DateTo = d, d
		case strings.Contains(lower, "kemarin") || strings.Contains(lower, "yesterday"):
			d := today.AddDate(0, 0, -1).Format("2006-01-02")
			intent.DateFrom, intent.DateTo = d, d
		case strings.Contains(lower, "minggu ini") || strings.Contains(lower, "this week"):
			intent.DateFrom = today.AddDate(0, 0, -6).Format("2006-01-02")
			intent.DateTo = today.Format("2006-01-02")
		case strings.Contains(lower, "minggu lalu") || strings.Contains(lower, "last week"):
			intent.DateFrom = today.AddDate(0, 0, -14).Format("2006-01-02")
			intent.DateTo = today.AddDate(0, 0, -7).Format("2006-01-02")
		}
	}

	// 3. Detect whole-scope aggregation/overview queries.
	for _, phrase := range aggregationIntentPhrases {
		if strings.Contains(lower, phrase) {
			intent.IsAggregation = true
			break
		}
	}

	return intent
}
