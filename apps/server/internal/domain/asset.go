package domain

import (
	"bytes"
	"mime"
	"strings"
)

type StoredAsset struct {
	ID          string
	WorkspaceID string
	MimeType    string
	Data        []byte
	CreatedAt   string
}

var allowedMediaMimeTypes = map[string]bool{
	"application/pdf": true,
	"audio/mpeg":      true,
	"audio/mp4":       true,
	"audio/ogg":       true,
	"audio/wav":       true,
	"audio/webm":      true,
	"audio/flac":      true,
	"audio/aac":       true,
	"video/mp4":       true,
	"video/webm":      true,
	"video/ogg":       true,
	"video/quicktime": true,
}

// IsImageMimeType reports whether value is a safe raster image MIME type.
func IsImageMimeType(value string) bool {
	mediaType, _, err := mime.ParseMediaType(strings.TrimSpace(value))
	if err != nil {
		return false
	}
	lower := strings.ToLower(mediaType)
	return strings.HasPrefix(lower, "image/") &&
		!strings.HasPrefix(lower, "image/svg") &&
		!strings.HasPrefix(lower, "image/xml") &&
		!strings.HasPrefix(lower, "image/html") &&
		!strings.HasSuffix(lower, "+xml") &&
		!strings.HasSuffix(lower, "+html")
}

// NormalizeAssetMimeType accepts raster image MIME types and safe media/document
// MIME types used by durable assets. SVG/XML/HTML are rejected because assets
// may be served inline.
func NormalizeAssetMimeType(value string) (string, error) {
	mediaType, _, err := mime.ParseMediaType(strings.TrimSpace(value))
	if err != nil {
		return "", ErrAssetInvalid
	}
	lower := strings.ToLower(mediaType)
	if IsImageMimeType(lower) || allowedMediaMimeTypes[lower] {
		return mediaType, nil
	}
	return "", ErrAssetInvalid
}

func looksLikeMarkupDocument(data []byte) bool {
	sample := data
	if len(sample) > 512 {
		sample = sample[:512]
	}
	trimmed := bytes.ToLower(bytes.TrimSpace(sample))
	for _, prefix := range [][]byte{
		[]byte("<svg"),
		[]byte("<?xml"),
		[]byte("<!doctype"),
		[]byte("<html"),
		[]byte("<script"),
	} {
		if bytes.HasPrefix(trimmed, prefix) {
			return true
		}
	}
	return false
}

func NormalizeStoredAsset(value StoredAsset) (StoredAsset, error) {
	value.ID = strings.TrimSpace(value.ID)
	value.WorkspaceID = strings.TrimSpace(value.WorkspaceID)
	if !ValidID(value.ID, MaxAssetIDLength) || !ValidID(value.WorkspaceID, MaxAssetIDLength) || len(value.Data) == 0 || looksLikeMarkupDocument(value.Data) {
		return StoredAsset{}, ErrAssetInvalid
	}
	mediaType, err := NormalizeAssetMimeType(value.MimeType)
	if err != nil {
		return StoredAsset{}, err
	}
	value.MimeType = mediaType
	return value, nil
}
