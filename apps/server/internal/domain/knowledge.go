package domain

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"strconv"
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
	ChunkKindAttachment = "attachment"
	ChunkKindMemory     = "memory"

	DefaultRetrieveLimit  = 8
	MaxRetrieveLimit      = 20
	MaxRetrieveQueryRunes = 1000
	MaxSelectedScopeNotes = 100
	DirectScopeMaxChars   = 16000
	DirectScopeMaxChunks  = 12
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
	ActivePage  int                `json:"activePage,omitempty"`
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
	LatencyMs          int64    `json:"latencyMs"`
	SyncMs             int64    `json:"syncMs,omitempty"`
	EmbedMs            int64    `json:"embedMs,omitempty"`
	BM25Ms             int64    `json:"bm25Ms,omitempty"`
	SemanticMs         int64    `json:"semanticMs,omitempty"`
	RerankMs           int64    `json:"rerankMs,omitempty"`
	QueryEmbedCacheHit bool     `json:"queryEmbedCacheHit,omitempty"`
	VectorCacheHit     bool     `json:"vectorCacheHit,omitempty"`
	SyncedNotes        int      `json:"syncedNotes"`
	SyncedBoards       int      `json:"syncedWorkspaces"`
	CandidateCount     int      `json:"candidateCount"`
	ActiveChannels     []string `json:"activeChannels"`
	RetrievalStrategy  string   `json:"retrievalStrategy,omitempty"`
	EffectiveQuery     string   `json:"effectiveQuery,omitempty"`
}

type RetrieveResponse struct {
	Query               string          `json:"query"`
	Scope               RetrievalScope  `json:"scope"`
	Evidence            []EvidenceChunk `json:"evidence"`
	HasSufficientSignal bool            `json:"hasSufficientSignal"`
	Stats               RetrieveStats   `json:"stats"`
}

// RetrieveProgressEvent reports real-time retrieval sub-steps (syncing, retrieving, reranking)
// to optional SSE observers without coupling the store interface to transport concerns.
type RetrieveProgressEvent struct {
	Phase      string
	Status     string
	Label      string
	Detail     string
	DurationMs int64
	Meta       map[string]any
}

type RetrieveProgressCallback func(RetrieveProgressEvent)

type retrieveProgressCtxKey struct{}

func WithRetrieveProgress(ctx context.Context, fn RetrieveProgressCallback) context.Context {
	if fn == nil {
		return ctx
	}
	return context.WithValue(ctx, retrieveProgressCtxKey{}, fn)
}

