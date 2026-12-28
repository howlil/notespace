package domain

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// CondensedQueryResult holds the retrieval query enriched with multi-turn conversation context.
type CondensedQueryResult struct {
	OriginalQuery  string
	EffectiveQuery string
	Rewritten      bool
	CarriedTerms   []string
}

var followUpAnaphoraMarkers = map[string]struct{}{
	// Indonesian true referential / anaphora follow-up cues (excluding generic question words like "gimana"/"bagaimana")
	"itu": {}, "tadi": {}, "tersebut": {}, "nya": {}, "poin": {}, "bagian": {}, "nomor": {},
	"lanjut": {}, "lanjutkan": {}, "detailnya": {}, "maksudnya": {}, "contohnya": {},
	"alasannya": {}, "bedanya": {}, "perbandingannya": {}, "sebelumnya": {},
	// English true referential / anaphora follow-up cues
	"it": {}, "that": {}, "those": {}, "these": {}, "above": {}, "previous": {},
	"earlier": {}, "elaborate": {}, "continue": {}, "further": {},
}

var followUpMetaFillers = map[string]struct{}{
	"jelasin": {}, "jelaskan": {}, "detail": {}, "detailnya": {}, "lebih": {}, "dalam": {},
	"poin": {}, "bagian": {}, "nomor": {}, "lanjut": {}, "lanjutkan": {}, "maksudnya": {},
	"contohnya": {}, "alasannya": {}, "bedanya": {}, "perbandingannya": {}, "sebelumnya": {},
	"tersebut": {}, "tadi": {}, "itu": {}, "tolong": {}, "coba": {}, "dong": {},
	"rangkum": {}, "ringkas": {}, "ringkasan": {}, "catatan": {}, "semua": {}, "isinya": {},
	"explain": {}, "elaborate": {}, "details": {}, "more": {}, "point": {}, "section": {},
	"above": {}, "previous": {}, "earlier": {}, "continue": {}, "further": {}, "please": {},
	"about": {}, "this": {}, "that": {}, "those": {}, "these": {}, "it": {},
	"summarize": {}, "summary": {}, "summarise": {}, "note": {}, "notes": {}, "card": {}, "cards": {},
}

// from the immediately preceding successful turns (prior user questions and cited source titles)
// so retrieval does not lose context on queries like "jelasin poin itu lebih detail" or "how does it handle errors?".
func CondenseFollowUpQuery(question string, history []AIMessage) CondensedQueryResult {
	orig := strings.TrimSpace(question)
	res := CondensedQueryResult{
		OriginalQuery:  orig,
		EffectiveQuery: orig,
	}
	if orig == "" || len(history) == 0 {
		return res
	}
	// Self-contained PDF navigation / active-page / TOC intents must never be rewritten
	// with carried terms from a prior turn (which would strip "halaman ini" / "this page").
	if HasActivePageIntent(orig) || HasPDFTOCIntent(orig) {
		return res
	}
	if _, _, hasPage := ParseExplicitPageRange(orig); hasPage {
		return res
	}
	if _, hasChap := ParseExplicitChapterNumber(orig); hasChap {
		return res
	}

	curContent, curAll := RetrievalQueryTerms(orig)
	hasCue := false
	for _, tok := range curAll {
		if _, ok := followUpAnaphoraMarkers[tok]; ok {
			hasCue = true
			break
		}
		// Unhyphenated Indonesian possessive clitic ("timeoutnya", "batasnya", "errornya").
		if utf8.RuneCountInString(tok) >= 6 && strings.HasSuffix(tok, "nya") {
			if _, isStop := retrievalStopwords[tok]; !isStop {
				hasCue = true
				break
			}
		}
	}

	// Count specific domain content terms excluding pure meta-fillers ("jelasin", "lebih", "detail").
	specificCount := 0
	for _, tok := range curContent {
		if _, isFiller := followUpMetaFillers[tok]; isFiller {
			continue
		}
		specificCount++
	}

	// Self-contained queries without true referential anaphora stay untouched.
	if !hasCue && specificCount >= 3 {
		return res
	}
	// Very detailed questions (>= 5 specific content terms) are already self-contained.
	if specificCount >= 5 {
		return res
	}

	// Never carry over terms from an immediately preceding abstained/errored turn.
	for i := len(history) - 1; i >= 0; i-- {
		if history[i].Role == AIMessageRoleAssistant {
			if history[i].Status == AIStatusInsufficient || history[i].Status == AIStatusError {
				return res
			}
			break
		}
	}

	seen := make(map[string]struct{}, len(curAll)+8)
	for _, tok := range curAll {
		seen[tok] = struct{}{}
	}

	// Walk back through the last 4 messages (2 exchanges) prioritizing cited source titles
	// and recent user questions from successful exchanges.
	const maxCarryTerms = 4
	var carried []string
	addTermsFrom := func(text string, limit int) {
		terms, _ := RetrievalQueryTerms(text)
		added := 0
		for _, tok := range terms {
			if len(carried) >= maxCarryTerms || added >= limit {
				return
			}
			if utf8.RuneCountInString(tok) < 3 {
				continue
			}
			if _, isCue := followUpAnaphoraMarkers[tok]; isCue {
				continue
			}
			if _, isFiller := followUpMetaFillers[tok]; isFiller {
				continue
			}
			if _, dup := seen[tok]; dup {
				continue
			}
			seen[tok] = struct{}{}
			carried = append(carried, tok)
			added++
		}
	}

	start := max(0, len(history)-4)
	for i := len(history) - 1; i >= start && len(carried) < maxCarryTerms; i-- {
		msg := history[i]
		if msg.Role == AIMessageRoleAssistant {
			if msg.Status == AIStatusInsufficient || msg.Status == AIStatusError {
				continue
			}
			for _, cit := range msg.Citations {
				if cit.Title != "" && cit.SourceKind != ChunkKindAttachment {
					addTermsFrom(cit.Title, 3)
				}
			}
		} else if msg.Role == AIMessageRoleUser {
			// Skip user turn if its paired assistant reply abstained.
			if i+1 < len(history) && history[i+1].Role == AIMessageRoleAssistant &&
				(history[i+1].Status == AIStatusInsufficient || history[i+1].Status == AIStatusError) {
				continue
			}
			addTermsFrom(msg.ContentText, 3)
		}
	}

	if len(carried) == 0 {
		return res
	}
	// Strip pure meta-instruction filler words from the follow-up when constructing the
	// condensed retrieval query so BM25 term coverage is not diluted by words like "jelasin"/"detail"/"more".
	keptCurrent := make([]string, 0, len(curContent))
	for _, tok := range curContent {
		if _, isFiller := followUpMetaFillers[tok]; isFiller {
			continue
		}
		keptCurrent = append(keptCurrent, tok)
	}
	res.Rewritten = true
	res.CarriedTerms = carried
	if len(keptCurrent) == 0 {
		res.EffectiveQuery = strings.Join(carried, " ")
	} else {
		res.EffectiveQuery = strings.Join(keptCurrent, " ") + " " + strings.Join(carried, " ")
	}
	return res
}

