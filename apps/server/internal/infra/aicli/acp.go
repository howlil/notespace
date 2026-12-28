package aicli

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

const (
	acpStartupTimeout  = 15 * time.Second
	acpRotateTimeout   = 6 * time.Second
	acpTurnIdleTimeout = 90 * time.Second
	maxACPFrameBytes   = 8 << 20 // 8 MiB max single JSON-RPC frame
)

type acpSpec struct {
	args         []string
	authenticate string
	extraEnv     []string
}

var acpProviderSpecs = map[domain.CLIProviderID]acpSpec{
	domain.ProviderAgy: {
		args: []string{"acp", "--stdio"},
	},
	domain.ProviderGemini: {
		args: []string{"--acp"},
	},
	domain.ProviderCopilot: {
		args: []string{"--acp"},
	},
	domain.ProviderCursor: {
		args:         []string{"acp"},
		authenticate: "cursor_login",
	},
}

func acpSpecFor(id domain.CLIProviderID) (acpSpec, bool) {
	spec, ok := acpProviderSpecs[id]
	return spec, ok
}

type acpSessionInfo struct {
	SessionID             string
	ImageInput            bool
	ContextWindow         int
	ModelConfigID         string
	ThoughtConfigID       string
	Models                []domain.AIModelOption
	DefaultModel          string
	ThinkingEfforts       []string
	DefaultThinkingEffort string
	AppliedModel          string
	AppliedEffort         string
}

type acpClient struct {
	providerID domain.CLIProviderID
	name       string
	spec       acpSpec
	binPath    string
	cwd        string

	cmd     *exec.Cmd
	stdin   io.WriteCloser
	stdout  *bufio.Reader
	stderr  *limitedBuffer
	cleanup func()
	cancel  context.CancelFunc

	nextID       uint64
	session      acpSessionInfo
	sessionDirty bool

	mu     sync.Mutex
	closed bool
}

func launchACPClient(
	handshakeCtx context.Context,
	providerID domain.CLIProviderID,
	displayName string,
	binPath string,
	spec acpSpec,
	baseEnv []string,
) (*acpClient, error) {
	tmpDir, err := os.MkdirTemp("", "notespace-aicli-acp-*")
	if err != nil {
		return nil, fmt.Errorf("create sandbox cwd: %w", err)
	}

	// Process lifetime is decoupled from handshakeCtx so warm sessions stay alive
	// after a short /warm or first-turn handshake completes; Close() tears it down.
	procCtx, procCancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(procCtx, binPath, spec.args...)
	cmd.Dir = tmpDir
	env := append([]string(nil), baseEnv...)
	env = append(env, spec.extraEnv...)
	cmd.Env = env

	stdinPipe, err := cmd.StdinPipe()
	if err != nil {
		procCancel()
		_ = os.RemoveAll(tmpDir)
		return nil, fmt.Errorf("acp stdin pipe: %w", err)
	}
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		procCancel()
		_ = stdinPipe.Close()
		_ = os.RemoveAll(tmpDir)
		return nil, fmt.Errorf("acp stdout pipe: %w", err)
	}
	stderrBuf := &limitedBuffer{max: 8192}
	cmd.Stderr = stderrBuf

	cleanup, err := startCommand(procCtx, cmd)
	if err != nil {
		procCancel()
		_ = stdinPipe.Close()
		_ = os.RemoveAll(tmpDir)
		return nil, fmt.Errorf("start %s ACP: %w", displayName, err)
	}

	c := &acpClient{
		providerID: providerID,
		name:       displayName,
		spec:       spec,
		binPath:    binPath,
		cwd:        tmpDir,
		cmd:        cmd,
		stdin:      stdinPipe,
		stdout:     bufio.NewReaderSize(stdoutPipe, 64*1024),
		stderr:     stderrBuf,
		cleanup:    cleanup,
		cancel:     procCancel,
	}

	if err := c.openSession(handshakeCtx); err != nil {
		c.Close()
		return nil, err
	}
	return c, nil
}

