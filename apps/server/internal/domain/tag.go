package domain

import (
	"encoding/json"
	"strings"
	"unicode"
	"unicode/utf8"
)

const MaxTagNameRunes = 64

type Tag struct {
	ID                string  `json:"id"`
	ParentID          *string `json:"parentId"`
	Name              string  `json:"name"`
	NormalizedKey     string  `json:"normalizedKey"`
	DefaultTemplateID *string `json:"defaultTemplateId,omitempty"`
	CreatedAt         string  `json:"createdAt"`
	UpdatedAt         string  `json:"updatedAt"`
}

type UpdateTagRequest struct {
	Name              *string        `json:"name,omitempty"`
	ParentID          OptionalString `json:"parentId"`
	DefaultTemplateID OptionalString `json:"defaultTemplateId"`
}

type NoteTag struct {
	NoteID    string `json:"noteId"`
	TagID     string `json:"tagId"`
	CreatedAt string `json:"createdAt"`
}

type BatchNoteTagsRequest struct {
	NoteIDs      []string `json:"noteIds"`
	AddTagIDs    []string `json:"addTagIds,omitempty"`
	RemoveTagIDs []string `json:"removeTagIds,omitempty"`
}

type BatchTagPropertyValuesRequest struct {
	NoteIDs    []string        `json:"noteIds"`
	PropertyID string          `json:"propertyId"`
	Value      json.RawMessage `json:"value"`
}

// NormalizeTagKey returns the canonical case-folded lookup key for a tag name.
func NormalizeTagKey(name string) string {
	return strings.ToLower(strings.TrimSpace(name))
}

// ValidateTagName trims and validates a tag display name, returning the
// trimmed name and its normalized key.
func ValidateTagName(name string) (string, string, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" || !utf8.ValidString(trimmed) || utf8.RuneCountInString(trimmed) > MaxTagNameRunes {
		return "", "", ErrTagInvalid
	}
	for _, r := range trimmed {
		if unicode.IsControl(r) {
			return "", "", ErrTagInvalid
		}
	}
	return trimmed, NormalizeTagKey(trimmed), nil
}

// ValidateTag validates a persisted or backed-up Tag record.
func ValidateTag(tag Tag) error {
	if !ValidID(tag.ID, MaxIDLength) || tag.CreatedAt == "" || tag.UpdatedAt == "" {
		return ErrTagInvalid
	}
	if tag.ParentID != nil {
		parent := strings.TrimSpace(*tag.ParentID)
		if !ValidID(parent, MaxIDLength) || parent == tag.ID {
			return ErrTagInvalid
		}
	}
	trimmed, key, err := ValidateTagName(tag.Name)
	if err != nil || tag.Name != trimmed || tag.NormalizedKey != key {
		return ErrTagInvalid
	}
	return nil
}

type TagPropertyOption struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Color string `json:"color"`
}

type TagProperty struct {
	ID        string              `json:"id"`
	TagID     string              `json:"tagId"`
	Name      string              `json:"name"`
	Kind      string              `json:"kind"`
	Options   []TagPropertyOption `json:"options"`
	Config    json.RawMessage     `json:"config,omitempty"`
	SortOrder int                 `json:"sortOrder"`
	CreatedAt string              `json:"createdAt"`
	UpdatedAt string              `json:"updatedAt"`
}

type CardPropertyValue struct {
	NoteID     string          `json:"noteId"`
	PropertyID string          `json:"propertyId"`
	Value      json.RawMessage `json:"value"`
	UpdatedAt  string          `json:"updatedAt"`
}

type TagView struct {
	ID                string              `json:"id"`
	TagID             string              `json:"tagId"`
	Name              string              `json:"name"`
	Kind              string              `json:"kind"`
	GroupByPropertyID string              `json:"groupByPropertyId"`
	Filter            json.RawMessage     `json:"filter"`
	Sort              json.RawMessage     `json:"sort"`
	HiddenColumns     []string            `json:"hiddenColumns"`
	CardOrder         map[string][]string `json:"cardOrder"`
	DisplayConfig     json.RawMessage     `json:"displayConfig,omitempty"`
	SortOrder         int                 `json:"sortOrder"`
	CreatedAt         string              `json:"createdAt"`
	UpdatedAt         string              `json:"updatedAt"`
}

