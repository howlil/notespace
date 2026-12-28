package domain

import (
	"encoding/json"
	"math"
	"unicode/utf8"
)

const (
	NoteKindNote      = "note"
	NoteKindJournal   = "journal"
	NoteKindSource    = "source"
	NoteKindHighlight = "highlight"
)

func ValidNoteKind(kind string) bool {
	switch kind {
	case NoteKindNote, NoteKindJournal, NoteKindSource, NoteKindHighlight:
		return true
	default:
		return false
	}
}

func NormalizeNoteKind(kind string) string {
	if kind == "" {
		return NoteKindNote
	}
	return kind
}

type Note struct {
	ID            string          `json:"id"`
	SchemaVersion int             `json:"schemaVersion"`
	Kind          string          `json:"kind"`
	Revision      int             `json:"revision"`
	Document      json.RawMessage `json:"document"`
	CreatedAt     string          `json:"createdAt"`
	UpdatedAt     string          `json:"updatedAt"`
	DeletedAt     string          `json:"deletedAt,omitempty"`
}

type NoteRevision struct {
	ID        int64           `json:"id"`
	NoteID    string          `json:"noteId"`
	Revision  int             `json:"revision"`
	Label     string          `json:"label"`
	Excerpt   string          `json:"excerpt"`
	Document  json.RawMessage `json:"document"`
	CreatedAt string          `json:"createdAt"`
}

type NoteInstance struct {
	ID          string  `json:"id"`
	NoteID      string  `json:"noteId"`
	WorkspaceID string  `json:"workspaceId"`
	ElementID   string  `json:"elementId"`
	X           float64 `json:"x"`
	Y           float64 `json:"y"`
	Width       float64 `json:"width"`
	Height      float64 `json:"height"`
	Compact     bool    `json:"compact"`
	CreatedAt   string  `json:"createdAt"`
	UpdatedAt   string  `json:"updatedAt"`
}

type CreateNoteInstanceRequest struct {
	ClientRequestID       string          `json:"clientRequestId"`
	ClientNoteID          string          `json:"clientNoteId"`
	ClientInstanceID      string          `json:"clientInstanceId"`
	ExistingNoteID        string          `json:"existingNoteId,omitempty"`
	ElementID             string          `json:"elementId"`
	ExpectedCanvasVersion int             `json:"expectedCanvasVersion"`
	Kind                  string          `json:"kind,omitempty"`
	Document              json.RawMessage `json:"document,omitempty"`
	Canvas                CanvasSnapshot  `json:"canvas"`
	X                     float64         `json:"x"`
	Y                     float64         `json:"y"`
	Width                 float64         `json:"width"`
	Height                float64         `json:"height"`
	Compact               bool            `json:"compact"`
}

type CreateNoteInstanceResult struct {
	Note     Note         `json:"note"`
	Instance NoteInstance `json:"instance"`
	Canvas   CanvasState  `json:"canvas"`
}

type CreateNoteRequest struct {
	Kind     string          `json:"kind,omitempty"`
	Document json.RawMessage `json:"document,omitempty"`
}

type UpdateNoteRequest struct {
	Document         json.RawMessage `json:"document"`
	ExpectedRevision int             `json:"expectedRevision"`
}

type DeleteNoteInstanceRequest struct {
	ExpectedCanvasVersion int            `json:"expectedCanvasVersion"`
	Canvas                CanvasSnapshot `json:"canvas"`
}

type BatchTrashNotesRequest struct {
	NoteIDs []string `json:"noteIds"`
}

type NoteListQuery struct {
	Query          string
	Kind           string
	Placed         string
	Unplaced       bool
	WorkspaceID    string
	TagIDs         []string
	Scope          string
	SelectedNoteID string
	Sort           string
	// Filter narrows the list by created/updated day, title and tag properties,
	// with the Tag Database rule semantics. Nil means no rule filter.
	Filter *TagFilterGroup
	Offset int
	Limit  int
}

