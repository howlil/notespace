package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi"
	"github.com/howlil/notespace/apps/server/internal/infra/eraser"
	"github.com/howlil/notespace/apps/server/internal/infra/store"
)

type mockTranscriptSource struct{}

func (mockTranscriptSource) FetchMediaMetadata(_ context.Context, rawURL string) (domain.MediaMetadata, error) {
	return domain.MediaMetadata{
		Title:     "Mocked Video Title",
		MediaType: "youtube",
		YouTubeID: "aqz-KE-bpKQ",
	}, nil
}

func (mockTranscriptSource) FetchYouTubeTranscript(_ context.Context, videoID, preferredLang string) ([]domain.TranscriptSegment, string, error) {
	return []domain.TranscriptSegment{
		{ID: "seg-1", StartSeconds: 1.5, EndSeconds: 4.0, Text: "Mocked YouTube caption."},
	}, "en", nil
}

func (mockTranscriptSource) TranscribeMedia(_ context.Context, filename, mimeType string, content io.Reader, opts domain.TranscriptGenerateRequest) ([]domain.TranscriptSegment, string, error) {
	_, _ = io.ReadAll(content)
	return []domain.TranscriptSegment{
		{ID: "seg-1", StartSeconds: 0.0, EndSeconds: 2.5, Text: "Mocked Whisper audio line."},
	}, "en", nil
}

func TestMediaRangeStreamingExternalDiskAndTranscriptEndpoints(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "notespace.db")
	st, err := store.Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = st.Close() }()

	_, err = st.CreateWorkspace(ctx, "Media WS")
	if err != nil {
		t.Fatalf("create workspace: %v", err)
	}

	note, err := st.CreateNote(ctx, domain.CreateNoteRequest{
		Kind:     domain.NoteKindSource,
		Document: mdDoc("# Audio Test\n\n"),
	})
	if err != nil {
		t.Fatalf("create note: %v", err)
	}

	api := httpapi.New(httpapi.Dependencies{
		Library:     st,
		Icons:       eraser.NewEraserSource(&http.Client{}, eraser.DefaultOrigin),
		Transcripts: mockTranscriptSource{},
	})

	// 1. Upload audio asset via PUT /api/notes/{id}/assets/{assetId}
	audioBytes := bytes.Repeat([]byte("RIFFWAVE"), 400) // 3200 bytes
	putReq := httptest.NewRequest(http.MethodPut, "/api/notes/"+note.ID+"/assets/audio-1", bytes.NewReader(audioBytes))
	putReq.Header.Set("Content-Type", "audio/wav")
	putRes := httptest.NewRecorder()
	api.ServeHTTP(putRes, putReq)
	if putRes.Code != http.StatusOK {
		t.Fatalf("PUT note asset status = %d body=%s", putRes.Code, putRes.Body.String())
	}
	var putBody struct {
		Src string `json:"src"`
	}
	if err := json.Unmarshal(putRes.Body.Bytes(), &putBody); err != nil || putBody.Src == "" {
		t.Fatalf("unexpected PUT body: %s", putRes.Body.String())
	}

	// Verify blob was externalized to <dbPath>.assets/
	entries, err := os.ReadDir(dbPath + ".assets")
	if err != nil || len(entries) != 1 {
		t.Fatalf("expected 1 externalized asset file, got err=%v len=%d", err, len(entries))
	}

	// 2. Verify HTTP 206 Partial Content Range streaming
	rangeReq := httptest.NewRequest(http.MethodGet, putBody.Src, nil)
	rangeReq.Header.Set("Range", "bytes=0-1023")
	rangeRes := httptest.NewRecorder()
	api.ServeHTTP(rangeRes, rangeReq)
	if rangeRes.Code != http.StatusPartialContent {
		t.Fatalf("GET Range status = %d, want 206", rangeRes.Code)
	}
	if rangeRes.Body.Len() != 1024 {
		t.Fatalf("GET Range body len = %d, want 1024", rangeRes.Body.Len())
	}
	if !strings.HasPrefix(rangeRes.Header().Get("Content-Range"), "bytes 0-1023/3200") {
		t.Fatalf("unexpected Content-Range: %q", rangeRes.Header().Get("Content-Range"))
	}

	// 3. Attach asset to Note document & generate Whisper transcript
	updatedDoc := mdDoc("# Audio Test\n\n[audio: Audio Test](" + putBody.Src + ")\n")
	if _, err := st.UpdateNote(ctx, note.ID, domain.UpdateNoteRequest{Document: updatedDoc, ExpectedRevision: note.Revision}); err != nil {
		t.Fatalf("update note: %v", err)
	}

	genReq := httptest.NewRequest(http.MethodPost, "/api/notes/"+note.ID+"/transcript/generate", strings.NewReader(`{"apiUrl":"http://127.0.0.1:9999/v1/audio/transcriptions"}`))
	genReq.Header.Set("Content-Type", "application/json")
	genRes := httptest.NewRecorder()
	api.ServeHTTP(genRes, genReq)
	if genRes.Code != http.StatusOK {
		t.Fatalf("POST transcript/generate status = %d body=%s", genRes.Code, genRes.Body.String())
	}
	var tr domain.NoteTranscript
	if err := json.Unmarshal(genRes.Body.Bytes(), &tr); err != nil || len(tr.Segments) != 1 || tr.Segments[0].Text != "Mocked Whisper audio line." {
		t.Fatalf("unexpected generated transcript: %s", genRes.Body.String())
	}

	// 4. Create a 'red' highlight and verify GET /api/highlights & Backup v8 round-trip
	if _, err := st.CreateNoteHighlight(ctx, note.ID, domain.CreateNoteHighlightRequest{
		Kind:             "timestamp",
		Color:            "red",
		TimestampSeconds: 1.5,
		Quote:            "Mocked Whisper audio line.",
	}); err != nil {
		t.Fatalf("create red highlight: %v", err)
	}

	hlReq := httptest.NewRequest(http.MethodGet, "/api/highlights", nil)
	hlRes := httptest.NewRecorder()
	api.ServeHTTP(hlRes, hlReq)
	if hlRes.Code != http.StatusOK {
		t.Fatalf("GET /api/highlights status = %d", hlRes.Code)
	}
	var overview domain.HighlightsOverview
	if err := json.Unmarshal(hlRes.Body.Bytes(), &overview); err != nil || len(overview.Sources) != 1 || len(overview.Highlights) != 1 || overview.Highlights[0].Color != "red" {
		t.Fatalf("unexpected highlights overview: %s", hlRes.Body.String())
	}

	archiveBytes, err := st.ExportBackupArchive(ctx)
	if err != nil {
		t.Fatalf("export backup: %v", err)
	}
	if err := st.RestoreBackupArchive(ctx, archiveBytes); err != nil {
		t.Fatalf("restore backup v8: %v", err)
	}
	restoredTr, err := st.GetNoteTranscript(ctx, note.ID)
	if err != nil || len(restoredTr.Segments) != 1 {
		t.Fatalf("restored transcript = %+v, err=%v", restoredTr, err)
	}
}
