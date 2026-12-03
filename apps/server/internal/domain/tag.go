package domain

import (
	"encoding/json"
	"strings"
	"unicode"
	"unicode/utf8"
)

const MaxTagNameRunes = 64

type Tag struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	NormalizedKey string `json:"normalizedKey"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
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
	ID                string          `json:"id"`
	TagID             string          `json:"tagId"`
	Name              string          `json:"name"`
	Kind              string          `json:"kind"`
	GroupByPropertyID string          `json:"groupByPropertyId"`
	Filter            json.RawMessage `json:"filter"`
	Sort              json.RawMessage `json:"sort"`
	HiddenColumns     []string        `json:"hiddenColumns"`
	SortOrder         int             `json:"sortOrder"`
	CreatedAt         string          `json:"createdAt"`
	UpdatedAt         string          `json:"updatedAt"`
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
}

type UpdateTagPropertyRequest struct {
	Name      *string              `json:"name,omitempty"`
	Kind      *string              `json:"kind,omitempty"`
	Options   *[]TagPropertyOption `json:"options,omitempty"`
	SortOrder *int                 `json:"sortOrder,omitempty"`
}

type CreateTagViewRequest struct {
	Name              string `json:"name"`
	Kind              string `json:"kind"`
	GroupByPropertyID string `json:"groupByPropertyId,omitempty"`
}

type UpdateTagViewRequest struct {
	Name              *string          `json:"name,omitempty"`
	Kind              *string          `json:"kind,omitempty"`
	GroupByPropertyID *string          `json:"groupByPropertyId,omitempty"`
	Filter            *json.RawMessage `json:"filter,omitempty"`
	Sort              *json.RawMessage `json:"sort,omitempty"`
	HiddenColumns     *[]string        `json:"hiddenColumns,omitempty"`
	SortOrder         *int             `json:"sortOrder,omitempty"`
}

func ValidTagPropertyKind(kind string) bool {
	switch kind {
	case "text", "number", "select", "multi_select", "date", "checkbox", "url", "phone", "email", "relation":
		return true
	default:
		return false
	}
}

func ValidTagViewKind(kind string) bool {
	return kind == "table" || kind == "kanban"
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