func (c *acpClient) Close() {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.closed = true
	c.mu.Unlock()

	if c.stdin != nil {
		_ = c.stdin.Close()
	}
	if c.cancel != nil {
		c.cancel()
	}
	if c.cleanup != nil {
		c.cleanup()
	}
	if c.cmd != nil {
		_ = c.cmd.Wait()
	}
	if c.cwd != "" {
		_ = os.RemoveAll(c.cwd)
	}
}

func (c *acpClient) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

func (c *acpClient) sendJSON(v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	_, err = c.stdin.Write(raw)
	return err
}

func (c *acpClient) sendRequest(method string, params any) (uint64, error) {
	c.nextID++
	id := c.nextID
	err := c.sendJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
		"params":  params,
	})
	return id, err
}

func (c *acpClient) sendNotification(method string, params any) error {
	return c.sendJSON(map[string]any{
		"jsonrpc": "2.0",
		"method":  method,
		"params":  params,
	})
}

func (c *acpClient) readFrameWithTimeout(ctx context.Context, timeout time.Duration) (map[string]any, error) {
	type readRes struct {
		line []byte
		err  error
	}
	ch := make(chan readRes, 1)
	go func() {
		line, err := readBoundedLine(c.stdout, maxACPFrameBytes)
		ch <- readRes{line: line, err: err}
	}()

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-timer.C:
		return nil, fmt.Errorf("%s ACP response timed out", c.name)
	case res := <-ch:
		if res.err != nil {
			if errors.Is(res.err, io.EOF) {
				detail := strings.TrimSpace(c.stderr.String())
				if detail != "" {
					return nil, fmt.Errorf("%s ACP disconnected: %s", c.name, detail)
				}
				return nil, fmt.Errorf("%s ACP disconnected", c.name)
			}
			return nil, res.err
		}
		var frame map[string]any
		if err := json.Unmarshal(res.line, &frame); err != nil {
			return nil, fmt.Errorf("%s ACP invalid JSON-RPC frame: %w", c.name, err)
		}
		return frame, nil
	}
}

func readBoundedLine(r *bufio.Reader, maxBytes int) ([]byte, error) {
	var out []byte
	for {
		frag, isPrefix, err := r.ReadLine()
		if len(frag) > 0 {
			if len(out)+len(frag) > maxBytes {
				return nil, fmt.Errorf("ACP frame exceeds %d bytes", maxBytes)
			}
			out = append(out, frag...)
		}
		if err != nil {
			if errors.Is(err, io.EOF) && len(out) > 0 {
				return out, nil
			}
			return nil, err
		}
		if !isPrefix {
			if len(strings.TrimSpace(string(out))) == 0 {
				out = out[:0]
				continue
			}
			return out, nil
		}
	}
}

// handleIncomingRequest enforces Notespace's strict read-only sandbox on ACP sessions:
// every permission prompt is deterministically declined and every host tool RPC
// (filesystem, terminal, etc.) is rejected with JSON-RPC Method Not Found (-32601).
func (c *acpClient) handleIncomingRequest(frame map[string]any) error {
	idVal, hasID := frame["id"]
	method, _ := frame["method"].(string)
	if !hasID || method == "" {
		return nil
	}
	if method == "session/request_permission" {
		rejectID := findACPRejectOptionID(frame["params"])
		outcome := map[string]any{"outcome": "cancelled"}
		if rejectID != "" {
			outcome = map[string]any{"outcome": "selected", "optionId": rejectID}
		}
		return c.sendJSON(map[string]any{
			"jsonrpc": "2.0",
			"id":      idVal,
			"result":  map[string]any{"outcome": outcome},
		})
	}
	return c.sendJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      idVal,
		"error": map[string]any{
			"code":    -32601,
			"message": "Host tool execution is disabled in Notespace read-only mode.",
		},
	})
}

func findACPRejectOptionID(rawParams any) string {
	params, ok := rawParams.(map[string]any)
	if !ok {
		return ""
	}
	options, ok := params["options"].([]any)
	if !ok {
		return ""
	}
	for _, wantKind := range []string{"reject_once", "reject_always"} {
		for _, item := range options {
			opt, ok := item.(map[string]any)
			if !ok {
				continue
			}
			kind, _ := opt["kind"].(string)
			optID, _ := opt["optionId"].(string)
			if kind == wantKind && strings.TrimSpace(optID) != "" {
				return optID
			}
		}
	}
	return ""
}

