package domain

import (
	"fmt"
	"regexp"
	"strings"
)

const (
	// MaxMultiHopSubQueries bounds deterministic query decomposition to at most 2 sub-queries
	// so multi-hop retrieval stays fast and predictable.
	MaxMultiHopSubQueries = 2
)

var (
	// Explicit comparison / relational patterns in Indonesian and English.
	multiHopVsRe   = regexp.MustCompile(`(?i)\b([a-z0-9][a-z0-9_\-\s]{1,42}?)\s+(?:vs\.?|versus)\s+([a-z0-9][a-z0-9_\-\s]{1,42})`)
	multiHopPairRe = []*regexp.Regexp{
		regexp.MustCompile(`(?i)\b(?:bandingkan|perbandingan|perbedaan|beda(?:nya)?|hubungan(?:\s+antara)?|kaitan(?:\s+antara)?)\s+([^?.!,\n]{2,48}?)\s+(?:dan|dengan|sama|terhadap|vs\.?)\s+([^?.!,\n]{2,48})`),
		regexp.MustCompile(`(?i)\b(?:compare|comparison(?:\s+of)?|difference(?:s)?\s+between|contrast|relation(?:ship)?\s+between)\s+([^?.!,\n]{2,48}?)\s+(?:and|with|to|versus|vs\.?)\s+([^?.!,\n]{2,48})`),
	}
	multiHopLeadingNoiseRe  = regexp.MustCompile(`(?i)^(?:apa(?:\s+saja)?|bagaimana|gimana|jelaskan|tolong|coba|sebutkan|what(?:\s+is|\s+are)?|how(?:\s+does|\s+do)?|explain|please)\s+`)
	multiHopTrailingScopeRe = regexp.MustCompile(`(?i)\s+(?:di\s+(?:catatan|dokumen|workspace|board|pdf|buku|sini).*|in\s+(?:my\s+notes|this\s+workspace|this\s+board|the\s+document).*|menurut\s+catatan.*)$`)
	multiHopContextClauseRe = regexp.MustCompile(`(?i)\s+(?:untuk|dalam|pada|terkait|soal|for|in|regarding|about)\s+(.+)$`)
	multiHopCompoundSplitRe = regexp.MustCompile(`(?i)(?:,\s*(?:dan|serta|and)\s+|\?\s*(?:(?:dan|serta|and)\s+)?)((?:apa|berapa|bagaimana|gimana|kenapa|mengapa|kapan|siapa|dimana|ke\s+mana|what|how|why|when|where|who|which)\b.+)$`)
)

