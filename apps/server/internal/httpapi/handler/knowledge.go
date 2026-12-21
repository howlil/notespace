package handler

import (
	"net/http"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
)

func (h *Handler) RetrieveKnowledge(w http.ResponseWriter, r *http.Request) {
	var req domain.RetrieveRequest
	if !transport.DecodeJSON(w, r, &req) {
		return
	}
	res, err := h.deps.Library.Retrieve(r.Context(), req)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, res)
}
