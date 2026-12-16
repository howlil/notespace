package transcript

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func TestFetchMediaMetadataAndYouTubeTranscript(t *testing.T) {
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/oembed":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"title":"Spatial Knowledge Demo"}`))
		case "/watch":
			_, _ = w.Write([]byte(`<html><script>var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"/api/timedtext?v=dQw4w9WgXcQ","languageCode":"en"}]}}};</script></html>`))
		case "/api/timedtext":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"events":[{"tStartMs":1000,"dDurationMs":2500,"segs":[{"utf8":"Hello spatial world"}]}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	src := NewSource(srv.Client(), srv.URL)
	meta, err := src.FetchMediaMetadata(context.Background(), "https://www.youtube.com/watch?v=dQw4w9WgXcQ")
	if err != nil {
		t.Fatalf("FetchMediaMetadata error: %v", err)
	}
	if meta.Title != "Spatial Knowledge Demo" || meta.YouTubeID != "dQw4w9WgXcQ" {
		t.Fatalf("unexpected metadata: %+v", meta)
	}

	segs, lang, err := src.FetchYouTubeTranscript(context.Background(), "dQw4w9WgXcQ", "en")
	if err != nil {
		t.Fatalf("FetchYouTubeTranscript error: %v", err)
	}
	if lang != "en" || len(segs) != 1 || segs[0].Text != "Hello spatial world" || segs[0].StartSeconds != 1 {
		t.Fatalf("unexpected transcript: lang=%q segs=%+v", lang, segs)
	}
}

func TestTranscribeMediaLocalWhisperMock(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-secret" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"language":"en","segments":[{"start":0.0,"end":2.0,"text":"First line."}]}`))
	}))
	defer srv.Close()

	src := NewSource(srv.Client(), srv.URL)
	segs, lang, err := src.TranscribeMedia(context.Background(), "clip.wav", "audio/wav", strings.NewReader("RIFF...."), domain.TranscriptGenerateRequest{
		APIURL: srv.URL,
		APIKey: "test-secret",
		Model:  "whisper-1",
	})
	if err != nil {
		t.Fatalf("TranscribeMedia error: %v", err)
	}
	if lang != "en" || len(segs) != 1 || segs[0].Text != "First line." {
		t.Fatalf("unexpected whisper result: lang=%q segs=%+v", lang, segs)
	}
}

func TestWhisperFilenameExtensionAndSecurityGuards(t *testing.T) {
	if got := ensureFilenameExtension("asset-uuid-123", "audio/mpeg"); got != "asset-uuid-123.mp3" {
		t.Fatalf("ensureFilenameExtension(audio/mpeg) = %q, want .mp3", got)
	}
	if got := ensureFilenameExtension("clip.webm", "video/webm"); got != "clip.webm" {
		t.Fatalf("ensureFilenameExtension existing ext = %q", got)
	}
	if err := validateYouTubeTrackURL("http://169.254.169.254/latest/meta-data", DefaultYouTubeOrigin); err == nil {
		t.Fatal("expected untrusted metadata host to be rejected for YouTube caption track")
	}
	if err := validateYouTubeTrackURL("https://www.youtube.com/api/timedtext?v=abc", DefaultYouTubeOrigin); err != nil {
		t.Fatalf("valid YouTube caption URL rejected: %v", err)
	}
	if _, _, err := validateWhisperEndpoint("https://169.254.169.254/v1/audio"); err == nil {
		t.Fatal("expected link-local IP to be rejected")
	}
	if _, _, err := validateWhisperEndpoint("http://10.0.0.5/v1/audio"); err == nil {
		t.Fatal("expected non-loopback http private IP to be rejected")
	}
}