// DecomposeMultiHopQuery deterministically splits explicit comparison, dual-entity, or
// compound multi-clause questions (e.g. "Bandingkan SQLite dan PostgreSQL untuk concurrency",
// "WAL vs rollback journal", "Apa target INP di catatan saya, dan berapa benchmark CPU kita?")
// into up to 2 focused sub-queries. Returns nil for normal single-hop queries.
func DecomposeMultiHopQuery(rawQuery string) []string {
	q := strings.TrimSpace(rawQuery)
	if q == "" {
		return nil
	}
	cleaned := strings.TrimSpace(multiHopTrailingScopeRe.ReplaceAllString(q, ""))
	cleaned = strings.TrimRight(cleaned, "?!.")

	var leftRaw, rightRaw string
	for _, re := range multiHopPairRe {
		if m := re.FindStringSubmatch(cleaned); len(m) == 3 {
			leftRaw = m[1]
			rightRaw = m[2]
			break
		}
	}
	if leftRaw == "" || rightRaw == "" {
		if m := multiHopVsRe.FindStringSubmatch(cleaned); len(m) == 3 {
			leftRaw = m[1]
			rightRaw = m[2]
		}
	}
	if leftRaw == "" || rightRaw == "" {
		// Compound two-question fallback (evaluated on raw trimmed query BEFORE trailing scope
		// stripping so scope phrases in clause 1 like "di catatan saya," don't eat clause 2).
		rawTrimmed := strings.TrimRight(q, "?!.")
		if loc := multiHopCompoundSplitRe.FindStringSubmatchIndex(rawTrimmed); len(loc) == 4 && loc[0] > 0 {
			c1 := strings.TrimSpace(multiHopTrailingScopeRe.ReplaceAllString(strings.TrimSpace(rawTrimmed[:loc[0]]), ""))
			c2 := strings.TrimSpace(multiHopTrailingScopeRe.ReplaceAllString(strings.TrimSpace(rawTrimmed[loc[2]:loc[3]]), ""))
			l := cleanSubQuerySide(c1)
			r := cleanSubQuerySide(c2)
			lTerms, _ := RetrievalQueryTerms(l)
			rTerms, _ := RetrievalQueryTerms(r)
			if len(lTerms) >= 2 && len(rTerms) >= 2 && !strings.EqualFold(l, r) {
				return []string{l, r}
			}
		}
		return nil
	}

	sharedContext := ""
	if cm := multiHopContextClauseRe.FindStringSubmatch(rightRaw); len(cm) == 2 {
		sharedContext = strings.TrimSpace(cm[1])
		rightRaw = strings.TrimSpace(multiHopContextClauseRe.ReplaceAllString(rightRaw, ""))
	}

	left := cleanSubQuerySide(leftRaw)
	right := cleanSubQuerySide(rightRaw)
	if left == "" || right == "" || strings.EqualFold(left, right) {
		return nil
	}

	leftTerms, _ := RetrievalQueryTerms(left)
	rightTerms, _ := RetrievalQueryTerms(right)
	if len(leftTerms) == 0 || len(rightTerms) == 0 {
		return nil
	}

	if sharedContext != "" {
		ctxTerms, _ := RetrievalQueryTerms(sharedContext)
		if len(ctxTerms) > 0 && len(ctxTerms) <= 6 {
			left = left + " " + sharedContext
			right = right + " " + sharedContext
		}
	}

	return []string{left, right}
}

func cleanSubQuerySide(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.Trim(s, `"'()[]?!.,;:`)
	s = multiHopLeadingNoiseRe.ReplaceAllString(s, "")
	s = strings.TrimPrefix(strings.ToLower(s), "antara ")
	s = strings.TrimPrefix(s, "between ")
	s = strings.TrimSpace(s)
	// Restore original casing where possible if only whitespace changed, otherwise keep clean normalized text.
	terms, _ := RetrievalQueryTerms(s)
	if len(terms) == 0 {
		return ""
	}
	if len(terms) > 6 {
		terms = terms[:6]
	}
	return strings.Join(terms, " ")
}

// Conservative bidirectional ID <-> EN technical/study lexicon used strictly as a
// Corrective RAG (CRAG) fallback when primary retrieval finds insufficient signal.
var bilingualConceptLexicon = map[string]string{
	// Indonesian -> English
	"arsitektur":   "architecture",
	"penyimpanan":  "storage",
	"pencarian":    "search",
	"cadangan":     "backup",
	"keamanan":     "security",
	"kinerja":      "performance",
	"performa":     "performance",
	"kesalahan":    "error",
	"konflik":      "conflict",
	"sinkronisasi": "sync",
	"memori":       "memory",
	"ringkasan":    "summary",
	"kesimpulan":   "conclusion",
	"batasan":      "limitation",
	"kelebihan":    "advantage",
	"kekurangan":   "disadvantage",
	"alur":         "workflow",
	"perbandingan": "comparison",
	"perbedaan":    "difference",
	"transaksi":    "transaction",
	"indeks":       "index",
	"jaringan":     "network",
	"pengujian":    "testing",
	"autentikasi":  "authentication",
	"otorisasi":    "authorization",
	"enkripsi":     "encryption",
	"latensi":      "latency",
	"konsistensi":  "consistency",
	"replikasi":    "replication",
	"partisi":      "partition",
	"skalabilitas": "scalability",
	"migrasi":      "migration",
	"skema":        "schema",
	"antrean":      "queue",
	"pembelajaran": "learning",
	"catatan":      "notes",
	"kutipan":      "citation",
	"referensi":    "reference",
	"pemulihan":    "recovery",
	"kegagalan":    "failure",
	// English -> Indonesian
	"architecture":   "arsitektur",
	"storage":        "penyimpanan",
	"search":         "pencarian",
	"backup":         "cadangan",
	"security":       "keamanan",
	"performance":    "kinerja",
	"conflict":       "konflik",
	"sync":           "sinkronisasi",
	"memory":         "memori",
	"summary":        "ringkasan",
	"conclusion":     "kesimpulan",
	"limitation":     "batasan",
	"advantage":      "kelebihan",
	"disadvantage":   "kekurangan",
	"workflow":       "alur",
	"comparison":     "perbandingan",
	"difference":     "perbedaan",
	"transaction":    "transaksi",
	"network":        "jaringan",
	"testing":        "pengujian",
	"authentication": "autentikasi",
	"authorization":  "otorisasi",
	"encryption":     "enkripsi",
	"latency":        "latensi",
	"consistency":    "konsistensi",
	"replication":    "replikasi",
	"partition":      "partisi",
	"scalability":    "skalabilitas",
	"migration":      "migrasi",
	"schema":         "skema",
	"recovery":       "pemulihan",
	"failure":        "kegagalan",
}

