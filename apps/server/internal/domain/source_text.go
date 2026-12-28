package domain

// MaxSourceTextBytes bounds extracted source text stored for search (per Source card).
const MaxSourceTextBytes = 2 << 20

// MaxSourceTextPages bounds the page count accepted with extracted text.
const MaxSourceTextPages = 20000

// MaxSourceTextOutlineItems bounds embedded PDF Table of Contents entries stored per document.
const MaxSourceTextOutlineItems = 600

// SourceTextPage stores extracted text for a single 1-based page of a Source document.
type SourceTextPage struct {
	Page int    `json:"page"`
	Text string `json:"text"`
}

// SourceTextOutlineItem stores one entry from a PDF's Table of Contents (bookmark tree).
type SourceTextOutlineItem struct {
	Title string `json:"title"`
	Page  int    `json:"page"`
	Level int    `json:"level,omitempty"`
}

// SourceText is the extracted-text projection of a Source card's managed file.
type SourceText struct {
	NoteID       string `json:"noteId"`
	AssetID      string `json:"assetId"`
	SourceSHA256 string `json:"sourceSha256"`
	PageCount    int    `json:"pageCount"`
	// Indexed is true when text has been stored for AssetID, even if the file has no text layer.
	Indexed bool `json:"indexed"`
	// Current is true when the stored text was extracted from the asset's current bytes.
	Current bool `json:"current"`
	// HasPages is true when per-page text boundaries were stored alongside flat text.
	HasPages bool `json:"hasPages"`
	// HasOutline is true when a PDF Table of Contents outline was stored alongside pages.
	HasOutline bool `json:"hasOutline,omitempty"`
	// EmbeddingTotalChunks / EmbeddingReadyChunks report semantic vector coverage when a local embedder is active.
	EmbeddingTotalChunks int    `json:"embeddingTotalChunks,omitempty"`
	EmbeddingReadyChunks int    `json:"embeddingReadyChunks,omitempty"`
	UpdatedAt            string `json:"updatedAt,omitempty"`
}

type PutSourceTextRequest struct {
	AssetID   string                  `json:"assetId"`
	PageCount int                     `json:"pageCount"`
	Text      string                  `json:"text"`
	Pages     []SourceTextPage        `json:"pages,omitempty"`
	Outline   []SourceTextOutlineItem `json:"outline,omitempty"`
}

// NoteSourceText is the stored projection carried by library backups, so a restore keeps
// PDF text searchable without re-opening every Source card.
type NoteSourceText struct {
	NoteID       string                  `json:"noteId"`
	AssetID      string                  `json:"assetId"`
	SourceSHA256 string                  `json:"sourceSha256"`
	PageCount    int                     `json:"pageCount"`
	Text         string                  `json:"text"`
	Pages        []SourceTextPage        `json:"pages,omitempty"`
	Outline      []SourceTextOutlineItem `json:"outline,omitempty"`
	UpdatedAt    string                  `json:"updatedAt"`
}

// ValidNoteSourceText checks a backup row's shape; the note reference is checked by the caller.
func ValidNoteSourceText(value NoteSourceText) bool {
	return ValidID(value.NoteID, MaxNoteIDLength) &&
		ValidSourceTextRequest(PutSourceTextRequest{
			AssetID:   value.AssetID,
			PageCount: value.PageCount,
			Text:      value.Text,
			Pages:     value.Pages,
			Outline:   value.Outline,
		}) &&
		IsValidSHA256Hex(value.SourceSHA256) && value.UpdatedAt != ""
}

// ValidSourceTextRequest checks bounds without touching storage.
func ValidSourceTextRequest(req PutSourceTextRequest) bool {
	if !ValidID(req.AssetID, MaxAssetIDLength) ||
		req.PageCount < 0 || req.PageCount > MaxSourceTextPages ||
		len(req.Text) > MaxSourceTextBytes {
		return false
	}
	if len(req.Pages) > MaxSourceTextPages || len(req.Outline) > MaxSourceTextOutlineItems {
		return false
	}
	pageBytes := 0
	prevPage := 0
	for _, p := range req.Pages {
		if p.Page < 1 || p.Page > MaxSourceTextPages || p.Page <= prevPage {
			return false
		}
		if req.PageCount > 0 && p.Page > req.PageCount {
			return false
		}
		pageBytes += len(p.Text)
		if pageBytes > MaxSourceTextBytes {
			return false
		}
		prevPage = p.Page
	}
	for _, item := range req.Outline {
		if item.Page < 0 || item.Page > MaxSourceTextPages || item.Level < 0 || item.Level > 12 {
			return false
		}
		if len(item.Title) > 512 {
			return false
		}
	}
	return true
}
