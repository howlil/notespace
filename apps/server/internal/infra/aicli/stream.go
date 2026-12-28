package aicli

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/domain/apperr"
)

const maxStreamLineBytes = 4 << 20 // 4 MiB max single JSONL frame

// GenerateStream executes the sandboxed CLI provider while draining stdout incrementally
// and forwarding token deltas, activity notices, and usage metrics to onEvent.
func (r *Runner) GenerateStream(
	ctx context.Context,
	req domain.AIGenerateRequest,
	onEvent domain.AIStreamCallback,
) (domain.AIGenerateResult, error) {
	if req.ProviderID == domain.ProviderLocalHTTP {
		if r.localHTTP == nil {
			return domain.AIGenerateResult{}, domain.ErrAIProviderUnavailable
		}
		model := strings.TrimSpace(req.Model)
		if model != "" && !safeModelNameRe.MatchString(model) {
			return domain.AIGenerateResult{}, domain.ErrAIInvalid
		}
		attachments, err := domain.ValidateAIAttachments(req.Attachments)
		if err != nil {
			return domain.AIGenerateResult{}, err
		}
		timeout := req.Timeout
		if timeout <= 0 {
			timeout = r.defaultTimeout
		}
		if timeout > domain.MaxAIGenerateTimeout {
			timeout = domain.MaxAIGenerateTimeout
		}
		runCtx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()
		return r.localHTTP.generateStream(runCtx, req.Prompt, attachments, model, onEvent)
	}

	preset, ok := findPreset(req.ProviderID)
	if !ok {
		return domain.AIGenerateResult{}, domain.ErrAIInvalid
	}

	model := strings.TrimSpace(req.Model)
	if model != "" && !safeModelNameRe.MatchString(model) {
		return domain.AIGenerateResult{}, domain.ErrAIInvalid
	}
	effort := strings.ToLower(strings.TrimSpace(req.ThinkingEffort))
	if !domain.ValidThinkingEffort(effort) {
		return domain.AIGenerateResult{}, domain.ErrAIInvalid
	}
	attachments, err := domain.ValidateAIAttachments(req.Attachments)
	if err != nil {
		return domain.AIGenerateResult{}, err
	}

	binPath, err := r.resolveBinary(preset)
	if err != nil {
		return domain.AIGenerateResult{}, domain.ErrAIProviderUnavailable
	}

	timeout := req.Timeout
	if timeout <= 0 {
		timeout = r.defaultTimeout
	}
	if timeout > domain.MaxAIGenerateTimeout {
		timeout = domain.MaxAIGenerateTimeout
	}

	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	// Prefer warm persistent strict-read-only sessions (Codex app-server or ACP) when
	// supported by the binary, falling back transparently to one-shot CLI mode otherwise.
	if preset.id == domain.ProviderCodex && r.codexSlot != nil {
		fp := binaryFingerprint(binPath)
		if !r.isACPUnsupported(domain.ProviderCodex, fp) {
			if codexRes, codexErr, handled := r.tryGenerateCodexRPC(runCtx, preset, binPath, fp, req.Prompt, attachments, model, effort, onEvent); handled {
				return codexRes, codexErr
			}
		}
	}
	if spec, hasACP := acpSpecFor(preset.id); hasACP && r.pool != nil {
		fp := binaryFingerprint(binPath)
		if !r.isACPUnsupported(preset.id, fp) {
			if acpRes, acpErr, handled := r.tryGenerateACP(runCtx, preset, binPath, fp, spec, req.Prompt, attachments, model, effort, onEvent); handled {
				return acpRes, acpErr
			}
		}
	}

	if len(attachments) > 0 && preset.id != domain.ProviderClaude {
		return domain.AIGenerateResult{}, apperr.Invalid(fmt.Sprintf("%s does not support image attachments.", preset.displayName))
	}

	tmpDir, err := os.MkdirTemp("", "notespace-aicli-*")
	if err != nil {
		return domain.AIGenerateResult{}, fmt.Errorf("create sandbox cwd: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	claudeMultimodal := preset.id == domain.ProviderClaude && len(attachments) > 0
	streamingClaude := (onEvent != nil || claudeMultimodal) && preset.id == domain.ProviderClaude

	stdinPayload := req.Prompt
	if claudeMultimodal {
		stdinPayload, err = formatClaudeMultimodalInput(req.Prompt, attachments)
		if err != nil {
			return domain.AIGenerateResult{}, fmt.Errorf("encode %s image stdin: %w", preset.displayName, err)
		}
	} else if preset.formatStdin != nil {
		stdinPayload, err = preset.formatStdin(req.Prompt)
		if err != nil {
			return domain.AIGenerateResult{}, fmt.Errorf("encode %s stdin: %w", preset.displayName, err)
		}
	}

	args := preset.buildArgs(model, effort)
	if streamingClaude {
		args = buildClaudeStreamArgs(model, effort, claudeMultimodal)
	}

	cmd := exec.CommandContext(runCtx, binPath, args...)
	cmd.Dir = tmpDir
	cmd.Stdin = strings.NewReader(stdinPayload)
	cmd.Env = r.filteredEnv()

	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		return domain.AIGenerateResult{}, fmt.Errorf("attach %s stdout pipe: %w", preset.displayName, err)
	}
	var stderr limitedBuffer
	stderr.max = maxOutputBytes
	cmd.Stderr = &stderr

	started := time.Now()
	cleanup, err := startCommand(runCtx, cmd)
	if err != nil {
		return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("Failed to start %s: %v", preset.displayName, err))
	}
	defer cleanup()

	var stdout limitedBuffer
	stdout.max = maxOutputBytes

	var ttftMs int64
	var usage *domain.AIUsageSnapshot
	markFirstToken := func() {
		if ttftMs == 0 {
			ms := time.Since(started).Milliseconds()
			if ms <= 0 {
				ms = 1
			}
			ttftMs = ms
		}
	}
	emit := func(ev domain.AIStreamEvent) {
		if onEvent == nil {
			return
		}
		if ev.Kind == "delta" && strings.TrimSpace(ev.Delta) != "" {
			markFirstToken()
		}
		onEvent(ev)
	}

	switch {
	case streamingClaude:
		usage = consumeClaudeStream(stdoutPipe, &stdout, emit)
	case preset.id == domain.ProviderAgy:
		usage = consumeAgyStream(stdoutPipe, &stdout, emit)
	default:
		consumePlainStream(stdoutPipe, &stdout, emit, markFirstToken)
	}

	runErr := cmd.Wait()
	elapsed := time.Since(started)

	if runCtx.Err() == context.DeadlineExceeded {
		return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("%s timed out after %s", preset.displayName, timeout.Round(time.Second)))
	}
	if ctx.Err() != nil {
		return domain.AIGenerateResult{}, ctx.Err()
	}
	if runErr != nil {
		errSnippet := strings.TrimSpace(stderr.String())
		combinedErr := errSnippet + "\n" + strings.TrimSpace(stdout.String())
		if classifyAuthFailure(combinedErr) {
			meta := capabilityMetaFor(preset.id)
			r.cache.store(preset.id, readinessCacheEntry{
				BinaryFingerprint:     binaryFingerprint(binPath),
				ReadinessState:        domain.AIReadinessAuthRequired,
				Reason:                fmt.Sprintf("%s requires sign-in.", preset.displayName),
				Recovery:              meta.authRecovery,
				ThinkingEfforts:       append([]string(nil), meta.thinkingEfforts...),
				DefaultThinkingEffort: meta.defaultThinkingEffort,
				CheckedAt:             time.Now().UTC(),
			})
			return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("%s requires sign-in. %s", preset.displayName, meta.authRecovery))
		}
		if errSnippet == "" && preset.parseOutput != nil {
			if _, parseErr := preset.parseOutput(stdout.String()); parseErr != nil {
				return domain.AIGenerateResult{}, parseErr
			}
		}
		if len(errSnippet) > 240 {
			errSnippet = errSnippet[:240]
		}
		if errSnippet != "" {
			return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("%s failed: %s", preset.displayName, errSnippet))
		}
		return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("%s exited with error: %v", preset.displayName, runErr))
	}

	rawOutput := stdout.String()
	if streamingClaude {
		if parsed, ok := parseClaudeStreamOutput(rawOutput); ok {
			rawOutput = parsed
		}
	} else if preset.parseOutput != nil {
		parsed, parseErr := preset.parseOutput(rawOutput)
		if parseErr != nil {
			return domain.AIGenerateResult{}, parseErr
		}
		rawOutput = parsed
	}

	if ttftMs > 0 {
		if usage == nil {
			usage = &domain.AIUsageSnapshot{TTFTMs: ttftMs}
		} else if usage.TTFTMs == 0 {
			usage.TTFTMs = ttftMs
		}
		emit(domain.AIStreamEvent{Kind: "usage", Usage: usage})
	}

	return domain.AIGenerateResult{
		RawOutput: rawOutput,
		Duration:  elapsed,
		TTFTMs:    ttftMs,
		Usage:     usage,
	}, nil
}

