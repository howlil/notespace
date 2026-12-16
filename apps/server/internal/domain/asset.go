package domain

import (
	"bytes"
	"io"
	"mime"
	"strings"
)

const ExternalizeAssetThresholdBytes int64 = 256 * 1024

type StoredAsset struct {
	ID          string
	WorkspaceID string
	MimeType    string
	Data        []byte
	BlobSHA256  string
	ByteSize    int64
	CreatedAt   string
}

type AssetStream struct {
	ID          string
	WorkspaceID string
	MimeType    string
	CreatedAt   string
	Size        int64
	Reader      io.ReadSeekCloser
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

// IsMediaMimeType reports whether value is an allowed PDF, audio, or video MIME type.
func IsMediaMimeType(value string) bool {
	mediaType, _, err := mime.ParseMediaType(strings.TrimSpace(value))
	if err != nil {
		return false
	}
	return allowedMediaMimeTypes[strings.ToLower(mediaType)]
}

// ShouldExternalizeAsset returns true for PDF/audio/video assets or any asset > 256 KiB.
func ShouldExternalizeAsset(mimeType string, size int64) bool {
	return !IsImageMimeType(mimeType) || size > ExternalizeAssetThresholdBytes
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

// ValidateAssetHeader validates streaming asset metadata and header bytes without
// requiring the entire payload to be buffered in memory.
func ValidateAssetHeader(id, workspaceID, mimeType string, sample []byte, size int64) (string, error) {
	id = strings.TrimSpace(id)
	workspaceID = strings.TrimSpace(workspaceID)
	if !ValidID(id, MaxAssetIDLength) || !ValidID(workspaceID, MaxAssetIDLength) || size <= 0 || looksLikeMarkupDocument(sample) {
		return "", ErrAssetInvalid
	}
	return NormalizeAssetMimeType(mimeType)
}

// IsValidSHA256Hex reports whether value is a 64-char lowercase hex SHA-256 digest.
func IsValidSHA256Hex(value string) bool {
	if len(value) != 64 {
		return false
	}
	for _, c := range value {
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func NormalizeStoredAsset(value StoredAsset) (StoredAsset, error) {
	value.ID = strings.TrimSpace(value.ID)
	value.WorkspaceID = strings.TrimSpace(value.WorkspaceID)
	value.BlobSHA256 = strings.TrimSpace(value.BlobSHA256)
	externalized := len(value.Data) == 0 && IsValidSHA256Hex(value.BlobSHA256) && value.ByteSize > 0
	if !ValidID(value.ID, MaxAssetIDLength) || !ValidID(value.WorkspaceID, MaxAssetIDLength) {
		return StoredAsset{}, ErrAssetInvalid
	}
	if !externalized && (len(value.Data) == 0 || looksLikeMarkupDocument(value.Data)) {
		return StoredAsset{}, ErrAssetInvalid
	}
	mediaType, err := NormalizeAssetMimeType(value.MimeType)
	if err != nil {
		return StoredAsset{}, err
	}
	value.MimeType = mediaType
	if value.ByteSize == 0 {
		value.ByteSize = int64(len(value.Data))
	}
	return value, nil
}
