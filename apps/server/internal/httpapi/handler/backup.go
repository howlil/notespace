package handler

import (
	"io"
	"mime"
	"net/http"
	"os"
	"strconv"

	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
)

const maxBackupBytes int64 = 2 << 30 // 2 GiB streaming portable backup limit

func (h *Handler) ExportBackup(w http.ResponseWriter, r *http.Request) {
	tmp, err := os.CreateTemp("", "notespace-export-*.zip")
	if err != nil {
		transport.Fail(w, err)
		return
	}
	tmpPath := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
	}()

	if err := h.deps.Library.ExportBackupArchiveTo(r.Context(), tmp); err != nil {
		transport.Fail(w, err)
		return
	}
	info, err := tmp.Stat()
	if err != nil {
		transport.Fail(w, err)
		return
	}
	if info.Size() > maxBackupBytes {
		transport.SendJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "Backup exceeds the 2 GiB portable archive limit"})
		return
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		transport.Fail(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="notespace-backup.zip"`)
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, tmp)
}

func (h *Handler) RestoreBackup(w http.ResponseWriter, r *http.Request) {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || (mediaType != "application/zip" && mediaType != "application/x-zip-compressed") {
		transport.SendJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Expected a Notespace ZIP backup"})
		return
	}
	tmp, err := os.CreateTemp("", "notespace-restore-*.zip")
	if err != nil {
		transport.Fail(w, err)
		return
	}
	tmpPath := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
	}()

	written, copyErr := io.Copy(tmp, io.LimitReader(r.Body, maxBackupBytes+1))
	if copyErr != nil {
		transport.SendJSON(w, http.StatusBadRequest, map[string]string{"error": "Failed to read backup archive"})
		return
	}
	if written > maxBackupBytes {
		transport.SendJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "Backup exceeds the 2 GiB restore limit"})
		return
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		transport.Fail(w, err)
		return
	}
	if err := h.deps.Library.RestoreBackupArchiveFromFile(r.Context(), tmp, written); err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendNoContent(w)
}
