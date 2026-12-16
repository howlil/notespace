package handler

import (
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
)

const (
	maxAssetBytes          = 8 << 20
	maxNoteMediaAssetBytes = 512 << 20
)

func (h *Handler) PutAsset(w http.ResponseWriter, r *http.Request) {
	workspaceID, assetID := r.PathValue("id"), r.PathValue("assetId")
	if !domain.ValidID(assetID, domain.MaxAssetIDLength) {
		transport.Fail(w, domain.ErrAssetInvalid)
		return
	}
	mediaType, err := domain.NormalizeAssetMimeType(r.Header.Get("Content-Type"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	limit := int64(maxAssetBytes)
	if domain.IsMediaMimeType(mediaType) {
		limit = maxNoteMediaAssetBytes
	}
	limited := http.MaxBytesReader(w, r.Body, limit)
	if _, err := h.deps.Library.PutAssetStream(r.Context(), workspaceID, assetID, mediaType, limited); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			transport.SendJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "Asset exceeds size limit"})
			return
		}
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}

func (h *Handler) PutNoteAsset(w http.ResponseWriter, r *http.Request) {
	noteID, assetID := r.PathValue("id"), r.PathValue("assetId")
	if !domain.ValidID(assetID, domain.MaxAssetIDLength) {
		transport.Fail(w, domain.ErrAssetInvalid)
		return
	}
	mediaType, err := domain.NormalizeAssetMimeType(r.Header.Get("Content-Type"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	limited := http.MaxBytesReader(w, r.Body, maxNoteMediaAssetBytes)
	stored, err := h.deps.Library.PutNoteAssetStream(r.Context(), noteID, assetID, mediaType, limited)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			transport.SendJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "Asset exceeds the 512 MiB asset limit"})
			return
		}
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, map[string]string{
		"src": "/api/workspaces/" + url.PathEscape(stored.WorkspaceID) + "/assets/" + url.PathEscape(stored.ID),
	})
}

func (h *Handler) GetAsset(w http.ResponseWriter, r *http.Request) {
	stream, err := h.deps.Library.OpenAsset(r.Context(), r.PathValue("id"), r.PathValue("assetId"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	defer func() { _ = stream.Reader.Close() }()

	if _, err := domain.NormalizeAssetMimeType(stream.MimeType); err != nil {
		w.Header().Set("Content-Security-Policy", "sandbox")
		w.Header().Set("Content-Disposition", "attachment")
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Type", stream.MimeType)
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("X-Notespace-Created-At", stream.CreatedAt)
	w.Header().Set("Cache-Control", "private,max-age=31536000,immutable")
	var modTime time.Time
	if parsed, err := time.Parse(time.RFC3339, stream.CreatedAt); err == nil {
		modTime = parsed
	}
	http.ServeContent(w, r, stream.ID, modTime, stream.Reader)
}
