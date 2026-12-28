package localml

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

const (
	defaultRerankerModel = "bge-reranker-v2-m3"
	rerankerHTTPTimeout  = 4 * time.Second
)

// RerankerOptions configures an optional pure-Go loopback HTTP cross-encoder reranker
// (compatible with TEI / vLLM / Cohere-style POST /rerank APIs).
type RerankerOptions struct {
	BaseURL     string
	Model       string
	AllowRemote bool
	Client      *http.Client
	ProbeTTL    time.Duration
}

type HTTPReranker struct {
	endpoint string
	baseURL  string
	model    string
	client   *http.Client
	probeTTL time.Duration

	mu           sync.Mutex
	lastProbeAt  time.Time
	lastProbeOK  bool
	hasProbeData bool
}

// NewRerankerFromEnv constructs an optional local cross-encoder reranker when
// NOTESPACE_RERANKER_URL is set, or returns nil so Notespace uses its built-in HeuristicReranker.
func NewRerankerFromEnv() (*HTTPReranker, error) {
	rawURL := strings.TrimSpace(os.Getenv("NOTESPACE_RERANKER_URL"))
	if rawURL == "" {
		return nil, nil
	}
	model := strings.TrimSpace(os.Getenv("NOTESPACE_RERANKER_MODEL"))
	if model == "" {
		model = defaultRerankerModel
	}
	return NewHTTPReranker(RerankerOptions{
		BaseURL: rawURL,
		Model:   model,
	})
}

func NewHTTPReranker(opts RerankerOptions) (*HTTPReranker, error) {
	rawURL := strings.TrimRight(strings.TrimSpace(opts.BaseURL), "/")
	if rawURL == "" {
		return nil, fmt.Errorf("localml: reranker BaseURL is required")
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return nil, fmt.Errorf("localml: invalid reranker BaseURL %q", rawURL)
	}
	if !opts.AllowRemote && !isLoopbackHost(parsed.Hostname()) {
		return nil, fmt.Errorf("localml: refusing non-loopback reranker endpoint %q", parsed.Hostname())
	}

	model := strings.TrimSpace(opts.Model)
	if model == "" {
		model = defaultRerankerModel
	}
	endpoint := rawURL
	if !strings.HasSuffix(parsed.Path, "/rerank") {
		endpoint = rawURL + "/rerank"
	}

	client := opts.Client
	if client == nil {
		client = &http.Client{Timeout: rerankerHTTPTimeout}
	}
	probeTTL := opts.ProbeTTL
	if probeTTL <= 0 {
		probeTTL = defaultProbeTTL
	}
	return &HTTPReranker{
		endpoint: endpoint,
		baseURL:  rawURL,
		model:    model,
		client:   client,
		probeTTL: probeTTL,
	}, nil
}

func (r *HTTPReranker) ModelID() string {
	return "rerank:" + r.model
}

func (r *HTTPReranker) Available(ctx context.Context) bool {
	r.mu.Lock()
	if r.hasProbeData && time.Since(r.lastProbeAt) < r.probeTTL {
		ok := r.lastProbeOK
		r.mu.Unlock()
		return ok
	}
	r.mu.Unlock()

	probeCtx, cancel := context.WithTimeout(ctx, defaultProbeWindow)
	defer cancel()
	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, r.baseURL+"/health", nil)
	ok := false
	if err == nil {
		resp, doErr := r.client.Do(req)
		if doErr == nil {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			_ = resp.Body.Close()
			ok = resp.StatusCode < 500
		}
	}

	r.mu.Lock()
	r.lastProbeAt = time.Now()
	r.lastProbeOK = ok
	r.hasProbeData = true
	r.mu.Unlock()
	return ok
}

func (r *HTTPReranker) Rerank(ctx context.Context, query string, candidates []domain.EvidenceChunk) ([]float64, error) {
	if len(candidates) == 0 {
		return nil, nil
	}
	const maxRerankDocRunes = 1200
	docs := make([]string, len(candidates))
	for i, c := range candidates {
		var raw string
		if len(c.HeadingPath) > 0 {
			raw = strings.Join(c.HeadingPath, " > ") + "\n" + c.Content
		} else if c.Title != "" {
			raw = c.Title + "\n" + c.Content
		} else {
			raw = c.Content
		}
		docs[i] = domain.TruncateRunes(raw, maxRerankDocRunes)
	}

	payload, err := json.Marshal(map[string]any{
		"model":            r.model,
		"query":            query,
		"documents":        docs,
		"return_documents": false,
	})
	if err != nil {
		return nil, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("localml reranker: status %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		return nil, err
	}

	// Support both Cohere/vLLM (`{"results": [{"index":0,"relevance_score":0.9}]}`)
	// and HuggingFace TEI (`[{"index":0,"score":0.9}]`) response envelopes.
	type rerankItem struct {
		Index          int     `json:"index"`
		RelevanceScore float64 `json:"relevance_score"`
		Score          float64 `json:"score"`
	}
	var items []rerankItem
	var wrapped struct {
		Results []rerankItem `json:"results"`
	}
	if err := json.Unmarshal(body, &wrapped); err == nil && len(wrapped.Results) > 0 {
		items = wrapped.Results
	} else if err := json.Unmarshal(body, &items); err != nil {
		return nil, fmt.Errorf("localml reranker: decode response: %w", err)
	}
	if len(items) == 0 {
		return nil, fmt.Errorf("localml reranker: empty results")
	}

	scores := make([]float64, len(candidates))
	for _, it := range items {
		if it.Index < 0 || it.Index >= len(candidates) {
			continue
		}
		sc := it.RelevanceScore
		if sc == 0 && it.Score != 0 {
			sc = it.Score
		}
		scores[it.Index] = sc
	}
	return scores, nil
}