func (r *Runner) tryGenerateACP(
	runCtx context.Context,
	preset providerPreset,
	binPath string,
	fp string,
	spec acpSpec,
	prompt string,
	attachments []domain.AIAttachmentInput,
	model string,
	effort string,
	onEvent domain.AIStreamCallback,
) (domain.AIGenerateResult, error, bool) {
	// Bound opportunistic ACP handshake so a non-ACP binary never consumes the turn budget.
	handshakeCtx, handshakeCancel := context.WithTimeout(runCtx, 2500*time.Millisecond)
	entry, client, err := r.pool.acquire(handshakeCtx, preset.id, preset.displayName, binPath, spec, r.filteredEnv())
	handshakeCancel()
	if err != nil {
		if classifyAuthFailure(err.Error()) {
			meta := capabilityMetaFor(preset.id)
			r.cache.store(preset.id, readinessCacheEntry{
				BinaryFingerprint:     fp,
				ReadinessState:        domain.AIReadinessAuthRequired,
				Reason:                fmt.Sprintf("%s requires sign-in.", preset.displayName),
				Recovery:              meta.authRecovery,
				ThinkingEfforts:       append([]string(nil), meta.thinkingEfforts...),
				DefaultThinkingEffort: meta.defaultThinkingEffort,
				CheckedAt:             time.Now().UTC(),
			})
			return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("%s requires sign-in. %s", preset.displayName, meta.authRecovery)), true
		}
		// Binary does not speak ACP (or older CLI version): remember fingerprint and fall back to one-shot.
		r.markACPUnsupported(preset.id, fp)
		return domain.AIGenerateResult{}, nil, false
	}

	res, promptErr := client.prompt(runCtx, prompt, attachments, model, effort, onEvent)
	if promptErr != nil {
		r.pool.release(entry, false)
		if runCtx.Err() == context.DeadlineExceeded {
			return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("%s timed out", preset.displayName)), true
		}
		if runCtx.Err() != nil {
			return domain.AIGenerateResult{}, runCtx.Err(), true
		}
		if classifyAuthFailure(promptErr.Error()) {
			meta := capabilityMetaFor(preset.id)
			r.cache.store(preset.id, readinessCacheEntry{
				BinaryFingerprint:     fp,
				ReadinessState:        domain.AIReadinessAuthRequired,
				Reason:                fmt.Sprintf("%s requires sign-in.", preset.displayName),
				Recovery:              meta.authRecovery,
				ThinkingEfforts:       append([]string(nil), meta.thinkingEfforts...),
				DefaultThinkingEffort: meta.defaultThinkingEffort,
				CheckedAt:             time.Now().UTC(),
			})
			return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("%s requires sign-in. %s", preset.displayName, meta.authRecovery)), true
		}
		return domain.AIGenerateResult{}, apperr.Unavailable(promptErr.Error()), true
	}

	r.pool.releaseAndRotate(entry, true, model, effort)
	return res, nil, true
}

