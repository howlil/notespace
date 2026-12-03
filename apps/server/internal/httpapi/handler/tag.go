package handler

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
)

func (h *Handler) ListTags(w http.ResponseWriter, r *http.Request) {
	tags, err := h.deps.Library.ListTags(r.Context())
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, tags)
}

func (h *Handler) CreateTag(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name string `json:"name"`
	}
	if !transport.DecodeJSON(w, r, &body) {
		return
	}
	tag, err := h.deps.Library.CreateTag(r.Context(), body.Name)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusCreated, tag)
}

func (h *Handler) RenameTag(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name string `json:"name"`
	}
	if !transport.DecodeJSON(w, r, &body) {
		return
	}
	tag, err := h.deps.Library.RenameTag(r.Context(), r.PathValue("id"), body.Name)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, tag)
}

func (h *Handler) DeleteTag(w http.ResponseWriter, r *http.Request) {
	if err := h.deps.Library.DeleteTag(r.Context(), r.PathValue("id")); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}

func (h *Handler) AssignNoteTag(w http.ResponseWriter, r *http.Request) {
	var body struct {
		TagID string `json:"tagId"`
	}
	if !transport.DecodeJSON(w, r, &body) {
		return
	}
	if err := h.deps.Library.AssignNoteTag(r.Context(), r.PathValue("id"), body.TagID); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}

func (h *Handler) RemoveNoteTag(w http.ResponseWriter, r *http.Request) {
	if err := h.deps.Library.RemoveNoteTag(r.Context(), r.PathValue("id"), r.PathValue("tagId")); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}

func (h *Handler) BatchUpdateNoteTags(w http.ResponseWriter, r *http.Request) {
	var body domain.BatchNoteTagsRequest
	if !transport.DecodeJSON(w, r, &body) {
		return
	}
	if err := h.deps.Library.BatchUpdateNoteTags(r.Context(), body); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}

func (h *Handler) GetTagDatabase(w http.ResponseWriter, r *http.Request) {
	offset := 0
	if rawOffset := strings.TrimSpace(r.URL.Query().Get("offset")); rawOffset != "" {
		parsed, err := strconv.Atoi(rawOffset)
		if err != nil || parsed < 0 {
			transport.Fail(w, domain.ErrTagInvalid)
			return
		}
		offset = parsed
	}
	limit := domain.MaxNoteLimit
	if rawLimit := strings.TrimSpace(r.URL.Query().Get("limit")); rawLimit != "" {
		parsed, err := strconv.Atoi(rawLimit)
		if err != nil || parsed < 1 || parsed > domain.MaxNoteLimit {
			transport.Fail(w, domain.ErrTagInvalid)
			return
		}
		limit = parsed
	}
	db, err := h.deps.Library.GetTagDatabasePage(r.Context(), r.PathValue("id"), offset, limit)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, db)
}

func (h *Handler) CreateTagProperty(w http.ResponseWriter, r *http.Request) {
	var body domain.CreateTagPropertyRequest
	if !transport.DecodeJSON(w, r, &body) {
		return
	}
	prop, err := h.deps.Library.CreateTagProperty(r.Context(), r.PathValue("id"), body)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusCreated, prop)
}

func (h *Handler) UpdateTagProperty(w http.ResponseWriter, r *http.Request) {
	var body domain.UpdateTagPropertyRequest
	if !transport.DecodeJSON(w, r, &body) {
		return
	}
	prop, err := h.deps.Library.UpdateTagProperty(r.Context(), r.PathValue("id"), r.PathValue("propId"), body)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, prop)
}

func (h *Handler) DeleteTagProperty(w http.ResponseWriter, r *http.Request) {
	if err := h.deps.Library.DeleteTagProperty(r.Context(), r.PathValue("id"), r.PathValue("propId")); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}

func (h *Handler) CreateTagView(w http.ResponseWriter, r *http.Request) {
	var body domain.CreateTagViewRequest
	if !transport.DecodeJSON(w, r, &body) {
		return
	}
	view, err := h.deps.Library.CreateTagView(r.Context(), r.PathValue("id"), body)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusCreated, view)
}

func (h *Handler) UpdateTagView(w http.ResponseWriter, r *http.Request) {
	var body domain.UpdateTagViewRequest
	if !transport.DecodeJSON(w, r, &body) {
		return
	}
	view, err := h.deps.Library.UpdateTagView(r.Context(), r.PathValue("id"), r.PathValue("viewId"), body)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, view)
}

func (h *Handler) DeleteTagView(w http.ResponseWriter, r *http.Request) {
	if err := h.deps.Library.DeleteTagView(r.Context(), r.PathValue("id"), r.PathValue("viewId")); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}

func (h *Handler) GetNoteProperties(w http.ResponseWriter, r *http.Request) {
	res, err := h.deps.Library.GetNoteProperties(r.Context(), r.PathValue("id"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, res)
}

func (h *Handler) PutCardPropertyValue(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Value json.RawMessage `json:"value"`
	}
	if !transport.DecodeJSON(w, r, &body) {
		return
	}
	val, err := h.deps.Library.PutCardPropertyValue(r.Context(), r.PathValue("id"), r.PathValue("propId"), body.Value)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, val)
}

func (h *Handler) ListWorkspaceCardProperties(w http.ResponseWriter, r *http.Request) {
	items, err := h.deps.Library.ListWorkspaceCardProperties(r.Context(), r.PathValue("id"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, map[string]any{"propertiesByNoteId": items})
}
