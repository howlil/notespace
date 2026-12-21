package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	ChunkKindCard       = "card"
	ChunkKindJournal    = "journal"
	ChunkKindSourcePDF  = "source_pdf"
	ChunkKindTranscript = "transcript"
	ChunkKindHighlight  = "highlight"
	ChunkKindCanvasText = "canvas_text"
	ChunkKindMindmap    = "mindmap"
	ChunkKindConnection = "connection"

	DefaultRetrieveLimit  = 8
	MaxRetrieveLimit      = 20
	MaxRetrieveQueryRunes = 1000
	MaxSelectedScopeNotes = 100
)

type RetrievalScopeMode string

const (
	ScopeSelected   RetrievalScopeMode = "selected"
	ScopeWhiteboard RetrievalScopeMode = "whiteboard"
	ScopeLibrary    RetrievalScopeMode = "library"
	ScopeGeneral    RetrievalScopeMode = "general"
	ScopeHybrid     RetrievalScopeMode = "hybrid"
)

type RetrievalScope struct {
	Mode        RetrievalScopeMode `json:"mode"`
	WorkspaceID string             `json:"workspaceId,omitempty"`
	NoteIDs     []string           `json:"noteIds,omitempty"`
}

type RetrieveRequest struct {
	Query string         `json:"query"`
	Scope RetrievalScope `json:"scope"`
	Limit int            `json:"limit,omitempty"`
}

// KnowledgeChunk is a single derived, repairable searchable unit with precise source coordinates.
type KnowledgeChunk struct {
	ID             string   `json:"id"`
	SourceKind     string   `json:"sourceKind"`
	WorkspaceID    string   `json:"workspaceId,omitempty"`
	NoteID         string   `json:"noteId,omitempty"`
	ElementID      string   `json:"elementId,omitempty"`
	BlockIDs       []string `json:"blockIds,omitempty"`
	HeadingPath    []string `json:"headingPath"`
	PageNumber     int      `json:"pageNumber,omitempty"`
	StartSeconds   float64  `json:"startSeconds,omitempty"`
	EndSeconds     float64  `json:"endSeconds,omitempty"`
	Title          string   `json:"title"`
	Content        string   `json:"content"`
	ContentHash    string   `json:"contentHash"`
	SourceRevision int      `json:"sourceRevision"`
	SourceSHA256   string   `json:"sourceSha256,omitempty"`
	Ordinal        int      `json:"ordinal"`
}

// EvidenceChunk is a ranked, citation-addressable chunk returned by Retrieve.
type EvidenceChunk struct {
	EvidenceID     string   `json:"evidenceId"`
	ChunkID        string   `json:"chunkId"`
	SourceKind     string   `json:"sourceKind"`
	WorkspaceID    string   `json:"workspaceId,omitempty"`
	NoteID         string   `json:"noteId,omitempty"`
	ElementID      string   `json:"elementId,omitempty"`
	Title          string   `json:"title"`
	HeadingPath    []string `json:"headingPath"`
	BlockIDs       []string `json:"blockIds,omitempty"`
	PageNumber     int      `json:"pageNumber,omitempty"`
	StartSeconds   float64  `json:"startSeconds,omitempty"`
	EndSeconds     float64  `json:"endSeconds,omitempty"`
	Content        string   `json:"content"`
	ContentHash    string   `json:"contentHash"`
	SourceRevision int      `json:"sourceRevision"`
	SourceSHA256   string   `json:"sourceSha256,omitempty"`
	Score          float64  `json:"score"`
	Signals        []string `json:"signals"`
}

type RetrieveStats struct {
	LatencyMs      int64    `json:"latencyMs"`
	SyncedNotes    int      `json:"syncedNotes"`
	SyncedBoards   int      `json:"syncedWorkspaces"`
	CandidateCount int      `json:"candidateCount"`
	ActiveChannels []string `json:"activeChannels"`
}

