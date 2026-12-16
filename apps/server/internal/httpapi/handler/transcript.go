package handler

import (
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
)

var (
	assetPathPattern    = regexp.MustCompile(`/api/workspaces/([^/?#\s)]+)/assets/([^/?#\s)]+)`)
	youtubeWatchPattern = regexp.MustCompile(`(?:youtube\.com/watch\?[^\s)]*v=|youtu\.be/|youtube\.com/shorts/|youtube\.com/embed/|youtube-nocookie\.com/embed/)([A-Za-z0-9_-]{6,32})`)
)

func (h *Handler) GetMediaMetadata(w http.ResponseWriter, r *http.Request) {
	rawURL := strings.TrimSpace(r.URL.Query().Get("url"))
	if rawURL == "" || h.deps.Transcripts == nil {
		transport.Fail(w, domain.ErrNoteInvalid)
		return
	}
	meta, err := h.deps.Transcripts.FetchMediaMetadata(r.Context(), rawURL)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, meta)
}

func (h *Handler) GetNoteTranscript(w http.ResponseWriter, r *http.Request) {
	tr, err := h.deps.Library.GetNoteTranscript(r.Context(), r.PathValue("id"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, tr)
}

func (h *Handler) PutNoteTranscript(w http.ResponseWriter, r *http.Request) {
	var req domain.UpdateNoteTranscriptRequest
	if !transport.DecodeJSON(w, r, &req) {
		return
	}
	segments := req.Segments
	if len(segments) == 0 && strings.TrimSpace(req.RawText) != "" {
		segments = domain.ParseSubtitleText(req.RawText)
	}
	source := strings.TrimSpace(req.Source)
	if source == "" {
		source = domain.TranscriptSourceManual
	}
	saved, err := h.deps.Library.PutNoteTranscript(r.Context(), r.PathValue("id"), domain.NoteTranscript{
		Status:   domain.TranscriptStatusReady,
		Source:   source,
		Language: req.Language,
		Segments: segments,
	})
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, saved)
}