type TagFilterRule struct {
	ID       string `json:"id,omitempty"`
	Field    string `json:"field"`
	Operator string `json:"operator"`
	Value    string `json:"value,omitempty"`
}

type TagFilterGroup struct {
	Conjunction string          `json:"conjunction"`
	Rules       []TagFilterRule `json:"rules"`
	// UTCOffsetMinutes places created/updated timestamps on the viewer's calendar day
	// for date comparisons. It comes from the request, never from a stored view.
	UTCOffsetMinutes int `json:"-"`
}

type TagSortRule struct {
	ID        string `json:"id,omitempty"`
	Field     string `json:"field"`
	Direction string `json:"direction"`
}

type TagDatabaseQuery struct {
	Offset             int
	Limit              int
	IncludeDescendants bool
	Filter             *TagFilterGroup
	Sort               []TagSortRule
}

type TagDatabase struct {
	Tag        Tag                 `json:"tag"`
	Properties []TagProperty       `json:"properties"`
	Views      []TagView           `json:"views"`
	Cards      []NoteSummary       `json:"cards"`
	Values     []CardPropertyValue `json:"values"`
	TotalCards int                 `json:"totalCards"`
	HasMore    bool                `json:"hasMore"`
}

type NotePropertyDisplay struct {
	PropertyID   string              `json:"propertyId"`
	TagID        string              `json:"tagId"`
	PropertyName string              `json:"propertyName"`
	Kind         string              `json:"kind"`
	Options      []TagPropertyOption `json:"options"`
	Value        json.RawMessage     `json:"value"`
}

type NotePropertiesResponse struct {
	Properties []TagProperty       `json:"properties"`
	Values     []CardPropertyValue `json:"values"`
}

type CreateTagPropertyRequest struct {
	Name    string              `json:"name"`
	Kind    string              `json:"kind"`
	Options []TagPropertyOption `json:"options,omitempty"`
	Config  json.RawMessage     `json:"config,omitempty"`
}

type UpdateTagPropertyRequest struct {
	Name      *string              `json:"name,omitempty"`
	Kind      *string              `json:"kind,omitempty"`
	Options   *[]TagPropertyOption `json:"options,omitempty"`
	Config    *json.RawMessage     `json:"config,omitempty"`
	SortOrder *int                 `json:"sortOrder,omitempty"`
}

type CreateTagViewRequest struct {
	Name              string              `json:"name"`
	Kind              string              `json:"kind"`
	GroupByPropertyID string              `json:"groupByPropertyId,omitempty"`
	CardOrder         map[string][]string `json:"cardOrder,omitempty"`
	DisplayConfig     json.RawMessage     `json:"displayConfig,omitempty"`
}

type UpdateTagViewRequest struct {
	Name              *string              `json:"name,omitempty"`
	Kind              *string              `json:"kind,omitempty"`
	GroupByPropertyID *string              `json:"groupByPropertyId,omitempty"`
	Filter            *json.RawMessage     `json:"filter,omitempty"`
	Sort              *json.RawMessage     `json:"sort,omitempty"`
	HiddenColumns     *[]string            `json:"hiddenColumns,omitempty"`
	CardOrder         *map[string][]string `json:"cardOrder,omitempty"`
	DisplayConfig     *json.RawMessage     `json:"displayConfig,omitempty"`
	SortOrder         *int                 `json:"sortOrder,omitempty"`
}

func ValidTagPropertyKind(kind string) bool {
	switch kind {
	case "text", "number", "select", "multi_select", "date", "checkbox", "url", "phone", "email", "relation", "rollup", "formula":
		return true
	default:
		return false
	}
}

func ValidTagViewKind(kind string) bool {
	switch kind {
	case "table", "kanban", "gallery", "list":
		return true
	default:
		return false
	}
}

func ValidateTagPropertyName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" || !utf8.ValidString(trimmed) || utf8.RuneCountInString(trimmed) > MaxTagNameRunes {
		return "", ErrTagInvalid
	}
	for _, r := range trimmed {
		if unicode.IsControl(r) {
			return "", ErrTagInvalid
		}
	}
	return trimmed, nil
}