func isIncomingRPCRequest(frame map[string]any) bool {
	method, ok := frame["method"].(string)
	if !ok || method == "" {
		return false
	}
	_, hasID := frame["id"]
	return hasID
}

func matchesRPCID(frame map[string]any, want uint64) bool {
	rawID, ok := frame["id"]
	if !ok {
		return false
	}
	switch v := rawID.(type) {
	case float64:
		return uint64(v) == want
	case int64:
		return uint64(v) == want
	case uint64:
		return v == want
	default:
		return false
	}
}

func (c *acpClient) request(ctx context.Context, method string, params any, timeout time.Duration) (map[string]any, int, error) {
	id, err := c.sendRequest(method, params)
	if err != nil {
		return nil, 0, err
	}
	deadline := time.Now().Add(timeout)
	contextWindow := 0
	for {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return nil, contextWindow, fmt.Errorf("%s ACP %s timed out", c.name, method)
		}
		frame, err := c.readFrameWithTimeout(ctx, remaining)
		if err != nil {
			return nil, contextWindow, err
		}
		if isIncomingRPCRequest(frame) {
			if replyErr := c.handleIncomingRequest(frame); replyErr != nil {
				return nil, contextWindow, replyErr
			}
			continue
		}
		if m, _ := frame["method"].(string); m == "session/update" {
			if size := extractACPContextWindow(frame); size > 0 {
				contextWindow = size
			}
			continue
		}
		if matchesRPCID(frame, id) {
			if errObj, hasErr := frame["error"]; hasErr && errObj != nil {
				return nil, contextWindow, fmt.Errorf("%s ACP %s failed: %s", c.name, method, extractRPCErrorText(errObj))
			}
			res, _ := frame["result"].(map[string]any)
			return res, contextWindow, nil
		}
	}
}

func (c *acpClient) openSession(ctx context.Context) error {
	initRes, _, err := c.request(ctx, "initialize", map[string]any{
		"protocolVersion":    1,
		"clientCapabilities": map[string]any{},
	}, acpStartupTimeout)
	if err != nil {
		return err
	}
	if c.spec.authenticate != "" {
		if _, _, err := c.request(ctx, "authenticate", map[string]any{
			"methodId": c.spec.authenticate,
		}, acpStartupTimeout); err != nil {
			return err
		}
	}
	sessionRes, ctxWindow, err := c.request(ctx, "session/new", map[string]any{
		"cwd": c.cwd,
	}, acpStartupTimeout)
	if err != nil {
		return err
	}
	sessionID, _ := sessionRes["sessionId"].(string)
	if strings.TrimSpace(sessionID) == "" {
		return fmt.Errorf("%s ACP returned empty sessionId", c.name)
	}
	imageInput := extractACPImageCapability(initRes)
	modelCfgID, models, defaultModel := extractACPModels(sessionRes, imageInput, ctxWindow)
	thoughtCfgID, efforts, defaultEffort := extractACPThinkingConfig(sessionRes)

	c.session = acpSessionInfo{
		SessionID:             sessionID,
		ImageInput:            imageInput,
		ContextWindow:         ctxWindow,
		ModelConfigID:         modelCfgID,
		ThoughtConfigID:       thoughtCfgID,
		Models:                models,
		DefaultModel:          defaultModel,
		ThinkingEfforts:       efforts,
		DefaultThinkingEffort: defaultEffort,
	}
	return nil
}

