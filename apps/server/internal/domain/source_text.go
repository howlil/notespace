package domain

// MaxSourceTextBytes bounds extracted source text stored for search (per Source card).
const MaxSourceTextBytes = 2 << 20

// MaxSourceTextPages bounds the page count accepted with extracted text.
const MaxSourceTextPages = 20000

// SourceText is the extracted-text projection of a Source card's managed file.
type SourceText struct {
	NoteID       string `json:"noteId"`
	AssetID      string `json:"assetId"`
	SourceSHA256 string `json:"sourceSha256"`
	PageCount    int    `json:"pageCount"`
	// Indexed is true when text has been stored for AssetID, even if the file has no text layer.
	Indexed bool `json:"indexed"`
	// Current is true when the stored text was extracted from the asset's current bytes.
	Current   bool   `json:"current"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}

type PutSourceTextRequest struct {
	AssetID   string `json:"assetId"`
	PageCount int    `json:"pageCount"`
	Text      string `json:"text"`
}

// NoteSourceText is the stored projection carried by library backups, so a restore keeps
// PDF text searchable without re-opening every Source card.
type NoteSourceText struct {
	NoteID       string `json:"noteId"`
	AssetID      string `json:"assetId"`
	SourceSHA256 string `json:"sourceSha256"`
	PageCount    int    `json:"pageCount"`
	Text         string `json:"text"`
	UpdatedAt    string `json:"updatedAt"`
}

// ValidNoteSourceText checks a backup row's shape; the note reference is checked by the caller.
func ValidNoteSourceText(value NoteSourceText) bool {
	return ValidID(value.NoteID, MaxNoteIDLength) &&
		ValidSourceTextRequest(PutSourceTextRequest{AssetID: value.AssetID, PageCount: value.PageCount, Text: value.Text}) &&
		IsValidSHA256Hex(value.SourceSHA256) && value.UpdatedAt != ""
}

// ValidSourceTextRequest checks bounds without touching storage.
func ValidSourceTextRequest(req PutSourceTextRequest) bool {
	return ValidID(req.AssetID, MaxAssetIDLength) &&
		req.PageCount >= 0 && req.PageCount <= MaxSourceTextPages &&
		len(req.Text) <= MaxSourceTextBytes
}