// ExpandBilingualQuery rewrites technical/study terms across Indonesian and English
// for a single bounded CRAG fallback when initial retrieval has insufficient signal.
// Exact technical nouns/identifiers are preserved; returns changed=false if no lexicon
// terms matched so unnecessary retries never run.
func ExpandBilingualQuery(rawQuery string) (rewritten string, changed bool) {
	terms, _ := RetrievalQueryTerms(rawQuery)
	if len(terms) == 0 {
		return "", false
	}
	out := make([]string, 0, len(terms)+4)
	seen := make(map[string]bool, len(terms)+4)
	add := func(t string) {
		if t == "" || seen[t] {
			return
		}
		seen[t] = true
		out = append(out, t)
	}

	mappedCount := 0
	for _, term := range terms {
		if mapped, ok := bilingualConceptLexicon[term]; ok {
			add(mapped)
			mappedCount++
			continue
		}
		if stem := IndonesianStemVariant(term); stem != "" {
			if mapped, ok := bilingualConceptLexicon[stem]; ok {
				add(mapped)
				mappedCount++
				continue
			}
		}
		add(term)
	}
	if mappedCount == 0 {
		return "", false
	}
	return strings.Join(out, " "), true
}

// MergeMultiHopEvidence interleaves primary and sub-query evidence sets with ChunkID
// deduplication so every side of a multi-hop / comparison query receives balanced coverage
// inside limit, then re-assigns sequential E1..En citation labels.
func MergeMultiHopEvidence(primary []EvidenceChunk, secondarySets [][]EvidenceChunk, limit int) []EvidenceChunk {
	if limit <= 0 {
		limit = DefaultRetrieveLimit
	}
	queues := make([][]EvidenceChunk, 0, 1+len(secondarySets))
	if len(primary) > 0 {
		queues = append(queues, primary)
	}
	for _, set := range secondarySets {
		if len(set) > 0 {
			queues = append(queues, set)
		}
	}
	if len(queues) == 0 {
		return []EvidenceChunk{}
	}

	cursors := make([]int, len(queues))
	seen := make(map[string]bool, limit*2)
	out := make([]EvidenceChunk, 0, limit)

	for len(out) < limit {
		progressed := false
		for qi, q := range queues {
			for cursors[qi] < len(q) {
				cand := q[cursors[qi]]
				cursors[qi]++
				if cand.ChunkID != "" && seen[cand.ChunkID] {
					continue
				}
				if cand.ChunkID != "" {
					seen[cand.ChunkID] = true
				}
				if qi > 0 {
					hasSig := false
					for _, s := range cand.Signals {
						if s == "multi_hop" {
							hasSig = true
							break
						}
					}
					if !hasSig {
						cand.Signals = append(append([]string(nil), cand.Signals...), "multi_hop")
					}
				}
				out = append(out, cand)
				progressed = true
				break
			}
			if len(out) >= limit {
				break
			}
		}
		if !progressed {
			break
		}
	}

	for i := range out {
		out[i].EvidenceID = fmt.Sprintf("E%d", i+1)
	}
	return out
}
