package localml

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestNewHTTPEmbedder_RejectsRemoteByDefault(t *testing.T) {
	if _, err := NewHTTPEmbedder(Options{BaseURL: "https://api.example.com", Model: "nomic"}); err == nil {
		t.Fatalf("expected remote URL rejection by default")
	}
}

func TestHTTPEmbedder_OllamaAndOpenAI(t *testing.T) {
	// 1. Ollama loopback server.
	ollamaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/tags":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"models":[]}`))
		case "/api/embed":
			var body struct {
				Input []string `json:"input"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			vecs := make([][]float32, len(body.Input))
			for i := range body.Input {
				vecs[i] = []float32{3, 4}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"embeddings": vecs})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer ollamaSrv.Close()

	ollamaEmb, err := NewHTTPEmbedder(Options{
		BaseURL: ollamaSrv.URL,
		Model:   "nomic-embed-text",
		Format:  FormatOllama,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if !ollamaEmb.Available(ctx) {
		t.Fatalf("expected ollama server available")
	}
	vecs, err := ollamaEmb.EmbedBatch(ctx, []string{"hello", "world"})
	if err != nil || len(vecs) != 2 || ollamaEmb.Dimensions() != 2 {
		t.Fatalf("ollama embed = %v dims=%d err=%v", vecs, ollamaEmb.Dimensions(), err)
	}
	if math.Abs(float64(vecs[0][0]-0.6)) > 1e-5 {
		t.Fatalf("expected L2-normalized vector [0.6, 0.8], got %v", vecs[0])
	}

	// 2. OpenAI-compatible (llama-server) loopback server.
	openaiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"data":[]}`))
		case "/v1/embeddings":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{"index": 1, "embedding": []float32{0, 5}},
					{"index": 0, "embedding": []float32{5, 0}},
				},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer openaiSrv.Close()

	openaiEmb, err := NewHTTPEmbedder(Options{
		BaseURL: openaiSrv.URL,
		Model:   "bge-m3",
		Format:  FormatOpenAI,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !openaiEmb.Available(ctx) {
		t.Fatalf("expected openai server available")
	}
	oVecs, err := openaiEmb.EmbedBatch(ctx, []string{"first", "second"})
	if err != nil || len(oVecs) != 2 || oVecs[0][0] < 0.99 || oVecs[1][1] < 0.99 {
		t.Fatalf("unexpected openai out-of-order reassembly: %v err=%v", oVecs, err)
	}

	// 3. Shutting down server degrades cleanly to Available() == false.
	openaiSrv.Close()
	offlineEmb, err := NewHTTPEmbedder(Options{BaseURL: openaiSrv.URL, Format: FormatOpenAI})
	if err != nil {
		t.Fatal(err)
	}
	if offlineEmb.Available(ctx) {
		t.Fatalf("expected closed server to report Available=false")
	}
}