func EmitRetrieveProgress(ctx context.Context, ev RetrieveProgressEvent) {
	if ctx == nil {
		return
	}
	if fn, ok := ctx.Value(retrieveProgressCtxKey{}).(RetrieveProgressCallback); ok && fn != nil {
		fn(ev)
	}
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
	if req.Scope.ActivePage < 0 || req.Scope.ActivePage > MaxSourceTextPages {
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

// FormatContextualChunkHeader builds a deterministic localized context header
// (Title > HeadingPath + optional page/timestamp anchor) prepended to embeddings and FTS5
// so micro-chunks preserve macro document and section identity without LLM indexing cost.
func FormatContextualChunkHeader(sourceKind, title string, headingPath []string, pageNumber int, startSeconds float64) string {
	segments := make([]string, 0, len(headingPath)+1)
	seen := make(map[string]bool, len(headingPath)+1)
	addSeg := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		key := strings.ToLower(trimmed)
		if seen[key] {
			return
		}
		seen[key] = true
		segments = append(segments, trimmed)
	}

	addSeg(title)
	for _, h := range headingPath {
		addSeg(h)
	}

	header := strings.Join(segments, " > ")
	var loc string
	switch sourceKind {
	case ChunkKindSourcePDF, ChunkKindHighlight:
		if pageNumber > 0 {
			loc = fmt.Sprintf("p.%d", pageNumber)
		}
	case ChunkKindTranscript:
		if startSeconds > 0 {
			mins := int(startSeconds) / 60
			secs := int(startSeconds) % 60
			loc = fmt.Sprintf("@%02d:%02d", mins, secs)
		}
	}
	if loc != "" {
		if header != "" {
			return header + " (" + loc + ")"
		}
		return loc
	}
	return header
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

func formatFTSTermClause(term string) string {
	safe := strings.ReplaceAll(term, `"`, "")
	if safe == "" {
		return ""
	}
	baseClause := `"` + safe + `"`
	if utf8.RuneCountInString(safe) >= 3 {
		baseClause = `"` + safe + `"*`
	}
	if stem := IndonesianStemVariant(safe); stem != "" && stem != safe {
		return "(" + baseClause + ` OR "` + stem + `"*)`
	}
	return baseClause
}

func selectSalientTerms(terms []string, limit int) []string {
	if len(terms) <= limit {
		return terms
	}
	type scored struct {
		term  string
		idx   int
		score int
	}
	items := make([]scored, 0, len(terms))
	for i, t := range terms {
		rLen := utf8.RuneCountInString(t)
		s := rLen
		for _, r := range t {
			if unicode.IsDigit(r) || r == '_' {
				s += 4
				break
			}
		}
		// Slight preference for tail terms in natural questions where entities often appear.
		if i >= len(terms)/2 {
			s += 2
		}
		items = append(items, scored{term: t, idx: i, score: s})
	}
	// Insertion sort descending by score, preserving original order on ties.
	for i := 1; i < len(items); i++ {
		cur := items[i]
		j := i - 1
		for j >= 0 && (items[j].score < cur.score || (items[j].score == cur.score && items[j].idx > cur.idx)) {
			items[j+1] = items[j]
			j--
		}
		items[j+1] = cur
	}
	picked := items[:limit]
	// Restore original order.
	for i := 1; i < len(picked); i++ {
		cur := picked[i]
		j := i - 1
		for j >= 0 && picked[j].idx > cur.idx {
			picked[j+1] = picked[j]
			j--
		}
		picked[j+1] = cur
	}
	out := make([]string, len(picked))
	for i, p := range picked {
		out[i] = p.term
	}
	return out
}

// BuildRetrievalFTSQueries produces a high-precision AND query and a high-recall OR query
// suitable for SQLite FTS5 unicode61 matching on mixed ID–EN natural & technical queries,
// including conservative Indonesian affix expansion and salient-term AND for long queries.
func BuildRetrievalFTSQueries(rawQuery string) (strictAND string, relaxedOR string, terms []string) {
	terms, _ = RetrievalQueryTerms(rawQuery)
	if len(terms) == 0 {
		return "", "", nil
	}
	const maxQueryTerms = 16
	if len(terms) > maxQueryTerms {
		// Preserve both head and tail terms instead of blindly dropping tail entities.
		combined := make([]string, 0, maxQueryTerms)
		combined = append(combined, terms[:8]...)
		combined = append(combined, terms[len(terms)-8:]...)
		terms = combined
	}
	quoted := make([]string, 0, len(terms))
	for _, term := range terms {
		if clause := formatFTSTermClause(term); clause != "" {
			quoted = append(quoted, clause)
		}
	}
	if len(quoted) == 0 {
		return "", "", nil
	}
	if len(quoted) <= 8 {
		strictAND = strings.Join(quoted, " AND ")
	} else {
		salient := selectSalientTerms(terms, 5)
		salientClauses := make([]string, 0, len(salient))
		for _, t := range salient {
			if clause := formatFTSTermClause(t); clause != "" {
				salientClauses = append(salientClauses, clause)
			}
		}
		if len(salientClauses) > 0 {
			strictAND = strings.Join(salientClauses, " AND ")
		}
	}
	relaxedOR = strings.Join(quoted, " OR ")
	return strictAND, relaxedOR, terms
}

// BuildRetrievalNEARQuery builds a SQLite FTS5 NEAR proximity query over the top 2–3
// salient terms so chunks where key terms co-occur closely rank above scattered matches.
func BuildRetrievalNEARQuery(terms []string) string {
	if len(terms) < 2 {
		return ""
	}
	salient := selectSalientTerms(terms, min(3, len(terms)))
	parts := make([]string, 0, len(salient))
	for _, term := range salient {
		safe := strings.ReplaceAll(term, `"`, "")
		if safe == "" {
			continue
		}
		if utf8.RuneCountInString(safe) >= 3 {
			parts = append(parts, `"`+safe+`"*`)
		} else {
			parts = append(parts, `"`+safe+`"`)
		}
	}
	if len(parts) < 2 {
		return ""
	}
	return "NEAR(" + strings.Join(parts, " ") + ", 15)"
}

var holisticScopePhrases = []string{
	"rangkum", "ringkas", "ringaksin", "rangkumin", "ringkasin", "ringkasan", "kesimpulan", "intisari", "poin utama", "poin penting",
	"apa isinya", "isinya apa", "apa isi ini", "apa isi buku", "apa isi pdf", "apa isi catatan", "apa isi dokumen",
	"apa isi board", "apa isi whiteboard", "apa isi workspace", "apa isi peta", "apa isi map",
	"isi buku ini", "isi pdf ini", "isi catatan ini", "isi dokumen ini", "isi board ini", "isi whiteboard ini", "isi workspace ini",
	"bahas apa", "tentang apa", "ini apa", "apa ini",
	"jelaskan ini", "jelasin ini", "review ini", "evaluasi ini", "gambaran besar",
	"mulai dari mana", "belajar dari mana", "urutan belajar", "roadmap belajar", "jalur belajar", "alur belajar",
	"struktur board", "struktur peta", "struktur whiteboard", "struktur workspace",
	"buku ini", "pdf ini", "dokumen ini", "materi ini", "daftar isi", "tiap bab", "per bab", "setiap bab",
	"masing-masing", "masing masing", "tiap chapter", "per chapter", "chapter", "chapters", "chapetr",
	"buatkan kuis", "buat kuis", "flashcard", "sintesis",
	"summarize", "summary", "summarise", "overview", "key points", "main points", "takeaways",
	"table of contents", "toc", "this book", "this pdf", "this document",
	"tl;dr", "tldr", "what is this", "what's this", "what is on this", "explain this", "review this",
	"synthesize", "quiz me", "where do i start", "where should i start", "study path", "learning path", "big picture",
}

var holisticGenericRequestVerbs = map[string]struct{}{
	"jelaskan": {}, "jelasin": {}, "terangkan": {}, "ceritakan": {}, "ceritain": {}, "bantu": {}, "tolong": {},
	"coba": {}, "kasih": {}, "tahu": {}, "tau": {}, "pahami": {}, "memahami": {}, "lihat": {}, "isi": {}, "isinya": {},
	"explain": {}, "describe": {}, "tell": {}, "show": {}, "help": {}, "understand": {}, "please": {},
	"board": {}, "whiteboard": {}, "workspace": {}, "map": {}, "peta": {}, "catatan": {}, "card": {}, "notes": {},
	"buku": {}, "book": {}, "pdf": {}, "dokumen": {}, "document": {}, "bab": {}, "chapter": {}, "halaman": {}, "page": {},
}

var activePageIntentPhrases = []string{
	"halaman ini", "halaman sekarang", "halaman aktif", "halaman yang sedang", "sedang saya buka", "sedang dibuka",
	"page ini", "this page", "current page",
	"kode ini", "code ini", "this code", "paragraf ini", "this paragraph",
	"bagian ini", "section ini", "this section", "baris ini", "di halaman ini",
	"on this page", "di sini", "on screen",
}

var (
	explicitPageRangeRe = regexp.MustCompile(`(?i)\b(?:halaman|hal\.?|pages?|pg\.?|p\.)\s*(\d{1,5})(?:\s*(?:-|–|—|sampai(?:\s+dengan)?|hingga|s/d|to|through)\s*(?:(?:halaman|hal\.?|pages?|pg\.?|p\.)\s*)?(\d{1,5}))?\b`)
	explicitChapterRe   = regexp.MustCompile(`(?i)\b(?:bab|chapter|ch\.?)\s*(\d{1,3})\b`)
)

// ParseExplicitPageRange extracts an explicit 1-based PDF page or page range from a user query
// (e.g., "halaman 250", "hal 250-253", "page 14", "p.250").
func ParseExplicitPageRange(rawQuery string) (startPage, endPage int, ok bool) {
	m := explicitPageRangeRe.FindStringSubmatch(strings.TrimSpace(rawQuery))
	if len(m) < 2 {
		return 0, 0, false
	}
	start, err := strconv.Atoi(m[1])
	if err != nil || start < 1 || start > MaxSourceTextPages {
		return 0, 0, false
	}
	end := start
	if len(m) >= 3 && m[2] != "" {
		if parsedEnd, err2 := strconv.Atoi(m[2]); err2 == nil && parsedEnd >= start && parsedEnd <= MaxSourceTextPages {
			end = min(parsedEnd, start+11)
		}
	}
	return start, end, true
}

// ParseExplicitChapterNumber extracts an explicit chapter/bab number from a user query
// (e.g., "jelaskan bab 9", "summarize chapter 10", "ch. 4").
func ParseExplicitChapterNumber(rawQuery string) (int, bool) {
	m := explicitChapterRe.FindStringSubmatch(strings.TrimSpace(rawQuery))
	if len(m) < 2 {
		return 0, false
	}
	n, err := strconv.Atoi(m[1])
	if err != nil || n < 1 || n > 200 {
		return 0, false
	}
	return n, true
}

var pdfTOCIntentPhrases = []string{
	"daftar isi", "daftar isinya", "daftar siisnya", "daftar siis",
	"daftar bab", "daftar chapter", "susunan bab", "struktur bab", "outline buku",
	"bab apa saja", "bab apa aja", "chapter apa saja", "chapter apa aja",
	"apa aja bab", "apa saja bab", "apa aja daftar", "apa saja daftar",
	"table of contents", "list of chapters", "chapter list", "book outline",
	"what chapters", "what are the chapters",
}

var pdfTOCExcludePhrases = []string{
	"rangkum", "ringkas", "ringaksin", "rangkumin", "ringkasin", "summarize", "summary", "summarise",
	"mulai dari mana", "belajar dari mana", "learning path", "study path", "roadmap", "urutan belajar",
	"kuis", "quiz", "flashcard",
}

var pdfTOCTokenRe = regexp.MustCompile(`(?i)\btoc\b`)

// HasPDFTOCIntent reports whether the user is asking specifically for a PDF book's Table of Contents
// or chapter listing (so retrieval can serve the complete pdf_overview chunk directly without
// loading 8-10 extra sampled chapter pages into prefill).
func HasPDFTOCIntent(rawQuery string) bool {
	lower := strings.ToLower(strings.TrimSpace(rawQuery))
	if lower == "" {
		return false
	}
	if _, _, hasPage := ParseExplicitPageRange(lower); hasPage {
		return false
	}
	if _, hasChap := ParseExplicitChapterNumber(lower); hasChap {
		return false
	}
	for _, excl := range pdfTOCExcludePhrases {
		if strings.Contains(lower, excl) {
			return false
		}
	}
	for _, phrase := range pdfTOCIntentPhrases {
		if strings.Contains(lower, phrase) {
			return true
		}
	}
	return pdfTOCTokenRe.MatchString(lower)
}

// HasActivePageIntent reports whether the user is asking about the specific PDF page currently in view.
func HasActivePageIntent(rawQuery string) bool {
	lower := strings.ToLower(strings.TrimSpace(rawQuery))
	if lower == "" {
		return false
	}
	for _, phrase := range activePageIntentPhrases {
		if strings.Contains(lower, phrase) {
			return true
		}
	}
	return false
}

// HasHolisticScopeIntent reports whether a user question asks for an overview, orientation,
// study path, or summary of the active scope (e.g. "jelaskan saya ini apa ya", "mulai belajar dari mana",
// "summarize this whiteboard") so active boards/maps never fail with empty BM25 keyword hits.
func HasHolisticScopeIntent(rawQuery string) bool {
	lower := strings.ToLower(strings.TrimSpace(rawQuery))
	if lower == "" {
		return false
	}
	for _, phrase := range holisticScopePhrases {
		if strings.Contains(lower, phrase) {
			return true
		}
	}
	// If every token in the query is a stopword or a generic orientation verb/noun
	// (e.g. "jelaskan saya ini apa ya" / "please explain this board"), treat as holistic intent.
	rawTokens := strings.FieldsFunc(lower, func(r rune) bool {
		return r != '_' && !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
	if len(rawTokens) == 0 {
		return false
	}
	for _, tok := range rawTokens {
		if _, isStop := retrievalStopwords[tok]; isStop {
			continue
		}
		if _, isVerb := holisticGenericRequestVerbs[tok]; isVerb {
			continue
		}
		return false
	}
	return true
}

func tokenizeNormalizedWords(text string) []string {
	raw := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return r != '_' && !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
	if len(raw) == 0 {
		return raw
	}
	out := make([]string, 0, len(raw))
	for _, tok := range raw {
		out = append(out, tok)
		// Also emit snake_case sub-segments (>= 3 runes) so queries like "timeout" match
		// compound identifiers like "busy_timeout" or "statement_timeout" cleanly on token boundaries.
		if strings.ContainsRune(tok, '_') {
			for _, part := range strings.Split(tok, "_") {
				if utf8.RuneCountInString(part) >= 3 && part != tok {
					out = append(out, part)
				}
			}
		}
	}
	return out
}

func matchesTokenList(tokens []string, term string) bool {
	if term == "" || len(tokens) == 0 {
		return false
	}
	allowPrefix := utf8.RuneCountInString(term) >= 3
	stem := IndonesianStemVariant(term)
	for _, tok := range tokens {
		if tok == term {
			return true
		}
		if allowPrefix && strings.HasPrefix(tok, term) {
			return true
		}
		if stem != "" && (tok == stem || strings.HasPrefix(tok, stem)) {
			return true
		}
	}
	return false
}

// ComputeTermCoverage computes how many distinct query terms match in the chunk using
// token-boundary matching (exact match, or prefix match for terms >= 3 runes) so short
// terms like "go", "ai", or "db" never falsely match inside unrelated words like "good".
func ComputeTermCoverage(title, headingPath, content string, terms []string) (overall float64, header float64) {
	if len(terms) == 0 {
		return 0, 0
	}
	headerTokens := tokenizeNormalizedWords(title + " " + headingPath)
	bodyTokens := tokenizeNormalizedWords(content)

	matchedAll := 0
	matchedHeader := 0
	for _, term := range terms {
		term = strings.ToLower(strings.TrimSpace(term))
		if term == "" {
			continue
		}
		inHeader := matchesTokenList(headerTokens, term)
		if inHeader {
			matchedHeader++
			matchedAll++
			continue
		}
		if matchesTokenList(bodyTokens, term) {
			matchedAll++
		}
	}
	denom := float64(len(terms))
	return float64(matchedAll) / denom, float64(matchedHeader) / denom
}