type NoteSummary struct {
	ID             string   `json:"id"`
	Kind           string   `json:"kind"`
	Label          string   `json:"label"`
	Excerpt        string   `json:"excerpt"`
	PlacementCount int      `json:"placementCount"`
	WorkspaceIDs   []string `json:"workspaceIds"`
	Tags           []Tag    `json:"tags,omitempty"`
	RelatedReason  string   `json:"relatedReason,omitempty"`
	IsEmpty        bool     `json:"isEmpty"`
	CreatedAt      string   `json:"createdAt"`
	UpdatedAt      string   `json:"updatedAt"`
}

type NoteListResult struct {
	Notes   []NoteSummary `json:"notes"`
	Total   int           `json:"total"`
	HasMore bool          `json:"hasMore"`
}

type NotePlacementInfo struct {
	InstanceID     string `json:"instanceId"`
	WorkspaceID    string `json:"workspaceId"`
	WorkspaceTitle string `json:"workspaceTitle"`
	ElementID      string `json:"elementId"`
	Compact        bool   `json:"compact"`
}

type NoteBacklinkInfo struct {
	NoteID         string `json:"noteId"`
	Label          string `json:"label"`
	WorkspaceID    string `json:"workspaceId"`
	WorkspaceTitle string `json:"workspaceTitle"`
	Kind           string `json:"kind"`
	Excerpt        string `json:"excerpt,omitempty"`
	SourceBlockID  string `json:"sourceBlockId,omitempty"`
	TargetBlockID  string `json:"targetBlockId,omitempty"`
}

type NoteOutgoingRefInfo struct {
	NoteID        string `json:"noteId"`
	Label         string `json:"label"`
	Excerpt       string `json:"excerpt,omitempty"`
	Kind          string `json:"kind"`
	Unresolved    bool   `json:"unresolved"`
	SourceBlockID string `json:"sourceBlockId,omitempty"`
	TargetBlockID string `json:"targetBlockId,omitempty"`
}

type NoteInfo struct {
	NoteID     string                `json:"noteId"`
	Placements []NotePlacementInfo   `json:"placements"`
	Backlinks  []NoteBacklinkInfo    `json:"backlinks"`
	Outgoing   []NoteOutgoingRefInfo `json:"outgoing"`
	Tags       []Tag                 `json:"tags"`
}

type TrashedNote struct {
	ID             string `json:"id"`
	Kind           string `json:"kind"`
	Label          string `json:"label"`
	Excerpt        string `json:"excerpt"`
	DeletedAt      string `json:"deletedAt"`
	PlacementCount int    `json:"placementCount"`
}

type NoteHighlightRect struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

type NoteHighlight struct {
	ID               string              `json:"id"`
	SourceNoteID     string              `json:"sourceNoteId"`
	HighlightNoteID  string              `json:"highlightNoteId"`
	Kind             string              `json:"kind"`
	Color            string              `json:"color"`
	Page             int                 `json:"page"`
	Rects            []NoteHighlightRect `json:"rects"`
	TimestampSeconds float64             `json:"timestampSeconds"`
	Quote            string              `json:"quote"`
	CropAssetSrc     string              `json:"cropAssetSrc"`
	SourceAssetID    string              `json:"sourceAssetId,omitempty"`
	SourceSHA256     string              `json:"sourceSha256,omitempty"`
	QuotePrefix      string              `json:"quotePrefix,omitempty"`
	QuoteSuffix      string              `json:"quoteSuffix,omitempty"`
	// SourceRevision is derived on read, never stored: "" (legacy, no revision pinned),
	// "current", "changed" (asset bytes differ from the pinned sha256) or "missing".
	SourceRevision string `json:"sourceRevision,omitempty"`
	// SourceState is derived on read in the Highlights overview: "" (available),
	// "trashed" (source card in Trash, restorable) or "missing" (source permanently
	// deleted; only the highlight card with its excerpt and annotation remains).
	SourceState string `json:"sourceState,omitempty"`
	Label       string `json:"label"`
	Excerpt     string `json:"excerpt"`
	CreatedAt   string `json:"createdAt"`
}