// IndonesianStemVariant returns a conservative base-form variant for an Indonesian affixed word
// (e.g. "menjalankan" -> "jalan", "penyimpanan" -> "simpan", "tersimpan" -> "simpan") so FTS5
// prefix matching can bridge Indonesian prefixes/suffixes without falsely stemming English
// technical compounds (e.g. "memtable", "metadata", "terminal", "persist").
func IndonesianStemVariant(term string) string {
	t := strings.ToLower(strings.TrimSpace(term))
	if utf8.RuneCountInString(t) < 6 {
		return ""
	}
	for _, r := range t {
		if !unicode.IsLetter(r) {
			return ""
		}
	}

	// Guard against English technical words: require either an unambiguously Indonesian nasal prefix
	// (meng-/meny-/peng-/peny-) or an Indonesian morphological ending (-kan/-nya/-an, excluding English -ian/-ean/-man/-plan/-scan/-span).
	isUnambiguousIDPrefix := strings.HasPrefix(t, "meng") || strings.HasPrefix(t, "meny") ||
		strings.HasPrefix(t, "peng") || strings.HasPrefix(t, "peny")
	hasIDEnding := strings.HasSuffix(t, "kan") || strings.HasSuffix(t, "nya") ||
		(strings.HasSuffix(t, "an") &&
			!strings.HasSuffix(t, "ian") &&
			!strings.HasSuffix(t, "ean") &&
			!strings.HasSuffix(t, "man") &&
			!strings.HasSuffix(t, "plan") &&
			!strings.HasSuffix(t, "scan") &&
			!strings.HasSuffix(t, "span"))
	if !isUnambiguousIDPrefix && !hasIDEnding {
		return ""
	}

	cur := t
	// 1. Strip possessive suffix "-nya" first if present.
	for _, suf := range []string{"kannya", "annya", "inya", "nya"} {
		if strings.HasSuffix(cur, suf) {
			cand := strings.TrimSuffix(cur, suf)
			if utf8.RuneCountInString(cand) >= 5 {
				cur = cand
				break
			}
		}
	}

	// 2. Strip common Indonesian verbal/nominal prefixes first (with basic nasal assimilation).
	type prefixRule struct {
		prefix          string
		replacement     string
		allowsAnSuffix  bool
		allowsKanSuffix bool
	}
	prefixRules := []prefixRule{
		{"meng", "", false, true},
		{"meny", "s", false, true},
		{"men", "", false, true},
		{"mem", "", false, true},
		{"peng", "", true, false},
		{"peny", "s", true, false},
		{"pen", "", true, false},
		{"pem", "", true, false},
		{"per", "", true, false},
		{"ber", "", false, false},
		{"ter", "", false, false},
		{"di", "", false, true},
		{"ke", "", true, false},
		{"me", "", false, true},
	}
	allowsAn := false
	allowsKan := true
	prefixMatched := false
	for _, rule := range prefixRules {
		if strings.HasPrefix(cur, rule.prefix) {
			cand := rule.replacement + strings.TrimPrefix(cur, rule.prefix)
			if utf8.RuneCountInString(cand) >= 4 {
				cur = cand
				allowsAn = rule.allowsAnSuffix
				allowsKan = rule.allowsKanSuffix
				prefixMatched = true
				break
			}
		}
	}

	// 3. Strip derivational suffixes consistent with Indonesian circumfix rules
	// so roots ending in "-an" (e.g. "tersimpan", "berjalan") are not over-stripped.
	if allowsKan && strings.HasSuffix(cur, "kan") {
		if cand := strings.TrimSuffix(cur, "kan"); utf8.RuneCountInString(cand) >= 4 {
			cur = cand
		}
	} else if (allowsAn || !prefixMatched) && strings.HasSuffix(cur, "an") {
		minRoot := 4
		if !prefixMatched {
			minRoot = 5
		}
		if cand := strings.TrimSuffix(cur, "an"); utf8.RuneCountInString(cand) >= minRoot {
			cur = cand
		}
	}

	if cur == t || utf8.RuneCountInString(cur) < 4 {
		return ""
	}
	return cur
}