type RetrieveResponse struct {
	Query               string          `json:"query"`
	Scope               RetrievalScope  `json:"scope"`
	Evidence            []EvidenceChunk `json:"evidence"`
	HasSufficientSignal bool            `json:"hasSufficientSignal"`
	Stats               RetrieveStats   `json:"stats"`
}

func ValidRetrievalScopeMode(mode RetrievalScopeMode) bool {
	switch mode {
	case ScopeSelected, ScopeWhiteboard, ScopeLibrary, ScopeGeneral, ScopeHybrid:
		return true
	default:
		return false
	}
}

// ValidateRetrieveRequest normalizes defaults and strictly validates scope boundaries.
func ValidateRetrieveRequest(req RetrieveRequest) (RetrieveRequest, error) {
	req.Query = strings.TrimSpace(req.Query)
	if req.Query == "" || utf8.RuneCountInString(req.Query) > MaxRetrieveQueryRunes || strings.ContainsRune(req.Query, 0) {
		return RetrieveRequest{}, ErrKnowledgeInvalid
	}
	if req.Scope.Mode == "" {
		req.Scope.Mode = ScopeLibrary
	}
	if !ValidRetrievalScopeMode(req.Scope.Mode) {
		return RetrieveRequest{}, ErrKnowledgeInvalid
	}
	req.Scope.WorkspaceID = strings.TrimSpace(req.Scope.WorkspaceID)
	switch req.Scope.Mode {
	case ScopeWhiteboard:
		if !ValidID(req.Scope.WorkspaceID, MaxIDLength) {
			return RetrieveRequest{}, ErrKnowledgeInvalid
		}
		req.Scope.NoteIDs = nil
	case ScopeSelected:
		if len(req.Scope.NoteIDs) == 0 || len(req.Scope.NoteIDs) > MaxSelectedScopeNotes {
			return RetrieveRequest{}, ErrKnowledgeInvalid
		}
		dedup := make([]string, 0, len(req.Scope.NoteIDs))
		seen := make(map[string]struct{}, len(req.Scope.NoteIDs))
		for _, rawID := range req.Scope.NoteIDs {
			id := strings.TrimSpace(rawID)
			if !ValidID(id, MaxNoteIDLength) {
				return RetrieveRequest{}, ErrKnowledgeInvalid
			}
			if _, ok := seen[id]; ok {
				continue
			}
			seen[id] = struct{}{}
			dedup = append(dedup, id)
		}
		req.Scope.NoteIDs = dedup
		req.Scope.WorkspaceID = ""
	case ScopeLibrary, ScopeGeneral:
		req.Scope.WorkspaceID = ""
		req.Scope.NoteIDs = nil
	case ScopeHybrid:
		// Hybrid retrieves from library unless a workspaceId or noteIds sub-scope was supplied.
		if req.Scope.WorkspaceID != "" && !ValidID(req.Scope.WorkspaceID, MaxIDLength) {
			return RetrieveRequest{}, ErrKnowledgeInvalid
		}
		if len(req.Scope.NoteIDs) > MaxSelectedScopeNotes {
			return RetrieveRequest{}, ErrKnowledgeInvalid
		}
		if len(req.Scope.NoteIDs) > 0 {
			dedup := make([]string, 0, len(req.Scope.NoteIDs))
			seen := make(map[string]struct{}, len(req.Scope.NoteIDs))
			for _, rawID := range req.Scope.NoteIDs {
				id := strings.TrimSpace(rawID)
				if !ValidID(id, MaxNoteIDLength) {
					return RetrieveRequest{}, ErrKnowledgeInvalid
				}
				if _, ok := seen[id]; ok {
					continue
				}
				seen[id] = struct{}{}
				dedup = append(dedup, id)
			}
			req.Scope.NoteIDs = dedup
		}
	}
	if req.Limit <= 0 {
		req.Limit = DefaultRetrieveLimit
	} else if req.Limit > MaxRetrieveLimit {
		req.Limit = MaxRetrieveLimit
	}
	return req, nil
}

