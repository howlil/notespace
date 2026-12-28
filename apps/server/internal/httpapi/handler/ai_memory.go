package handler

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
)

func (h *Handler) ListAIMemories(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit := 100
	if rawLim := strings.TrimSpace(q.Get("limit")); rawLim != "" {
		if n, err := strconv.Atoi(rawLim); err == nil && n > 0 {
			limit = n
		}
	}
	items, err := h.deps.Library.ListAIMemories(r.Context(), domain.ListAIMemoriesFilter{
		ScopeKind: q.Get("scopeKind"),
		ScopeID:   q.Get("scopeId"),
		Tier:      q.Get("tier"),
		Status:    q.Get("status"),
		Query:     q.Get("q"),
		Limit:     limit,
	})
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, map[string]any{"memories": items})
}

func (h *Handler) CreateAIMemory(w http.ResponseWriter, r *http.Request) {
	var req domain.CreateAIMemoryRequest
	if !transport.DecodeJSON(w, r, &req) {
		return
	}
	created, err := h.deps.Library.UpsertAIMemory(r.Context(), req)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusCreated, created)
}

func (h *Handler) UpdateAIMemory(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	var req domain.UpdateAIMemoryRequest
	if !transport.DecodeJSON(w, r, &req) {
		return
	}
	updated, err := h.deps.Library.UpdateAIMemory(r.Context(), id, req)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, updated)
}

func (h *Handler) DeleteAIMemory(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if err := h.deps.Library.DeleteAIMemory(r.Context(), id); err != nil {
		transport.Fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) GetAIDiagnostics(w http.ResponseWriter, r *http.Request) {
	snap, err := h.deps.Library.GetAIDiagnostics(r.Context())
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, snap)
}

func (h *Handler) ConsolidateAIMemories(w http.ResponseWriter, r *http.Request) {
	report, err := h.deps.Library.RunMemoryConsolidation(r.Context(), time.Time{})
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, report)
}

func (h *Handler) ApproveProceduralProposal(w http.ResponseWriter, r *http.Request) {
	var req domain.ApproveProceduralProposalRequest
	if !transport.DecodeJSON(w, r, &req) {
		return
	}
	promoted, err := h.deps.Library.ApproveProceduralProposal(r.Context(), req)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusCreated, promoted)
}