func (c *acpClient) applyRuntimeOptions(ctx context.Context, model, effort string) error {
	if model != "" && model != c.session.AppliedModel {
		if c.session.ModelConfigID != "" {
			updated, _, err := c.request(ctx, "session/set_config_option", map[string]any{
				"sessionId": c.session.SessionID,
				"configId":  c.session.ModelConfigID,
				"value":     model,
			}, acpStartupTimeout)
			if err != nil {
				return err
			}
			if thoughtCfgID, efforts, defEffort := extractACPThinkingConfig(updated); thoughtCfgID != "" {
				c.session.ThoughtConfigID = thoughtCfgID
				c.session.ThinkingEfforts = efforts
				c.session.DefaultThinkingEffort = defEffort
			}
		} else {
			if _, _, err := c.request(ctx, "session/set_model", map[string]any{
				"sessionId": c.session.SessionID,
				"modelId":   model,
			}, acpStartupTimeout); err != nil {
				return err
			}
		}
		c.session.AppliedModel = model
	}
	if effort != "" && effort != c.session.AppliedEffort && c.session.ThoughtConfigID != "" {
		if _, _, err := c.request(ctx, "session/set_config_option", map[string]any{
			"sessionId": c.session.SessionID,
			"configId":  c.session.ThoughtConfigID,
			"value":     effort,
		}, acpStartupTimeout); err != nil {
			return err
		}
		c.session.AppliedEffort = effort
	}
	return nil
}

// rotateSession opens a fresh, empty session/new on the already-warm, already-authenticated
// ACP process so multi-turn prompts never double-accumulate conversation history or leak
// context across unrelated Notespace chats.
func (c *acpClient) rotateSession(ctx context.Context, model, effort string) error {
	sessionRes, ctxWindow, err := c.request(ctx, "session/new", map[string]any{
		"cwd": c.cwd,
	}, acpRotateTimeout)
	if err != nil {
		return err
	}
	sessionID, _ := sessionRes["sessionId"].(string)
	if strings.TrimSpace(sessionID) == "" {
		return fmt.Errorf("%s ACP rotate returned empty sessionId", c.name)
	}
	modelCfgID, models, defaultModel := extractACPModels(sessionRes, c.session.ImageInput, ctxWindow)
	thoughtCfgID, efforts, defaultEffort := extractACPThinkingConfig(sessionRes)

	c.session.SessionID = sessionID
	if ctxWindow > 0 {
		c.session.ContextWindow = ctxWindow
	}
	if modelCfgID != "" {
		c.session.ModelConfigID = modelCfgID
	}
	if len(models) > 0 {
		c.session.Models = models
	}
	if defaultModel != "" {
		c.session.DefaultModel = defaultModel
	}
	if thoughtCfgID != "" {
		c.session.ThoughtConfigID = thoughtCfgID
	}
	if len(efforts) > 0 {
		c.session.ThinkingEfforts = efforts
	}
	if defaultEffort != "" {
		c.session.DefaultThinkingEffort = defaultEffort
	}
	c.session.AppliedModel = ""
	c.session.AppliedEffort = ""
	c.sessionDirty = false

	if model != "" || effort != "" {
		_ = c.applyRuntimeOptions(ctx, model, effort)
	}
	return nil
}