// ChunkContentHash computes a stable sha256 fingerprint for incremental chunk reuse.
func ChunkContentHash(c KnowledgeChunk) string {
	h := sha256.New()
	write := func(s string) {
		_, _ = h.Write([]byte(s))
		_, _ = h.Write([]byte{0})
	}
	write(c.SourceKind)
	write(c.WorkspaceID)
	write(c.NoteID)
	write(c.ElementID)
	write(c.Title)
	write(strings.Join(c.HeadingPath, "\x1f"))
	write(strings.Join(c.BlockIDs, "\x1f"))
	write(fmt.Sprintf("%d|%.3f|%.3f", c.PageNumber, c.StartSeconds, c.EndSeconds))
	write(c.SourceSHA256)
	write(c.Content)
	return hex.EncodeToString(h.Sum(nil))
}

// DeterministicChunkID derives a stable chunk identifier from parent ownership,
// content hash, and duplicate occurrence index so unchanged chunks keep their IDs.
func DeterministicChunkID(ownerKey, contentHash string, duplicateIdx int) string {
	h := sha256.New()
	_, _ = h.Write([]byte(ownerKey))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(contentHash))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(fmt.Sprintf("%d", duplicateIdx)))
	sum := hex.EncodeToString(h.Sum(nil))
	return "chk_" + sum[:24]
}

// Light bilingual Indonesian + English stopword set for natural-language query relaxation.
var retrievalStopwords = map[string]struct{}{
	// Indonesian
	"gimana": {}, "bagaimana": {}, "apa": {}, "apakah": {}, "siapa": {}, "kapan": {}, "dimana": {}, "mengapa": {}, "kenapa": {},
	"yang": {}, "di": {}, "ke": {}, "dari": {}, "untuk": {}, "buat": {}, "supaya": {}, "agar": {}, "cara": {}, "caranya": {},
	"saat": {}, "ketika": {}, "pada": {}, "dengan": {}, "dan": {}, "atau": {}, "ini": {}, "itu": {}, "tersebut": {},
	"gue": {}, "gw": {}, "lo": {}, "lu": {}, "saya": {}, "aku": {}, "kamu": {}, "kita": {}, "kami": {}, "mereka": {},
	"tidak": {}, "tak": {}, "bukan": {}, "nggak": {}, "gak": {}, "enggak": {}, "jangan": {},
	"sudah": {}, "udah": {}, "belum": {}, "bisa": {}, "dapat": {}, "harus": {}, "perlu": {}, "mau": {}, "akan": {},
	"ada": {}, "dalam": {}, "tentang": {}, "soal": {}, "kalau": {}, "kalo": {}, "jika": {}, "bila": {}, "sebagai": {},
	"juga": {}, "saja": {}, "aja": {}, "lagi": {}, "masih": {}, "sudahlah": {}, "terjadi": {}, "jadi": {}, "oleh": {},
	"sebuah": {}, "suatu": {}, "para": {}, "nya": {}, "pun": {}, "kah": {}, "lah": {}, "dong": {}, "sih": {}, "ya": {},
	// English
	"how": {}, "what": {}, "why": {}, "when": {}, "where": {}, "who": {}, "which": {}, "whom": {}, "whose": {},
	"the": {}, "a": {}, "an": {}, "is": {}, "are": {}, "was": {}, "were": {}, "be": {}, "been": {}, "being": {},
	"to": {}, "of": {}, "in": {}, "on": {}, "at": {}, "for": {}, "with": {}, "about": {}, "from": {}, "into": {}, "by": {},
	"and": {}, "or": {}, "but": {}, "not": {}, "no": {}, "if": {}, "then": {}, "than": {}, "so": {}, "as": {},
	"do": {}, "does": {}, "did": {}, "can": {}, "could": {}, "should": {}, "would": {}, "will": {}, "may": {}, "might": {}, "must": {},
	"have": {}, "has": {}, "had": {}, "this": {}, "that": {}, "these": {}, "those": {}, "it": {}, "its": {},
	"i": {}, "me": {}, "my": {}, "we": {}, "our": {}, "you": {}, "your": {}, "they": {}, "their": {}, "there": {}, "here": {},
}

