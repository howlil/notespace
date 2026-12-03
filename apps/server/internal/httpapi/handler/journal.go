package handler

import (
	"net/http"

	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
)

func (h *Handler) GetJournalOverview(w http.ResponseWriter, r *http.Request) {
	overview, err := h.deps.Library.GetJournalOverview(r.Context())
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
