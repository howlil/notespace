// Package localml implements Notespace's pure-Go local embedding HTTP adapter
// for loopback model servers (Ollama /api/embed and OpenAI-compatible /v1/embeddings
// such as llama-server or LM Studio). Zero CGO dependencies; degrades gracefully
// when no local model server is running.
package localml

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

type APIFormat string

const (
	FormatAuto   APIFormat = ""
	FormatOllama APIFormat = "ollama"
	FormatOpenAI APIFormat = "openai"

	defaultEmbedModel  = "nomic-embed-text"
	defaultProbeTTL    = 15 * time.Second
	defaultProbeWindow = 500 * time.Millisecond
	defaultHTTPTimeout = 30 * time.Second
	maxResponseBytes   = 16 << 20 // 16 MiB cap on batch embedding JSON
)

type Options struct {
	BaseURL     string
	Model       string
	Format      APIFormat
	Dimensions  int
	AllowRemote bool
	Client      *http.Client
	ProbeTTL    time.Duration
}

type HTTPEmbedder struct {
	baseURL  string
	model    string
	format   APIFormat
	client   *http.Client
	probeTTL time.Duration

	dims atomic.Int32

	mu           sync.Mutex
	lastProbeAt  time.Time
	lastProbeOK  bool
	hasProbeData bool
}

// NewEmbedderFromEnv constructs a local HTTP embedder when NOTESPACE_EMBEDDING_URL
// is configured, or returns nil so Notespace runs with zero background embedding overhead.
func NewEmbedderFromEnv() (*HTTPEmbedder, error) {
	rawURL := strings.TrimSpace(os.Getenv("NOTESPACE_EMBEDDING_URL"))
	if rawURL == "" {
		return nil, nil
	}
	model := strings.TrimSpace(os.Getenv("NOTESPACE_EMBEDDING_MODEL"))
	if model == "" {
		model = defaultEmbedModel
	}
	format := APIFormat(strings.ToLower(strings.TrimSpace(os.Getenv("NOTESPACE_EMBEDDING_FORMAT"))))
	return NewHTTPEmbedder(Options{
		BaseURL: rawURL,
		Model:   model,
		Format:  format,
	})
}

func NewHTTPEmbedder(opts Options) (*HTTPEmbedder, error) {
	rawURL := strings.TrimRight(strings.TrimSpace(opts.BaseURL), "/")
	if rawURL == "" {
		return nil, fmt.Errorf("localml: BaseURL is required")
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return nil, fmt.Errorf("localml: invalid BaseURL %q", rawURL)
	}
	if !opts.AllowRemote && !isLoopbackHost(parsed.Hostname()) {
		return nil, fmt.Errorf("localml: refusing non-loopback embedding endpoint %q", parsed.Hostname())
	}

	model := strings.TrimSpace(opts.Model)
	if model == "" {
		model = defaultEmbedModel
	}
	format := opts.Format
	if format == FormatAuto {
		if strings.HasSuffix(parsed.Path, "/v1") || strings.Contains(parsed.Path, "/v1/") {
			format = FormatOpenAI
		} else if parsed.Port() == "11434" {
			format = FormatOllama
		} else {
			format = FormatOpenAI
		}
	}
	if format != FormatOllama && format != FormatOpenAI {
		return nil, fmt.Errorf("localml: unsupported format %q", format)
	}

	client := opts.Client
	if client == nil {
		client = &http.Client{Timeout: defaultHTTPTimeout}
	}
	probeTTL := opts.ProbeTTL
	if probeTTL <= 0 {
		probeTTL = defaultProbeTTL
	}

	emb := &HTTPEmbedder{
		baseURL:  rawURL,
		model:    model,
		format:   format,
		client:   client,
		probeTTL: probeTTL,
	}
	if opts.Dimensions > 0 {
		emb.dims.Store(int32(opts.Dimensions))
	}
	return emb, nil
}

func (e *HTTPEmbedder) ModelID() string {
	return string(e.format) + ":" + e.model
}

func (e *HTTPEmbedder) Dimensions() int {
	return int(e.dims.Load())
}