func buildClaudeStreamArgs(model, effort string, streamInput bool) []string {
	args := []string{
		"-p",
		"--tools", "",
		"--permission-mode", "plan",
	}
	if streamInput {
		args = append(args, "--input-format", "stream-json")
	}
	args = append(args,
		"--output-format", "stream-json",
		"--verbose",
		"--include-partial-messages",
	)
	if model != "" {
		args = append(args, "--model", model)
	}
	if effort != "" {
		args = append(args, "--effort", effort)
	}
	return args
}

func formatClaudeMultimodalInput(prompt string, attachments []domain.AIAttachmentInput) (string, error) {
	content := make([]map[string]any, 0, len(attachments)+1)
	for _, att := range attachments {
		content = append(content, map[string]any{
			"type": "image",
			"source": map[string]any{
				"type":       "base64",
				"media_type": att.MimeType,
				"data":       att.DataBase64,
			},
		})
	}
	content = append(content, map[string]any{
		"type": "text",
		"text": prompt,
	})
	frame := map[string]any{
		"type": "user",
		"message": map[string]any{
			"role":    "user",
			"content": content,
		},
	}
	raw, err := json.Marshal(frame)
	if err != nil {
		return "", err
	}
	return string(raw) + "\n", nil
}

func consumePlainStream(r io.Reader, dst *limitedBuffer, emit func(domain.AIStreamEvent), markFirstToken func()) {
	buf := make([]byte, 4096)
	for {
		n, err := r.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			_, _ = dst.Write(chunk)
			text := string(chunk)
			if strings.TrimSpace(text) != "" {
				markFirstToken()
			}
			emit(domain.AIStreamEvent{Kind: "delta", Delta: text})
		}
		if err != nil {
			return
		}
	}
}

