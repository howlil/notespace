package handler

import (
	"net/http"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
)

func (h *Handler) GetJournalOverview(w http.ResponseWriter, r *http.Request) {
	includeTodosParam := r.URL.Query().Get("includeTodos")
	includeTodos := includeTodosParam != "false" && includeTodosParam != "0"
	overview, err := h.deps.Library.GetJournalOverviewWithOptions(r.Context(), includeTodos)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, overview)
}

func (h *Handler) EnsureJournalNote(w http.ResponseWriter, r *http.Request) {
	dateStr := r.PathValue("date")
	note, err := h.deps.Library.EnsureJournalNote(r.Context(), dateStr)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, note)
}

func (h *Handler) BatchEnsureJournalNotes(w http.ResponseWriter, r *http.Request) {
	var req domain.BatchEnsureJournalNotesRequest
	if !transport.DecodeJSON(w, r, &req) {
		return
	}
	notes, err := h.deps.Library.EnsureJournalNotesBatch(r.Context(), req.Dates)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, domain.BatchEnsureJournalNotesResult{Notes: notes})
}