func (c *acpClient) prompt(
	ctx context.Context,
	promptText string,
	attachments []domain.AIAttachmentInput,
	model string,
	effort string,
	onEvent domain.AIStreamCallback,
) (domain.AIGenerateResult, error) {
	if len(attachments) > 0 && !c.session.ImageInput {
		return domain.AIGenerateResult{}, fmt.Errorf("%s ACP runtime does not support image attachments", c.name)
	}
	started := time.Now()
	if c.sessionDirty {
		if err := c.rotateSession(ctx, model, effort); err != nil {
			return domain.AIGenerateResult{}, err
		}
	}
	if err := c.applyRuntimeOptions(ctx, model, effort); err != nil {
		return domain.AIGenerateResult{}, err
	}

	blocks := make([]map[string]any, 0, 1+len(attachments))
	blocks = append(blocks, map[string]any{"type": "text", "text": promptText})
	for _, att := range attachments {
		blocks = append(blocks, map[string]any{
			"type":     "image",
			"data":     att.DataBase64,
			"mimeType": att.MimeType,
		})
	}

	c.sessionDirty = true
	reqID, err := c.sendRequest("session/prompt", map[string]any{
		"sessionId": c.session.SessionID,
		"prompt":    blocks,
	})
	if err != nil {
		return domain.AIGenerateResult{}, err
	}

	var accumulated strings.Builder
	var ttftMs int64
	var usage *domain.AIUsageSnapshot
	var sawThoughtActivity bool
	markFirstToken := func() {
		if ttftMs == 0 {
			ms := time.Since(started).Milliseconds()
			if ms <= 0 {
				ms = 1
			}
			ttftMs = ms
		}
	}

	for {
		frame, err := c.readFrameWithTimeout(ctx, acpTurnIdleTimeout)
		if err != nil {
			if ctx.Err() != nil {
				_ = c.sendNotification("session/cancel", map[string]any{"sessionId": c.session.SessionID})
				return domain.AIGenerateResult{}, ctx.Err()
			}
			return domain.AIGenerateResult{}, err
		}
		if isIncomingRPCRequest(frame) {
			if replyErr := c.handleIncomingRequest(frame); replyErr != nil {
				return domain.AIGenerateResult{}, replyErr
			}
			continue
		}
		if m, _ := frame["method"].(string); m == "session/update" {
			params, _ := frame["params"].(map[string]any)
			update, _ := params["update"].(map[string]any)
			kind, _ := update["sessionUpdate"].(string)
			switch kind {
			case "agent_message_chunk":
				content, _ := update["content"].(map[string]any)
				if cType, _ := content["type"].(string); cType == "text" {
					if delta, _ := content["text"].(string); delta != "" {
						accumulated.WriteString(delta)
						if strings.TrimSpace(delta) != "" {
							markFirstToken()
						}
						if onEvent != nil {
							onEvent(domain.AIStreamEvent{Kind: "delta", Delta: delta})
						}
					}
				}
			case "agent_thought_chunk":
				if onEvent != nil {
					if !sawThoughtActivity {
						sawThoughtActivity = true
						onEvent(domain.AIStreamEvent{Kind: "activity", Activity: "Reasoning…"})
					}
					thoughtText := ""
					if content, ok := update["content"].(map[string]any); ok {
						if txt, ok := content["text"].(string); ok {
							thoughtText = txt
						}
					} else if txt, ok := update["text"].(string); ok {
						thoughtText = txt
					}
					if thoughtText != "" {
						onEvent(domain.AIStreamEvent{Kind: "thought", Thought: thoughtText})
					}
				}
			case "usage_update":
				if size := extractACPContextWindow(frame); size > 0 {
					c.session.ContextWindow = size
				}
			}
			continue
		}
		if matchesRPCID(frame, reqID) {
			if errObj, hasErr := frame["error"]; hasErr && errObj != nil {
				return domain.AIGenerateResult{}, fmt.Errorf("%s ACP prompt failed: %s", c.name, extractRPCErrorText(errObj))
			}
			if res, ok := frame["result"].(map[string]any); ok {
				if u := extractACPUsage(res); u != nil {
					usage = u
				}
			}
			if ttftMs > 0 {
				if usage == nil {
					usage = &domain.AIUsageSnapshot{TTFTMs: ttftMs}
				} else {
					usage.TTFTMs = ttftMs
				}
				if onEvent != nil {
					onEvent(domain.AIStreamEvent{Kind: "usage", Usage: usage})
				}
			}
			return domain.AIGenerateResult{
				RawOutput: accumulated.String(),
				Duration:  time.Since(started),
				TTFTMs:    ttftMs,
				Usage:     usage,
			}, nil
		}
	}
}

func extractRPCErrorText(errObj any) string {
	switch v := errObj.(type) {
	case string:
		return v
	case map[string]any:
		if msg, ok := v["message"].(string); ok && strings.TrimSpace(msg) != "" {
			return msg
		}
	}
	encoded, _ := json.Marshal(errObj)
	return string(encoded)
}

func extractACPImageCapability(initRes map[string]any) bool {
	caps, _ := initRes["agentCapabilities"].(map[string]any)
	promptCaps, _ := caps["promptCapabilities"].(map[string]any)
	img, _ := promptCaps["image"].(bool)
	return img
}

func extractACPContextWindow(frame map[string]any) int {
	params, _ := frame["params"].(map[string]any)
	update, _ := params["update"].(map[string]any)
	if kind, _ := update["sessionUpdate"].(string); kind != "usage_update" {
		return 0
	}
	if size, ok := update["size"].(float64); ok && size > 0 {
		return int(size)
	}
	return 0
}