func consumeAgyStream(r io.Reader, dst *limitedBuffer, emit func(domain.AIStreamEvent)) *domain.AIUsageSnapshot {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 64*1024), maxStreamLineBytes)
	var usage *domain.AIUsageSnapshot
	var sawThoughtActivity bool
	for scanner.Scan() {
		line := scanner.Text()
		_, _ = dst.Write([]byte(line + "\n"))
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || !strings.HasPrefix(trimmed, "{") {
			continue
		}
		var ev struct {
			Event   string `json:"event"`
			Delta   string `json:"delta"`
			Text    string `json:"text"`
			Message *struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"message"`
			Result *struct {
				Response string `json:"response"`
				Usage    *struct {
					InputTokens  int64 `json:"input_tokens"`
					OutputTokens int64 `json:"output_tokens"`
				} `json:"usage"`
			} `json:"result"`
		}
		if err := json.Unmarshal([]byte(trimmed), &ev); err != nil {
			continue
		}
		switch ev.Event {
		case "delta", "chunk", "message_delta":
			delta := ev.Delta
			if delta == "" {
				delta = ev.Text
			}
			if delta != "" {
				emit(domain.AIStreamEvent{Kind: "delta", Delta: delta})
			}
		case "thought", "thinking":
			if !sawThoughtActivity {
				sawThoughtActivity = true
				emit(domain.AIStreamEvent{Kind: "activity", Activity: "Reasoning…"})
			}
			thought := ev.Delta
			if thought == "" {
				thought = ev.Text
			}
			if thought != "" {
				emit(domain.AIStreamEvent{Kind: "thought", Thought: thought})
			}
		case "message":
			if ev.Message != nil && ev.Message.Role == "assistant" && ev.Message.Content != "" {
				emit(domain.AIStreamEvent{Kind: "delta", Delta: ev.Message.Content})
			}
		case "result":
			if ev.Result != nil && ev.Result.Usage != nil {
				usage = &domain.AIUsageSnapshot{
					InputTokens:  ev.Result.Usage.InputTokens,
					OutputTokens: ev.Result.Usage.OutputTokens,
				}
			}
		}
	}
	return usage
}

func consumeClaudeStream(r io.Reader, dst *limitedBuffer, emit func(domain.AIStreamEvent)) *domain.AIUsageSnapshot {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 64*1024), maxStreamLineBytes)
	var usage *domain.AIUsageSnapshot
	var sawDelta bool
	var sawThoughtActivity bool

	for scanner.Scan() {
		line := scanner.Text()
		_, _ = dst.Write([]byte(line + "\n"))
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || !strings.HasPrefix(trimmed, "{") {
			continue
		}
		var frame struct {
			Type  string `json:"type"`
			Event *struct {
				Type  string `json:"type"`
				Delta *struct {
					Type     string `json:"type"`
					Text     string `json:"text"`
					Thinking string `json:"thinking"`
				} `json:"delta"`
			} `json:"event"`
			Message *struct {
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"message"`
			Usage *struct {
				InputTokens          int64 `json:"input_tokens"`
				CacheReadInputTokens int64 `json:"cache_read_input_tokens"`
				OutputTokens         int64 `json:"output_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal([]byte(trimmed), &frame); err != nil {
			continue
		}
		switch frame.Type {
		case "stream_event":
			if frame.Event != nil && frame.Event.Type == "content_block_delta" && frame.Event.Delta != nil {
				if frame.Event.Delta.Type == "text_delta" && frame.Event.Delta.Text != "" {
					sawDelta = true
					emit(domain.AIStreamEvent{Kind: "delta", Delta: frame.Event.Delta.Text})
				} else if frame.Event.Delta.Type == "thinking_delta" {
					if !sawThoughtActivity {
						sawThoughtActivity = true
						emit(domain.AIStreamEvent{Kind: "activity", Activity: "Thinking…"})
					}
					thought := frame.Event.Delta.Thinking
					if thought == "" {
						thought = frame.Event.Delta.Text
					}
					if thought != "" {
						emit(domain.AIStreamEvent{Kind: "thought", Thought: thought})
					}
				}
			}
		case "assistant":
			if !sawDelta && frame.Message != nil {
				for _, part := range frame.Message.Content {
					if part.Type == "text" && part.Text != "" {
						emit(domain.AIStreamEvent{Kind: "delta", Delta: part.Text})
					}
				}
			}
		case "result":
			if frame.Usage != nil {
				usage = &domain.AIUsageSnapshot{
					InputTokens:       frame.Usage.InputTokens,
					CachedInputTokens: frame.Usage.CacheReadInputTokens,
					OutputTokens:      frame.Usage.OutputTokens,
				}
			}
		}
	}
	return usage
}

func parseClaudeStreamOutput(raw string) (string, bool) {
	var deltaBuf strings.Builder
	var lastResult string
	var lastAssistant string
	foundFrame := false

	for _, line := range strings.Split(raw, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || !strings.HasPrefix(trimmed, "{") {
			continue
		}
		var frame struct {
			Type   string `json:"type"`
			Result string `json:"result"`
			Event  *struct {
				Type  string `json:"type"`
				Delta *struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"delta"`
			} `json:"event"`
			Message *struct {
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"message"`
		}
		if err := json.Unmarshal([]byte(trimmed), &frame); err != nil {
			continue
		}
		switch frame.Type {
		case "stream_event":
			foundFrame = true
			if frame.Event != nil && frame.Event.Type == "content_block_delta" &&
				frame.Event.Delta != nil && frame.Event.Delta.Type == "text_delta" {
				deltaBuf.WriteString(frame.Event.Delta.Text)
			}
		case "assistant":
			foundFrame = true
			if frame.Message != nil {
				var sb strings.Builder
				for _, part := range frame.Message.Content {
					if part.Type == "text" {
						sb.WriteString(part.Text)
					}
				}
				if sb.Len() > 0 {
					lastAssistant = sb.String()
				}
			}
		case "result":
			foundFrame = true
			if frame.Result != "" {
				lastResult = frame.Result
			}
		}
	}
	if !foundFrame {
		return "", false
	}
	if lastResult != "" {
		return lastResult, true
	}
	if deltaBuf.Len() > 0 {
		return deltaBuf.String(), true
	}
	return lastAssistant, lastAssistant != ""
}
