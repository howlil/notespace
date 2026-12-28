package localml

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func TestHTTPReranker_LoopbackOnlyAndRerank(t *testing.T) {
	if _, err := NewHTTPReranker(RerankerOptions{BaseURL: "https://api.example.com"}); err == nil {
		t.Fatalf("expected non-loopback reranker endpoint to be rejected")
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			w.WriteHeader(http.StatusOK)
			return
		}
		if r.URL.Path == "/rerank" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"results": []map[string]any{
					{"index": 0, "relevance_score": 0.2},
					{"index": 1, "relevance_score": 0.95},
				},
			})
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	rr, err := NewHTTPReranker(RerankerOptions{BaseURL: srv.URL, Model: "bge-reranker-v2-m3"})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if !rr.Available(ctx) {
		t.Fatalf("expected loopback reranker to be available")
	}
	scores, err := rr.Rerank(ctx, "retry", []domain.EvidenceChunk{
		{ChunkID: "c1", Content: "unrelated"},
		{ChunkID: "c2", Content: "retry with backoff"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(scores) != 2 || scores[1] <= scores[0] {
		t.Fatalf("unexpected rerank scores: %v", scores)
	}
}
