package aicli

import (
	"bufio"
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
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/domain/apperr"
)

const (
	localHTTPDisplayName = "Local / HTTP API"
	localHTTPProbeMax    = 4 << 20 // 4 MiB max /models payload
)

// LocalHTTPOptions configures an optional OpenAI-compatible HTTP LLM endpoint
// (e.g. Ollama http://127.0.0.1:11434/v1, LM Studio http://127.0.0.1:1234/v1, or opt-in remote HTTPS).
type LocalHTTPOptions struct {
	BaseURL     string
	Model       string
	APIKey      string
	AllowRemote bool
	Client      *http.Client
}

type localHTTPProvider struct {
	baseURL string
	model   string
	apiKey  string
	client  *http.Client
}

func newLocalHTTPProviderFromEnv() (*localHTTPProvider, error) {
	rawURL := strings.TrimSpace(os.Getenv("NOTESPACE_LLM_BASE_URL"))
	if rawURL == "" {
		return nil, nil
	}
	allowRemote := strings.EqualFold(strings.TrimSpace(os.Getenv("NOTESPACE_LLM_ALLOW_REMOTE")), "1") ||
		strings.EqualFold(strings.TrimSpace(os.Getenv("NOTESPACE_LLM_ALLOW_REMOTE")), "true")
	return newLocalHTTPProvider(LocalHTTPOptions{
		BaseURL:     rawURL,
		Model:       strings.TrimSpace(os.Getenv("NOTESPACE_LLM_MODEL")),
		APIKey:      strings.TrimSpace(os.Getenv("NOTESPACE_LLM_API_KEY")),
		AllowRemote: allowRemote,
	})
}

func newLocalHTTPProvider(opts LocalHTTPOptions) (*localHTTPProvider, error) {
	rawURL := strings.TrimRight(strings.TrimSpace(opts.BaseURL), "/")
	if rawURL == "" {
		return nil, nil
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return nil, fmt.Errorf("aicli local_http: invalid BaseURL %q", rawURL)
	}
	host := strings.ToLower(strings.TrimSpace(parsed.Hostname()))
	if !isLoopbackHost(host) {
		if !opts.AllowRemote {
			return nil, fmt.Errorf("aicli local_http: non-loopback host %q rejected (set NOTESPACE_LLM_ALLOW_REMOTE=1 with https:// to opt in)", host)
		}
		if parsed.Scheme != "https" {
			return nil, fmt.Errorf("aicli local_http: remote endpoint %q must use https://", rawURL)
		}
	}
	client := opts.Client
	if client == nil {
		client = &http.Client{}
	}
	return &localHTTPProvider{
		baseURL: rawURL,
		model:   strings.TrimSpace(opts.Model),
		apiKey:  strings.TrimSpace(opts.APIKey),
		client:  client,
	}, nil
}

func isLoopbackHost(host string) bool {
	if host == "localhost" {
		return true
	}
	if ip := net.ParseIP(host); ip != nil {
		return ip.IsLoopback()
	}
	return false
}

func (p *localHTTPProvider) completionsURL() string {
	if strings.HasSuffix(strings.ToLower(p.baseURL), "/chat/completions") {
		return p.baseURL
	}
	return p.baseURL + "/chat/completions"
}

func (p *localHTTPProvider) modelsURL() string {
	base := p.baseURL
	if strings.HasSuffix(strings.ToLower(base), "/chat/completions") {
		base = base[:len(base)-len("/chat/completions")]
	}
	return base + "/models"
}

func (p *localHTTPProvider) setAuthHeader(req *http.Request) {
	if p.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+p.apiKey)
	}
}

func (p *localHTTPProvider) probe(ctx context.Context) domain.AIProviderStatus {
	st := domain.AIProviderStatus{
		ID:           domain.ProviderLocalHTTP,
		DisplayName:  localHTTPDisplayName,
		Available:    true,
		BinaryPath:   p.baseURL,
		ImageInput:   true,
		DefaultModel: p.model,
		CheckedAt:    time.Now().UTC().Format(time.RFC3339),
	}

	probeCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, p.modelsURL(), nil)
	if err != nil {
		st.ReadinessState = domain.AIReadinessUnsupported
		st.Reason = fmt.Sprintf("Invalid HTTP provider URL: %v", err)
		return st
	}
	p.setAuthHeader(req)

	resp, err := p.client.Do(req)
	if err != nil {
		st.ReadinessState = domain.AIReadinessUnsupported
		st.Reason = fmt.Sprintf("Cannot reach %s (%v)", p.baseURL, err)
		st.Recovery = "Start your local OpenAI-compatible server (Ollama / LM Studio) or verify NOTESPACE_LLM_BASE_URL."
		return st
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		st.ReadinessState = domain.AIReadinessAuthRequired
		st.Reason = fmt.Sprintf("Endpoint %s returned HTTP %d", p.baseURL, resp.StatusCode)
		st.Recovery = "Verify NOTESPACE_LLM_API_KEY and restart Notespace."
		return st
	}

	body, _ := io.ReadAll(io.LimitReader(resp.Body, localHTTPProbeMax))
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		var parsed struct {
			Data []struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		if json.Unmarshal(body, &parsed) == nil && len(parsed.Data) > 0 {
			models := make([]domain.AIModelOption, 0, len(parsed.Data))
			for _, m := range parsed.Data {
				id := strings.TrimSpace(m.ID)
				if id == "" {
					continue
				}
				models = append(models, domain.AIModelOption{
					ID:          id,
					DisplayName: id,
					ImageInput:  true,
				})
			}
			st.Models = models
			if st.DefaultModel == "" && len(models) > 0 {
				st.DefaultModel = models[0].ID
			}
		}
		st.ReadinessState = domain.AIReadinessReady
		return st
	}

	// Some minimal servers don't implement /models; if model is configured, mark ready.
	if st.DefaultModel != "" {
		st.ReadinessState = domain.AIReadinessReady
		return st
	}
	st.ReadinessState = domain.AIReadinessUnsupported
	st.Reason = fmt.Sprintf("Endpoint %s returned HTTP %d on /models", p.baseURL, resp.StatusCode)
	return st
}