func extractACPUsage(res map[string]any) *domain.AIUsageSnapshot {
	rawUsage, _ := res["usage"].(map[string]any)
	if rawUsage == nil {
		return nil
	}
	intField := func(name string) int64 {
		if v, ok := rawUsage[name].(float64); ok && v > 0 {
			return int64(v)
		}
		return 0
	}
	inTok := intField("inputTokens")
	outTok := intField("outputTokens")
	cached := intField("cachedReadTokens")
	thought := intField("thoughtTokens")
	if inTok == 0 && outTok == 0 && cached == 0 && thought == 0 {
		return nil
	}
	return &domain.AIUsageSnapshot{
		InputTokens:           inTok,
		CachedInputTokens:     cached,
		OutputTokens:          outTok,
		ReasoningOutputTokens: thought,
	}
}

func findACPConfigOption(sessionRes map[string]any, category string) map[string]any {
	opts, _ := sessionRes["configOptions"].([]any)
	for _, raw := range opts {
		opt, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		cat, _ := opt["category"].(string)
		id, _ := opt["id"].(string)
		if cat == category || id == category {
			return opt
		}
	}
	return nil
}

func extractACPModels(sessionRes map[string]any, imageInput bool, ctxWindow int) (string, []domain.AIModelOption, string) {
	if opt := findACPConfigOption(sessionRes, "model"); opt != nil {
		cfgID, _ := opt["id"].(string)
		defModel, _ := opt["currentValue"].(string)
		rawList, _ := opt["options"].([]any)
		var models []domain.AIModelOption
		for _, item := range rawList {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			id, _ := m["value"].(string)
			if strings.TrimSpace(id) == "" {
				continue
			}
			name, _ := m["name"].(string)
			if name == "" {
				name, _ = m["label"].(string)
			}
			if name == "" {
				name = id
			}
			models = append(models, domain.AIModelOption{
				ID:            id,
				DisplayName:   name,
				ContextWindow: ctxWindow,
				ImageInput:    imageInput,
			})
		}
		if len(models) > 0 {
			return cfgID, models, defModel
		}
	}
	modelsObj, _ := sessionRes["models"].(map[string]any)
	if modelsObj == nil {
		return "", nil, ""
	}
	defModel, _ := modelsObj["currentModelId"].(string)
	avail, _ := modelsObj["availableModels"].([]any)
	var models []domain.AIModelOption
	for _, item := range avail {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		id, _ := m["modelId"].(string)
		if id == "" {
			id, _ = m["id"].(string)
		}
		if strings.TrimSpace(id) == "" {
			continue
		}
		name, _ := m["name"].(string)
		if name == "" {
			name, _ = m["label"].(string)
		}
		if name == "" {
			name = id
		}
		models = append(models, domain.AIModelOption{
			ID:            id,
			DisplayName:   name,
			ContextWindow: ctxWindow,
			ImageInput:    imageInput,
		})
	}
	return "", models, defModel
}

func extractACPThinkingConfig(sessionRes map[string]any) (string, []string, string) {
	opt := findACPConfigOption(sessionRes, "thought_level")
	if opt == nil {
		opt = findACPConfigOption(sessionRes, "reasoning_effort")
	}
	if opt == nil {
		return "", nil, ""
	}
	cfgID, _ := opt["id"].(string)
	if cfgID == "" {
		return "", nil, ""
	}
	rawList, _ := opt["options"].([]any)
	seen := map[string]bool{}
	var efforts []string
	for _, item := range rawList {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		val, _ := m["value"].(string)
		val = strings.ToLower(strings.TrimSpace(val))
		if val == "" || !domain.ValidThinkingEffort(val) || seen[val] {
			continue
		}
		seen[val] = true
		efforts = append(efforts, val)
	}
	if len(efforts) == 0 {
		return "", nil, ""
	}
	def, _ := opt["currentValue"].(string)
	def = strings.ToLower(strings.TrimSpace(def))
	if !seen[def] {
		def = efforts[0]
	}
	return cfgID, efforts, def
}