func (h *Handler) GenerateNoteTranscript(w http.ResponseWriter, r *http.Request) {
	if h.deps.Transcripts == nil {
		transport.SendJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Transcription source unavailable"})
		return
	}
	var req domain.TranscriptGenerateRequest
	if r.ContentLength != 0 {
		if !transport.DecodeJSON(w, r, &req) {
			return
		}
	}
	noteID := r.PathValue("id")
	note, err := h.deps.Library.GetNote(r.Context(), noteID)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	if note.DeletedAt != "" {
		transport.Fail(w, domain.ErrNoteTrashed)
		return
	}
	doc, err := domain.ParseDocument(note.Document)
	if err != nil {
		transport.Fail(w, domain.ErrNoteInvalid)
		return
	}

	preserveOrFailTranscript := func(source, lang, errMsg string) {
		existing, getErr := h.deps.Library.GetNoteTranscript(r.Context(), noteID)
		if getErr == nil && len(existing.Segments) > 0 {
			existing.ErrorMessage = errMsg
			_, _ = h.deps.Library.PutNoteTranscript(r.Context(), noteID, existing)
			return
		}
		_, _ = h.deps.Library.PutNoteTranscript(r.Context(), noteID, domain.NoteTranscript{
			Status:       domain.TranscriptStatusFailed,
			Source:       source,
			Language:     lang,
			Segments:     []domain.TranscriptSegment{},
			ErrorMessage: errMsg,
		})
	}

	mediaHaystack := strings.Join(append(doc.MediaURLs(), doc.Text()), "\n")

	if ytMatch := youtubeWatchPattern.FindStringSubmatch(mediaHaystack); len(ytMatch) == 2 {
		segs, lang, err := h.deps.Transcripts.FetchYouTubeTranscript(r.Context(), ytMatch[1], req.Language)
		if err != nil {
			preserveOrFailTranscript(domain.TranscriptSourceYouTube, req.Language, err.Error())
			transport.SendJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		saved, saveErr := h.deps.Library.PutNoteTranscript(r.Context(), noteID, domain.NoteTranscript{
			Status:   domain.TranscriptStatusReady,
			Source:   domain.TranscriptSourceYouTube,
			Language: lang,
			Segments: segs,
		})
		if saveErr != nil {
			transport.Fail(w, saveErr)
			return
		}
		transport.SendJSON(w, http.StatusOK, saved)
		return
	}

	assetMatches := assetPathPattern.FindAllStringSubmatch(mediaHaystack, -1)
	if len(assetMatches) == 0 {
		transport.SendJSON(w, http.StatusBadRequest, map[string]string{"error": "No YouTube or audio/video asset found in this card"})
		return
	}
	var mediaStream *domain.AssetStream
	for _, match := range assetMatches {
		if len(match) != 3 {
			continue
		}
		wsID, _ := url.PathUnescape(match[1])
		assetID, _ := url.PathUnescape(match[2])
		opened, openErr := h.deps.Library.OpenAsset(r.Context(), wsID, assetID)
		if openErr != nil {
			continue
		}
		lowerMime := strings.ToLower(strings.TrimSpace(opened.MimeType))
		if strings.HasPrefix(lowerMime, "audio/") || strings.HasPrefix(lowerMime, "video/") {
			mediaStream = &opened
			break
		}
		_ = opened.Reader.Close()
	}
	if mediaStream == nil {
		transport.SendJSON(w, http.StatusBadRequest, map[string]string{"error": "No audio or video asset found in this card"})
		return
	}
	defer func() { _ = mediaStream.Reader.Close() }()

	if mediaStream.Size > 25<<20 {
		msg := "Audio/video file exceeds the 25 MiB transcription limit"
		preserveOrFailTranscript(domain.TranscriptSourceWhisper, req.Language, msg)
		transport.SendJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": msg})
		return
	}

	segs, lang, err := h.deps.Transcripts.TranscribeMedia(r.Context(), mediaStream.ID, mediaStream.MimeType, mediaStream.Reader, req)
	if err != nil {
		preserveOrFailTranscript(domain.TranscriptSourceWhisper, req.Language, err.Error())
		if errors.Is(err, domain.ErrAssetTooLarge) {
			transport.SendJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": err.Error()})
			return
		}
		if errors.Is(err, domain.ErrNoteInvalid) {
			transport.SendJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		transport.SendJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	saved, saveErr := h.deps.Library.PutNoteTranscript(r.Context(), noteID, domain.NoteTranscript{
		Status:   domain.TranscriptStatusReady,
		Source:   domain.TranscriptSourceWhisper,
		Language: lang,
		Segments: segs,
	})
	if saveErr != nil {
		transport.Fail(w, saveErr)
		return
	}
	transport.SendJSON(w, http.StatusOK, saved)
}

func (h *Handler) ListHighlightsOverview(w http.ResponseWriter, r *http.Request) {
	sourceNoteID := strings.TrimSpace(r.URL.Query().Get("sourceNoteId"))
	overview, err := h.deps.Library.ListHighlightsOverview(r.Context(), sourceNoteID)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, overview)
}

func (h *Handler) GetNoteSourceText(w http.ResponseWriter, r *http.Request) {
	value, err := h.deps.Library.GetNoteSourceText(r.Context(), r.PathValue("id"))
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, value)
}

func (h *Handler) PutNoteSourceText(w http.ResponseWriter, r *http.Request) {
	var req domain.PutSourceTextRequest
	if !transport.DecodeJSON(w, r, &req) {
		return
	}
	value, err := h.deps.Library.PutNoteSourceText(r.Context(), r.PathValue("id"), req)
	if err != nil {
		transport.Fail(w, err)
		return
	}
	transport.SendJSON(w, http.StatusOK, value)
}
