package aicli

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func TestLocalHTTPProvider_SSRFGuard(t *testing.T) {
	if _, err := newLocalHTTPProvider(LocalHTTPOptions{BaseURL: "http://example.com/v1"}); err == nil {
		t.Fatalf("expected non-loopback URL without AllowRemote to be rejected")
	}
	if _, err := newLocalHTTPProvider(LocalHTTPOptions{BaseURL: "http://example.com/v1", AllowRemote: true}); err == nil {
		t.Fatalf("expected non-HTTPS remote URL to be rejected even with AllowRemote")
	}
	if p, err := newLocalHTTPProvider(LocalHTTPOptions{BaseURL: "https://api.example.com/v1", AllowRemote: true}); err != nil || p == nil {
		t.Fatalf("expected HTTPS remote URL with AllowRemote to succeed, err=%v", err)
	}
	if p, err := newLocalHTTPProvider(LocalHTTPOptions{BaseURL: "http://127.0.0.1:11434/v1"}); err != nil || p == nil {
		t.Fatalf("expected loopback HTTP URL to succeed, err=%v", err)
	}
}

func TestLocalHTTPProvider_ProbeAndStreamGeneration(t *testing.T) {
	var seenAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenAuth = r.Header.Get("Authorization")
		switch r.URL.Path {
		case "/v1/models":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"qwen2.5:14b"},{"id":"llama3.2:latest"}]}`))
		case "/v1/chat/completions":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			chunks := []string{
				`{"choices":[{"delta":{"reasoning_content":"Checking evidence"}}]}`,
				`{"choices":[{"delta":{"content":"{\"status\":\"supported\","}}]}`,
				`{"choices":[{"delta":{"content":"\"claims\":[{\"text\":\"SQLite uses WAL.\",\"evidence\":[\"E1\"]}],\"missingInformation\":[]}"}}]}`,
				`{"choices":[],"usage":{"prompt_tokens":1420,"completion_tokens":38}}`,
			}
			for _, c := range chunks {
				_, _ = fmt.Fprintf(w, "data: %s\n\n", c)
				if flusher != nil {
					flusher.Flush()
				}
			}
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	runner := NewRunner(Options{
		ExtraSearchDirs: []string{t.TempDir()},
		LocalHTTP: &LocalHTTPOptions{
			BaseURL: srv.URL + "/v1",
			APIKey:  "test-secret-token",
		},
	})
	defer runner.Close()

	// 1. DetectProviders surfaces local_http without leaking API key.
	statuses := runner.DetectProviders(context.Background())
	var found *domain.AIProviderStatus
	for i := range statuses {
		if statuses[i].ID == domain.ProviderLocalHTTP {
			found = &statuses[i]
			break
		}
	}
	if found == nil || !found.Available {
		t.Fatalf("expected local_http available in DetectProviders, got %+v", found)
	}
	if strings.Contains(found.BinaryPath+found.Reason, "test-secret-token") {
		t.Fatalf("API key leaked into provider status!")
	}

	// 2. ProbeProvider discovers models from /v1/models.
	probed, err := runner.ProbeProvider(context.Background(), domain.ProviderLocalHTTP, true)
	if err != nil {
		t.Fatalf("ProbeProvider failed: %v", err)
	}
	if probed.ReadinessState != domain.AIReadinessReady || len(probed.Models) != 2 || probed.DefaultModel != "qwen2.5:14b" {
		t.Fatalf("unexpected probed status: %+v", probed)
	}
	if seenAuth != "Bearer test-secret-token" {
		t.Fatalf("expected Bearer auth header, got %q", seenAuth)
	}

	// 3. GenerateStream streams thoughts, deltas, and usage metrics.
	var thoughts, deltas []string
	var gotUsage *domain.AIUsageSnapshot
	res, err := runner.GenerateStream(context.Background(), domain.AIGenerateRequest{
		ProviderID: domain.ProviderLocalHTTP,
		Model:      "qwen2.5:14b",
		Prompt:     "Test grounded prompt",
	}, func(ev domain.AIStreamEvent) {
		switch ev.Kind {
		case "thought":
			thoughts = append(thoughts, ev.Thought)
		case "delta":
			deltas = append(deltas, ev.Delta)
		case "usage":
			gotUsage = ev.Usage
		}
	})
	if err != nil {
		t.Fatalf("GenerateStream failed: %v", err)
	}
	if !strings.Contains(res.RawOutput, `"status":"supported"`) || len(thoughts) != 1 || len(deltas) != 2 {
		t.Fatalf("unexpected stream result: out=%q thoughts=%v deltas=%v", res.RawOutput, thoughts, deltas)
	}
	if gotUsage == nil || gotUsage.InputTokens != 1420 || gotUsage.OutputTokens != 38 {
		t.Fatalf("unexpected usage: %+v", gotUsage)
	}
}