func (p *localHTTPProvider) generateStream(
	ctx context.Context,
	prompt string,
	attachments []domain.AIAttachmentInput,
	model string,
	onEvent domain.AIStreamCallback,
) (domain.AIGenerateResult, error) {
	chosenModel := strings.TrimSpace(model)
	if chosenModel == "" {
		chosenModel = p.model
	}
	if chosenModel == "" {
		return domain.AIGenerateResult{}, apperr.Invalid("No model selected for Local / HTTP API provider. Set NOTESPACE_LLM_MODEL or pick a model in the AI Engine menu.")
	}

	var userContent any = prompt
	if len(attachments) > 0 {
		parts := make([]map[string]any, 0, len(attachments)+1)
		parts = append(parts, map[string]any{"type": "text", "text": prompt})
		for _, att := range attachments {
			parts = append(parts, map[string]any{
				"type": "image_url",
				"image_url": map[string]any{
					"url": "data:" + att.MimeType + ";base64," + att.DataBase64,
				},
			})
		}
		userContent = parts
	}

	payload := map[string]any{
		"model": chosenModel,
		"messages": []map[string]any{
			{"role": "user", "content": userContent},
		},
		"stream":         true,
		"stream_options": map[string]any{"include_usage": true},
		"temperature":    0.1,
	}
	reqBytes, err := json.Marshal(payload)
	if err != nil {
		return domain.AIGenerateResult{}, err
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, p.completionsURL(), bytes.NewReader(reqBytes))
	if err != nil {
		return domain.AIGenerateResult{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream, application/json")
	p.setAuthHeader(httpReq)

	started := time.Now()
	resp, err := p.client.Do(httpReq)
	if err != nil {
		return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("Local / HTTP API request failed: %v", err))
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		detail := strings.TrimSpace(string(errBody))
		if len(detail) > 220 {
			detail = detail[:220]
		}
		return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("Local / HTTP API returned HTTP %d: %s", resp.StatusCode, detail))
	}

	var (
		fullText strings.Builder
		ttftMs   int64
		usage    *domain.AIUsageSnapshot
	)
	markFirst := func() {
		if ttftMs == 0 {
			ms := time.Since(started).Milliseconds()
			if ms <= 0 {
				ms = 1
			}
			ttftMs = ms
		}
	}

	contentType := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(contentType, "application/json") && !strings.Contains(contentType, "text/event-stream") {
		raw, rErr := io.ReadAll(io.LimitReader(resp.Body, maxOutputBytes))
		if rErr != nil {
			return domain.AIGenerateResult{}, rErr
		}
		var single struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
			Usage *struct {
				PromptTokens     int64 `json:"prompt_tokens"`
				CompletionTokens int64 `json:"completion_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal(raw, &single); err != nil {
			return domain.AIGenerateResult{}, fmt.Errorf("parse http llm response: %w", err)
		}
		if len(single.Choices) > 0 {
			text := single.Choices[0].Message.Content
			fullText.WriteString(text)
			if text != "" {
				markFirst()
				if onEvent != nil {
					onEvent(domain.AIStreamEvent{Kind: "delta", Delta: text})
				}
			}
		}
		if single.Usage != nil {
			usage = &domain.AIUsageSnapshot{
				InputTokens:  single.Usage.PromptTokens,
				OutputTokens: single.Usage.CompletionTokens,
				TTFTMs:       ttftMs,
			}
			if onEvent != nil {
				onEvent(domain.AIStreamEvent{Kind: "usage", Usage: usage})
			}
		}
		return domain.AIGenerateResult{
			RawOutput: fullText.String(),
			Duration:  time.Since(started),
			TTFTMs:    ttftMs,
			Usage:     usage,
		}, nil
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), maxStreamLineBytes)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
				} `json:"delta"`
			} `json:"choices"`
			Usage *struct {
				PromptTokens     int64 `json:"prompt_tokens"`
				CompletionTokens int64 `json:"completion_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			continue
		}
		for _, ch := range chunk.Choices {
			if ch.Delta.ReasoningContent != "" && onEvent != nil {
				onEvent(domain.AIStreamEvent{Kind: "thought", Thought: ch.Delta.ReasoningContent})
			}
			if ch.Delta.Content != "" {
				markFirst()
				fullText.WriteString(ch.Delta.Content)
				if onEvent != nil {
					onEvent(domain.AIStreamEvent{Kind: "delta", Delta: ch.Delta.Content})
				}
			}
		}
		if chunk.Usage != nil && (chunk.Usage.PromptTokens > 0 || chunk.Usage.CompletionTokens > 0) {
			usage = &domain.AIUsageSnapshot{
				InputTokens:  chunk.Usage.PromptTokens,
				OutputTokens: chunk.Usage.CompletionTokens,
				TTFTMs:       ttftMs,
			}
			if onEvent != nil {
				onEvent(domain.AIStreamEvent{Kind: "usage", Usage: usage})
			}
		}
	}
	if err := scanner.Err(); err != nil && fullText.Len() == 0 {
		return domain.AIGenerateResult{}, err
	}
	return domain.AIGenerateResult{
		RawOutput: fullText.String(),
		Duration:  time.Since(started),
		TTFTMs:    ttftMs,
		Usage:     usage,
	}, nil
}