func (e *HTTPEmbedder) Available(ctx context.Context) bool {
	e.mu.Lock()
	if e.hasProbeData && time.Since(e.lastProbeAt) < e.probeTTL {
		ok := e.lastProbeOK
		e.mu.Unlock()
		return ok
	}
	e.mu.Unlock()

	probeCtx, cancel := context.WithTimeout(ctx, defaultProbeWindow)
	defer cancel()

	ok := e.probeEndpoint(probeCtx)

	e.mu.Lock()
	e.lastProbeAt = time.Now()
	e.lastProbeOK = ok
	e.hasProbeData = true
	e.mu.Unlock()
	return ok
}

func (e *HTTPEmbedder) probeEndpoint(ctx context.Context) bool {
	probeURL := e.baseURL
	switch e.format {
	case FormatOllama:
		probeURL = e.baseURL + "/api/tags"
	case FormatOpenAI:
		if strings.HasSuffix(e.baseURL, "/v1") {
			probeURL = e.baseURL + "/models"
		} else {
			probeURL = e.baseURL + "/v1/models"
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, probeURL, nil)
	if err != nil {
		return false
	}
	resp, err := e.client.Do(req)
	if err != nil {
		return false
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	return resp.StatusCode >= 200 && resp.StatusCode < 500
}

func (e *HTTPEmbedder) EmbedBatch(ctx context.Context, texts []string) ([][]float32, error) {
	if len(texts) == 0 {
		return nil, nil
	}
	var vecs [][]float32
	var err error
	switch e.format {
	case FormatOllama:
		vecs, err = e.embedOllama(ctx, texts)
	case FormatOpenAI:
		vecs, err = e.embedOpenAI(ctx, texts)
	default:
		return nil, fmt.Errorf("localml: unsupported format %q", e.format)
	}
	if err != nil {
		e.mu.Lock()
		e.lastProbeAt = time.Now()
		e.lastProbeOK = false
		e.hasProbeData = true
		e.mu.Unlock()
		return nil, err
	}
	if len(vecs) != len(texts) {
		return nil, fmt.Errorf("localml: expected %d embeddings, got %d", len(texts), len(vecs))
	}
	for i := range vecs {
		if len(vecs[i]) == 0 {
			return nil, fmt.Errorf("localml: empty embedding at index %d", i)
		}
		if e.dims.Load() == 0 {
			e.dims.Store(int32(len(vecs[i])))
		}
		vecs[i] = domain.NormalizeL2(vecs[i])
	}
	e.mu.Lock()
	e.lastProbeAt = time.Now()
	e.lastProbeOK = true
	e.hasProbeData = true
	e.mu.Unlock()
	return vecs, nil
}

func (e *HTTPEmbedder) embedOllama(ctx context.Context, texts []string) ([][]float32, error) {
	payload, err := json.Marshal(map[string]any{
		"model":      e.model,
		"input":      texts,
		"keep_alive": "15m",
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.baseURL+"/api/embed", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := e.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("localml ollama status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var decoded struct {
		Embeddings [][]float32 `json:"embeddings"`
	}
	if err := json.Unmarshal(body, &decoded); err != nil {
		return nil, fmt.Errorf("localml decode ollama response: %w", err)
	}
	return decoded.Embeddings, nil
}

func (e *HTTPEmbedder) embedOpenAI(ctx context.Context, texts []string) ([][]float32, error) {
	endpoint := e.baseURL + "/v1/embeddings"
	if strings.HasSuffix(e.baseURL, "/v1") {
		endpoint = e.baseURL + "/embeddings"
	}
	payload, err := json.Marshal(map[string]any{
		"model": e.model,
		"input": texts,
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := e.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("localml openai status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var decoded struct {
		Data []struct {
			Index     int       `json:"index"`
			Embedding []float32 `json:"embedding"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &decoded); err != nil {
		return nil, fmt.Errorf("localml decode openai response: %w", err)
	}
	out := make([][]float32, len(texts))
	for _, item := range decoded.Data {
		if item.Index < 0 || item.Index >= len(out) {
			return nil, fmt.Errorf("localml invalid embedding index %d", item.Index)
		}
		out[item.Index] = item.Embedding
	}
	return out, nil
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