type CreateNoteHighlightRequest struct {
	Kind             string              `json:"kind"`
	Color            string              `json:"color,omitempty"`
	Page             int                 `json:"page,omitempty"`
	Rects            []NoteHighlightRect `json:"rects,omitempty"`
	TimestampSeconds float64             `json:"timestampSeconds,omitempty"`
	Quote            string              `json:"quote,omitempty"`
	Annotation       string              `json:"annotation,omitempty"`
	CropAssetSrc     string              `json:"cropAssetSrc,omitempty"`
	// SourceAssetID names the managed asset the anchor was made on; the server
	// pins its current sha256 as the source revision. QuotePrefix/QuoteSuffix are
	// bounded page-text context around Quote.
	SourceAssetID string          `json:"sourceAssetId,omitempty"`
	QuotePrefix   string          `json:"quotePrefix,omitempty"`
	QuoteSuffix   string          `json:"quoteSuffix,omitempty"`
	Document      json.RawMessage `json:"document,omitempty"`
}

type CreateNoteHighlightResult struct {
	Highlight NoteHighlight `json:"highlight"`
	Note      Note          `json:"note"`
}

type UpdateNoteHighlightRequest struct {
	Color string `json:"color"`
}

type HighlightSourceSummary struct {
	SourceNoteID   string `json:"sourceNoteId"`
	SourceKind     string `json:"sourceKind"`
	Label          string `json:"label"`
	MediaType      string `json:"mediaType"`
	HighlightCount int    `json:"highlightCount"`
	UpdatedAt      string `json:"updatedAt"`
	// State is "" (available), "trashed" or "missing" (see NoteHighlight.SourceState).
	State string `json:"state,omitempty"`
}

type HighlightsOverview struct {
	Sources    []HighlightSourceSummary `json:"sources"`
	Highlights []NoteHighlight          `json:"highlights"`
}

const MaxBatchGetNoteIDs = 200

type BatchGetNotesRequest struct {
	IDs []string `json:"ids"`
}

type BatchGetNotesResponse struct {
	Notes      []Note   `json:"notes"`
	MissingIDs []string `json:"missingIds"`
}

// MaxHighlightAnchorContextRunes bounds quote prefix/suffix stored with an anchor.
const MaxHighlightAnchorContextRunes = 160

// ValidHighlightAnchorContext reports whether value fits the bounded anchor context.
func ValidHighlightAnchorContext(value string) bool {
	return utf8.RuneCountInString(value) <= MaxHighlightAnchorContextRunes
}

func ValidNoteHighlightKind(kind string) bool {
	switch kind {
	case "text", "area", "timestamp":
		return true
	default:
		return false
	}
}

func ValidNoteHighlightColor(color string) bool {
	switch color {
	case "yellow", "red", "orange", "green", "blue", "purple", "pink":
		return true
	default:
		return false
	}
}

func ValidateGeometry(x, y, width, height float64) bool {
	return !math.IsNaN(x) && !math.IsNaN(y) && !math.IsNaN(width) && !math.IsNaN(height) &&
		!math.IsInf(x, 0) && !math.IsInf(y, 0) && !math.IsInf(width, 0) && !math.IsInf(height, 0) &&
		width >= 160 && width <= 10000 && height >= 48 && height <= 10000
}

func ValidateNote(value Note) error {
	if !ValidID(value.ID, MaxNoteIDLength) || value.SchemaVersion != NoteSchemaVersion || value.Revision < 1 || value.CreatedAt == "" || value.UpdatedAt == "" {
		return ErrNoteInvalid
	}
	if value.Kind != "" && !ValidNoteKind(value.Kind) {
		return ErrNoteInvalid
	}
	if _, err := ParseDocument(value.Document); err != nil {
		return ErrNoteInvalid
	}
	return nil
}

func ValidateNoteInstance(value NoteInstance, workspaceID string) error {
	if !ValidID(value.ID, MaxInstanceIDLength) || !ValidID(value.NoteID, MaxNoteIDLength) ||
		!ValidID(value.WorkspaceID, MaxNoteIDLength) || value.WorkspaceID != workspaceID ||
		!ValidID(value.ElementID, MaxInstanceIDLength) || !ValidateGeometry(value.X, value.Y, value.Width, value.Height) ||
		value.CreatedAt == "" || value.UpdatedAt == "" {
		return ErrNoteInvalid
	}
	return nil
}