// RetrievalQueryTerms extracts normalized FTS5-safe tokens from a natural or technical query,
// filtering bilingual ID–EN stopwords while falling back to all tokens if everything was a stopword.
func RetrievalQueryTerms(rawQuery string) (contentTerms []string, allTerms []string) {
	rawTokens := strings.FieldsFunc(strings.TrimSpace(rawQuery), func(r rune) bool {
		return r != '_' && !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
	seenAll := make(map[string]struct{}, len(rawTokens))
	seenContent := make(map[string]struct{}, len(rawTokens))
	for _, tok := range rawTokens {
		lower := strings.ToLower(tok)
		if lower == "" {
			continue
		}
		if _, dup := seenAll[lower]; !dup {
			seenAll[lower] = struct{}{}
			allTerms = append(allTerms, lower)
		}
		if _, isStop := retrievalStopwords[lower]; isStop {
			continue
		}
		if _, dup := seenContent[lower]; !dup {
			seenContent[lower] = struct{}{}
			contentTerms = append(contentTerms, lower)
		}
	}
	if len(contentTerms) == 0 {
		contentTerms = allTerms
	}
	return contentTerms, allTerms
}

// BuildRetrievalFTSQueries produces a high-precision AND query and a high-recall OR query
// suitable for SQLite FTS5 unicode61 matching on mixed ID–EN natural & technical queries.
func BuildRetrievalFTSQueries(rawQuery string) (strictAND string, relaxedOR string, terms []string) {
	terms, _ = RetrievalQueryTerms(rawQuery)
	if len(terms) == 0 {
		return "", "", nil
	}
	const maxQueryTerms = 16
	if len(terms) > maxQueryTerms {
		terms = terms[:maxQueryTerms]
	}
	quoted := make([]string, 0, len(terms))
	for _, term := range terms {
		// Quote each term cleanly; unicode61 tokens never contain double quotes,
		// and prefix '*' helps Indonesian affixes and English plurals (e.g. retry/retries, transaksi).
		safe := strings.ReplaceAll(term, `"`, "")
		if safe == "" {
			continue
		}
		if utf8.RuneCountInString(safe) >= 3 {
			quoted = append(quoted, `"`+safe+`"*`)
		} else {
			quoted = append(quoted, `"`+safe+`"`)
		}
	}
	if len(quoted) == 0 {
		return "", "", nil
	}
	if len(quoted) <= 8 {
		strictAND = strings.Join(quoted, " AND ")
	}
	relaxedOR = strings.Join(quoted, " OR ")
	return strictAND, relaxedOR, terms
}

// ComputeTermCoverage computes how many distinct query terms match in the chunk,
// returning both overall coverage (0..1) and title/heading coverage (0..1).
func ComputeTermCoverage(title, headingPath, content string, terms []string) (overall float64, header float64) {
	if len(terms) == 0 {
		return 0, 0
	}
	headerHaystack := strings.ToLower(title + " " + headingPath)
	bodyHaystack := strings.ToLower(content)
	allHaystack := headerHaystack + " " + bodyHaystack

	matchedAll := 0
	matchedHeader := 0
	for _, term := range terms {
		if term == "" {
			continue
		}
		if strings.Contains(allHaystack, term) {
			matchedAll++
		}
		if strings.Contains(headerHaystack, term) {
			matchedHeader++
		}
	}
	denom := float64(len(terms))
	return float64(matchedAll) / denom, float64(matchedHeader) / denom
}
