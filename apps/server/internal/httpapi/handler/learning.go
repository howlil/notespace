package handler

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
)

func (h *Handler) ListLearningItems(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit := 100
	if rawLim := strings.TrimSpace(q.Get("limit")); rawLim != "" {
		if n, err := strconv.Atoi(rawLim); err == nil && n > 0 {
			limit = n
		}
	}
	dueOnly := q.Get("dueOnly") == "1" || strings.EqualFold(q.Get("dueOnly"), "true")
	includeSuspended := q.Get("includeSuspended") == "1" || strings.EqualFold(q.Get("includeSuspended"), "true")
	items, stats, err := h.deps.Library.ListLearningItems(r.Context(), domain.ListLearningItemsFilter{
		WorkspaceID:      q.Get("workspaceId"),
		NoteID:           q.Get("noteId"),
		DueOnly:          dueOnly,
		IncludeSuspended: includeSuspended,
		Limit:            limit,
	})
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, map[string]any{
		"items": items,
		"stats": stats,
	})
}

func (h *Handler) CreateLearningItem(w http.ResponseWriter, r *http.Request) {
	var req domain.CreateLearningItemRequest
	if !transport.DecodeJSON(w, r, &req) {
		return
	}
	created, err := h.deps.Library.CreateLearningItem(r.Context(), req)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusCreated, created)
}

func (h *Handler) UpdateLearningItem(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	var req domain.UpdateLearningItemRequest
	if !transport.DecodeJSON(w, r, &req) {
		return
	}
	updated, err := h.deps.Library.UpdateLearningItem(r.Context(), id, req)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, updated)
}

func (h *Handler) DeleteLearningItem(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if err := h.deps.Library.DeleteLearningItem(r.Context(), id); err != nil {
		transport.Fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) SubmitLearningReview(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	var req domain.SubmitLearningReviewRequest
	if !transport.DecodeJSON(w, r, &req) {
		return
	}
	resp, err := h.deps.Library.SubmitLearningReview(r.Context(), id, req)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, resp)
}

func (h *Handler) ListLearningReviewLogs(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	limit := 30
	if rawLim := strings.TrimSpace(r.URL.Query().Get("limit")); rawLim != "" {
		if n, err := strconv.Atoi(rawLim); err == nil && n > 0 {
			limit = n
		}
	}
	logs, err := h.deps.Library.ListLearningReviewLogs(r.Context(), id, limit)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, map[string]any{"logs": logs})
}
