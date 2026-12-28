package handler

import (
	"net/http"
	"strconv"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
)

func (h *Handler) ListNotes(w http.ResponseWriter, r *http.Request) {
	query, err := transport.ParseNoteListQuery(r)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	result, err := h.deps.Library.ListNotes(r.Context(), query)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, result)
}

func (h *Handler) CreateNote(w http.ResponseWriter, r *http.Request) {
	var request domain.CreateNoteRequest
	if r.ContentLength != 0 {
		if !transport.DecodeJSON(w, r, &request) {
			return
		}
	}
	value, err := h.deps.Library.CreateNote(r.Context(), request)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusCreated, value)
}

func (h *Handler) GetNote(w http.ResponseWriter, r *http.Request) {
	value, err := h.deps.Library.GetNote(r.Context(), r.PathValue("id"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, value)
}

func (h *Handler) BatchGetNotes(w http.ResponseWriter, r *http.Request) {
	var body domain.BatchGetNotesRequest
	if !transport.DecodeJSON(w, r, &body) {
		return
	}
	result, err := h.deps.Library.GetNotesByIDs(r.Context(), body.IDs)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, result)
}

func (h *Handler) GetNoteInfo(w http.ResponseWriter, r *http.Request) {
	info, err := h.deps.Library.GetNoteInfo(r.Context(), r.PathValue("id"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, info)
}

func (h *Handler) UpdateNote(w http.ResponseWriter, r *http.Request) {
	var request domain.UpdateNoteRequest
	if !transport.DecodeJSON(w, r, &request) {
		return
	}
	value, err := h.deps.Library.UpdateNote(r.Context(), r.PathValue("id"), request)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, value)
}

func (h *Handler) CreateNoteInstance(w http.ResponseWriter, r *http.Request) {
	var request domain.CreateNoteInstanceRequest
	if !transport.DecodeJSON(w, r, &request) {
		return
	}
	minimalAck := r.Header.Get("X-Notespace-Ack") == "minimal" || r.URL.Query().Get("ack") == "minimal"
	value, err := h.deps.Library.CreateNoteInstanceWithOptions(r.Context(), r.PathValue("id"), request, minimalAck)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	if minimalAck {
		transport.SendJSON(w, http.StatusOK, map[string]any{
			"note":     value.Note,
			"instance": value.Instance,
			"canvas": map[string]any{
				"version":   value.Canvas.Version,
				"updatedAt": value.Canvas.UpdatedAt,
			},
		})
		return
	}
	transport.SendJSON(w, http.StatusOK, value)
}

func (h *Handler) DeleteEmptyNote(w http.ResponseWriter, r *http.Request) {
	if err := h.deps.Library.DeleteEmptyNote(r.Context(), r.PathValue("id")); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}

func (h *Handler) DeleteNoteInstance(w http.ResponseWriter, r *http.Request) {
	var request domain.DeleteNoteInstanceRequest
	if !transport.DecodeJSON(w, r, &request) {
		return
	}
	minimalAck := r.Header.Get("X-Notespace-Ack") == "minimal" || r.URL.Query().Get("ack") == "minimal"
	value, err := h.deps.Library.DeleteNoteInstanceWithOptions(r.Context(), r.PathValue("id"), r.PathValue("instanceId"), request, minimalAck)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	if minimalAck {
		transport.SendJSON(w, http.StatusOK, map[string]any{
			"version":   value.Version,
			"updatedAt": value.UpdatedAt,
		})
		return
	}
	transport.SendJSON(w, http.StatusOK, value)
}

func (h *Handler) DuplicateNote(w http.ResponseWriter, r *http.Request) {
	value, err := h.deps.Library.DuplicateNote(r.Context(), r.PathValue("id"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusCreated, value)
}

func (h *Handler) TrashNote(w http.ResponseWriter, r *http.Request) {
	if err := h.deps.Library.TrashNote(r.Context(), r.PathValue("id")); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}

func (h *Handler) BatchTrashNotes(w http.ResponseWriter, r *http.Request) {
	var body domain.BatchTrashNotesRequest
	if !transport.DecodeJSON(w, r, &body) {
		return
	}
	if err := h.deps.Library.BatchTrashNotes(r.Context(), body.NoteIDs); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}

func (h *Handler) ListTrashedNotes(w http.ResponseWriter, r *http.Request) {
	items, err := h.deps.Library.ListTrashedNotes(r.Context())
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, items)
}

func (h *Handler) RestoreTrashedNote(w http.ResponseWriter, r *http.Request) {
	if err := h.deps.Library.RestoreTrashedNote(r.Context(), r.PathValue("id")); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}

func (h *Handler) DeleteTrashedNote(w http.ResponseWriter, r *http.Request) {
	if err := h.deps.Library.DeleteTrashedNote(r.Context(), r.PathValue("id")); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}

func (h *Handler) ListNoteRevisions(w http.ResponseWriter, r *http.Request) {
	revisions, err := h.deps.Library.ListNoteRevisions(r.Context(), r.PathValue("id"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, revisions)
}

func (h *Handler) RestoreNoteRevision(w http.ResponseWriter, r *http.Request) {
	revisionID, err := strconv.ParseInt(r.PathValue("revisionId"), 10, 64)
	if err != nil || revisionID <= 0 {
		transport.Fail(w, domain.ErrNoteInvalid)
		return
	}
	value, err := h.deps.Library.RestoreNoteRevision(r.Context(), r.PathValue("id"), revisionID)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, value)
}

func (h *Handler) ListNoteHighlights(w http.ResponseWriter, r *http.Request) {
	items, err := h.deps.Library.ListNoteHighlights(r.Context(), r.PathValue("id"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, items)
}

func (h *Handler) CreateNoteHighlight(w http.ResponseWriter, r *http.Request) {
	var request domain.CreateNoteHighlightRequest
	if !transport.DecodeJSON(w, r, &request) {
		return
	}
	result, err := h.deps.Library.CreateNoteHighlight(r.Context(), r.PathValue("id"), request)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusCreated, result)
}

func (h *Handler) UpdateNoteHighlight(w http.ResponseWriter, r *http.Request) {
	var request domain.UpdateNoteHighlightRequest
	if !transport.DecodeJSON(w, r, &request) {
		return
	}
	value, err := h.deps.Library.UpdateNoteHighlight(r.Context(), r.PathValue("id"), r.PathValue("highlightId"), request)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, value)
}

func (h *Handler) DeleteNoteHighlight(w http.ResponseWriter, r *http.Request) {
	if err := h.deps.Library.DeleteNoteHighlight(r.Context(), r.PathValue("id"), r.PathValue("highlightId")); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}
