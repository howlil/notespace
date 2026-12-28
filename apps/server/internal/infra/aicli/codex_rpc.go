package aicli

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/domain/apperr"
)

const (
	codexRPCStartupTimeout = 12 * time.Second
	codexRPCTurnTimeout    = 90 * time.Second
	maxCodexRPCFrameBytes  = 8 << 20
)

type codexReadinessInfo struct {
	ReadinessState        string
	Reason                string
	Recovery              string
	ImageInput            bool
	Models                []domain.AIModelOption
	DefaultModel          string
	ThinkingEfforts       []string
	DefaultThinkingEffort string
	RateLimits            []domain.AIProviderRateLimit
}

type codexRPCClient struct {
	binPath string
	cwd     string

	cmd     *exec.Cmd
	stdin   io.WriteCloser
	stdout  *bufio.Reader
	stderr  *limitedBuffer
	cleanup func()
	cancel  context.CancelFunc

	nextID uint64

	mu     sync.Mutex
	closed bool
}

func launchCodexRPC(handshakeCtx context.Context, binPath string, baseEnv []string) (*codexRPCClient, error) {
	tmpDir, err := os.MkdirTemp("", "notespace-aicli-codex-*")
	if err != nil {
		return nil, fmt.Errorf("create codex sandbox cwd: %w", err)
	}

	procCtx, procCancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(procCtx, binPath, "app-server", "--stdio")
	cmd.Dir = tmpDir
	cmd.Env = append([]string(nil), baseEnv...)

	stdinPipe, err := cmd.StdinPipe()
	if err != nil {
		procCancel()
		_ = os.RemoveAll(tmpDir)
		return nil, fmt.Errorf("codex stdin pipe: %w", err)
	}
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		procCancel()
		_ = stdinPipe.Close()
		_ = os.RemoveAll(tmpDir)
		return nil, fmt.Errorf("codex stdout pipe: %w", err)
	}
	stderrBuf := &limitedBuffer{max: 8192}
	cmd.Stderr = stderrBuf

	cleanup, err := startCommand(procCtx, cmd)
	if err != nil {
		procCancel()
		_ = stdinPipe.Close()
		_ = os.RemoveAll(tmpDir)
		return nil, fmt.Errorf("start codex app-server: %w", err)
	}

	c := &codexRPCClient{
		binPath: binPath,
		cwd:     tmpDir,
		cmd:     cmd,
		stdin:   stdinPipe,
		stdout:  bufio.NewReaderSize(stdoutPipe, 64*1024),
		stderr:  stderrBuf,
		cleanup: cleanup,
		cancel:  procCancel,
	}

	if _, _, err := c.request(handshakeCtx, "initialize", map[string]any{
		"clientInfo": map[string]any{
			"name":    "notespace",
			"title":   "Notespace",
			"version": "1.0.0",
		},
	}, codexRPCStartupTimeout); err != nil {
		c.Close()
		return nil, err
	}
	if err := c.sendJSON(map[string]any{"method": "initialized", "params": map[string]any{}}); err != nil {
		c.Close()
		return nil, err
	}
	return c, nil
}

func (c *codexRPCClient) Close() {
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

func (c *codexRPCClient) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

func (c *codexRPCClient) sendJSON(v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	_, err = c.stdin.Write(raw)
	return err
}

func (c *codexRPCClient) readFrameWithTimeout(ctx context.Context, timeout time.Duration) (map[string]any, error) {
	type readRes struct {
		line []byte
		err  error
	}
	ch := make(chan readRes, 1)
	go func() {
		line, err := readBoundedLine(c.stdout, maxCodexRPCFrameBytes)
		ch <- readRes{line: line, err: err}
	}()

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-timer.C:
		return nil, errors.New("Codex app-server response timed out")
	case res := <-ch:
		if res.err != nil {
			if errors.Is(res.err, io.EOF) {
				detail := strings.TrimSpace(c.stderr.String())
				if detail != "" {
					return nil, fmt.Errorf("Codex app-server disconnected: %s", detail)
				}
				return nil, errors.New("Codex app-server disconnected")
			}
			return nil, res.err
		}
		var frame map[string]any
		if err := json.Unmarshal(res.line, &frame); err != nil {
			return nil, fmt.Errorf("Codex app-server invalid JSON-RPC frame: %w", err)
		}
		return frame, nil
	}
}

// declineIncomingRequest deterministically refuses any interactive approval or host
// tool RPC sent by Codex app-server to preserve Notespace's strict read-only boundary.
func (c *codexRPCClient) declineIncomingRequest(frame map[string]any) error {
	idVal, hasID := frame["id"]
	method, _ := frame["method"].(string)
	if !hasID || method == "" {
		return nil
	}
	lower := strings.ToLower(method)
	if strings.Contains(lower, "approval") || strings.Contains(lower, "permission") {
		return c.sendJSON(map[string]any{
			"id":     idVal,
			"result": map[string]any{"decision": "decline"},
		})
	}
	return c.sendJSON(map[string]any{
		"id": idVal,
		"error": map[string]any{
			"code":    -32601,
			"message": "Host tool execution is disabled in Notespace read-only mode.",
		},
	})
}

func (c *codexRPCClient) request(
	ctx context.Context,
	method string,
	params any,
	timeout time.Duration,
) (map[string]any, []map[string]any, error) {
	c.nextID++
	id := c.nextID
	if err := c.sendJSON(map[string]any{
		"id":     id,
		"method": method,
		"params": params,
	}); err != nil {
		return nil, nil, err
	}

	deadline := time.Now().Add(timeout)
	var notifications []map[string]any
	for {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return nil, notifications, fmt.Errorf("Codex %s timed out", method)
		}
		frame, err := c.readFrameWithTimeout(ctx, remaining)
		if err != nil {
			return nil, notifications, err
		}
		if isIncomingRPCRequest(frame) {
			if replyErr := c.declineIncomingRequest(frame); replyErr != nil {
				return nil, notifications, replyErr
			}
			continue
		}
		if matchesRPCID(frame, id) {
			if errObj, hasErr := frame["error"]; hasErr && errObj != nil {
				return nil, notifications, fmt.Errorf("Codex %s failed: %s", method, extractRPCErrorText(errObj))
			}
			res, _ := frame["result"].(map[string]any)
			return res, notifications, nil
		}
		if len(notifications) < 512 {
			notifications = append(notifications, frame)
		}
	}
}

func (c *codexRPCClient) probeReadiness(ctx context.Context) (codexReadinessInfo, error) {
	meta := capabilityMetaFor(domain.ProviderCodex)
	info := codexReadinessInfo{
		ReadinessState:        domain.AIReadinessReady,
		ThinkingEfforts:       append([]string(nil), meta.thinkingEfforts...),
		DefaultThinkingEffort: meta.defaultThinkingEffort,
	}

	accountRes, _, err := c.request(ctx, "account/read", map[string]any{"refreshToken": false}, 6*time.Second)
	if err != nil {
		return info, err
	}
	if authRequired, msg := codexAccountNeedsAuth(accountRes); authRequired {
		info.ReadinessState = domain.AIReadinessAuthRequired
		info.Reason = msg
		info.Recovery = meta.authRecovery
		return info, nil
	}

	modelsRes, _, err := c.request(ctx, "model/list", map[string]any{
		"limit":         100,
		"includeHidden": true,
	}, 6*time.Second)
	if err != nil {
		return info, err
	}

	cfgRes, _, cfgErr := c.request(ctx, "config/read", map[string]any{
		"cwd":           c.cwd,
		"includeLayers": false,
	}, 4*time.Second)
	var cfgModel, cfgEffort string
	var cfgWindow int
	if cfgErr == nil {
		cfgModel, cfgEffort, cfgWindow = parseCodexConfigResult(cfgRes)
	}

	models, defModel, imageInput, efforts, defEffort := parseCodexModelsResult(modelsRes, cfgModel, cfgEffort, cfgWindow)
	info.Models = models
	info.DefaultModel = defModel
	info.ImageInput = imageInput
	if len(efforts) > 0 {
		info.ThinkingEfforts = efforts
	}
	if defEffort != "" {
		info.DefaultThinkingEffort = defEffort
	}

	if limitsRes, _, limErr := c.request(ctx, "account/rateLimits/read", nil, 2*time.Second); limErr == nil {
		info.RateLimits = parseCodexRateLimits(limitsRes)
	}
	return info, nil
}

func (c *codexRPCClient) probeRateLimits(ctx context.Context) ([]domain.AIProviderRateLimit, error) {
	res, _, err := c.request(ctx, "account/rateLimits/read", nil, 4*time.Second)
	if err != nil {
		return nil, err
	}
	return parseCodexRateLimits(res), nil
}

func (c *codexRPCClient) runTurn(
	ctx context.Context,
	prompt string,
	attachments []domain.AIAttachmentInput,
	model string,
	effort string,
	onEvent domain.AIStreamCallback,
) (domain.AIGenerateResult, error) {
	started := time.Now()

	// Write ephemeral PNG attachments inside the isolated sandbox dir and remove immediately after turn.
	var tempImages []string
	defer func() {
		for _, p := range tempImages {
			_ = os.Remove(p)
		}
	}()
	for idx, att := range attachments {
		decoded, err := base64.StdEncoding.DecodeString(att.DataBase64)
		if err != nil {
			return domain.AIGenerateResult{}, domain.ErrAIInvalid
		}
		imgPath := filepath.Join(c.cwd, fmt.Sprintf("attachment-%d-%d.png", time.Now().UnixNano(), idx))
		if err := os.WriteFile(imgPath, decoded, 0o600); err != nil {
			return domain.AIGenerateResult{}, fmt.Errorf("stage codex attachment: %w", err)
		}
		tempImages = append(tempImages, imgPath)
	}

	threadParams := map[string]any{
		"cwd":            c.cwd,
		"sandbox":        "read-only",
		"approvalPolicy": "never",
	}
	if model != "" {
		threadParams["model"] = model
	}
	if effort != "" {
		threadParams["reasoningEffort"] = effort
	}
	threadRes, _, err := c.request(ctx, "thread/start", threadParams, codexRPCStartupTimeout)
	if err != nil {
		return domain.AIGenerateResult{}, err
	}
	threadID := extractCodexThreadID(threadRes)
	if threadID == "" {
		return domain.AIGenerateResult{}, errors.New("Codex returned no thread ID")
	}

	inputs := make([]map[string]any, 0, 1+len(tempImages))
	inputs = append(inputs, map[string]any{"type": "text", "text": prompt})
	for _, imgPath := range tempImages {
		inputs = append(inputs, map[string]any{"type": "localImage", "path": imgPath})
	}
	turnParams := map[string]any{
		"threadId": threadID,
		"input":    inputs,
	}
	if model != "" {
		turnParams["model"] = model
	}
	if effort != "" {
		turnParams["effort"] = effort
	}
	turnRes, buffered, err := c.request(ctx, "turn/start", turnParams, codexRPCStartupTimeout)
	if err != nil {
		return domain.AIGenerateResult{}, err
	}
	turnID := extractCodexTurnID(turnRes)
	if turnID == "" {
		return domain.AIGenerateResult{}, errors.New("Codex returned no turn ID")
	}

	var deltaBuf strings.Builder
	var finalAgentText string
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

	processNotification := func(frame map[string]any) (done bool, turnErr error) {
		if !codexEventMatchesTurn(frame, threadID, turnID) {
			return false, nil
		}
		method, _ := frame["method"].(string)
		params, _ := frame["params"].(map[string]any)
		switch method {
		case "item/agentMessage/delta":
			if delta, _ := params["delta"].(string); delta != "" {
				deltaBuf.WriteString(delta)
				if strings.TrimSpace(delta) != "" {
					markFirstToken()
				}
				if onEvent != nil {
					onEvent(domain.AIStreamEvent{Kind: "delta", Delta: delta})
				}
			}
		case "item/reasoning/summaryTextDelta", "item/reasoning/textDelta":
			if onEvent != nil {
				if !sawThoughtActivity {
					sawThoughtActivity = true
					onEvent(domain.AIStreamEvent{Kind: "activity", Activity: "Reasoning…"})
				}
				thoughtDelta, _ := params["delta"].(string)
				if thoughtDelta == "" {
					thoughtDelta, _ = params["text"].(string)
				}
				if thoughtDelta != "" {
					onEvent(domain.AIStreamEvent{Kind: "thought", Thought: thoughtDelta})
				}
			}
		case "item/completed":
			item, _ := params["item"].(map[string]any)
			if itemType, _ := item["type"].(string); itemType == "agentMessage" {
				if text, _ := item["text"].(string); text != "" {
					finalAgentText = text
				}
			}
		case "thread/tokenUsage/updated":
			if u := extractCodexUsage(params); u != nil {
				usage = u
			}
		case "turn/completed":
			turnObj, _ := params["turn"].(map[string]any)
			status, _ := turnObj["status"].(string)
			if status == "completed" {
				return true, nil
			}
			if status == "interrupted" {
				return true, context.Canceled
			}
			errMsg := ""
			if errObj, ok := turnObj["error"].(map[string]any); ok {
				errMsg, _ = errObj["message"].(string)
			}
			if errMsg == "" {
				errMsg = "Codex turn did not complete."
			}
			return true, errors.New(errMsg)
		}
		return false, nil
	}

	for _, msg := range buffered {
		if done, turnErr := processNotification(msg); done {
			if turnErr != nil {
				return domain.AIGenerateResult{}, turnErr
			}
			return finishCodexTurn(started, ttftMs, usage, finalAgentText, deltaBuf.String(), onEvent), nil
		}
	}

	for {
		frame, err := c.readFrameWithTimeout(ctx, codexRPCTurnTimeout)
		if err != nil {
			if ctx.Err() != nil {
				_ = c.sendJSON(map[string]any{
					"method": "turn/interrupt",
					"params": map[string]any{"threadId": threadID, "turnId": turnID},
				})
				return domain.AIGenerateResult{}, ctx.Err()
			}
			return domain.AIGenerateResult{}, err
		}
		if isIncomingRPCRequest(frame) {
			if replyErr := c.declineIncomingRequest(frame); replyErr != nil {
				return domain.AIGenerateResult{}, replyErr
			}
			continue
		}
		if done, turnErr := processNotification(frame); done {
			if turnErr != nil {
				return domain.AIGenerateResult{}, turnErr
			}
			return finishCodexTurn(started, ttftMs, usage, finalAgentText, deltaBuf.String(), onEvent), nil
		}
	}
}

func finishCodexTurn(
	started time.Time,
	ttftMs int64,
	usage *domain.AIUsageSnapshot,
	finalText string,
	accumulated string,
	onEvent domain.AIStreamCallback,
) domain.AIGenerateResult {
	out := finalText
	if out == "" {
		out = accumulated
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
		RawOutput: out,
		Duration:  time.Since(started),
		TTFTMs:    ttftMs,
		Usage:     usage,
	}
}

func codexAccountNeedsAuth(res map[string]any) (bool, string) {
	if res == nil {
		return false, ""
	}
	account := res["account"]
	if account == nil {
		if reqAuth, ok := res["requiresOpenaiAuth"].(bool); ok && reqAuth {
			return true, "Codex needs sign-in."
		}
	}
	return false, ""
}

func parseCodexConfigResult(res map[string]any) (model, effort string, contextWindow int) {
	cfg, _ := res["config"].(map[string]any)
	if cfg == nil {
		return "", "", 0
	}
	if m, ok := cfg["model"].(string); ok && safeModelNameRe.MatchString(strings.TrimSpace(m)) {
		model = strings.TrimSpace(m)
	}
	for _, k := range []string{"model_reasoning_effort", "reasoning_effort"} {
		if e, ok := cfg[k].(string); ok {
			e = strings.ToLower(strings.TrimSpace(e))
			if e != "" && domain.ValidThinkingEffort(e) {
				effort = e
				break
			}
		}
	}
	if cw, ok := cfg["model_context_window"].(float64); ok && cw > 0 {
		contextWindow = int(cw)
	}
	return model, effort, contextWindow
}

func parseCodexModelsResult(
	res map[string]any,
	cfgModel string,
	cfgEffort string,
	cfgWindow int,
) (models []domain.AIModelOption, defaultModel string, imageInput bool, efforts []string, defaultEffort string) {
	data, _ := res["data"].([]any)
	defaultModel = cfgModel
	for _, raw := range data {
		item, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		id, _ := item["model"].(string)
		if strings.TrimSpace(id) == "" {
			id, _ = item["id"].(string)
		}
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		hidden, _ := item["hidden"].(bool)
		if hidden && id != cfgModel {
			continue
		}
		displayName, _ := item["displayName"].(string)
		if strings.TrimSpace(displayName) == "" {
			displayName = id
		}
		ctxWin := 0
		if cw, ok := item["contextWindow"].(float64); ok && cw > 0 {
			ctxWin = int(cw)
		} else if id == cfgModel && cfgWindow > 0 {
			ctxWin = cfgWindow
		}
		hasImg := false
		if mods, ok := item["inputModalities"].([]any); ok {
			for _, m := range mods {
				if s, _ := m.(string); s == "image" {
					hasImg = true
					break
				}
			}
		}
		var modelEfforts []string
		seen := map[string]bool{}
		if rawEffs, ok := item["supportedReasoningEfforts"].([]any); ok {
			for _, re := range rawEffs {
				var eStr string
				if s, ok := re.(string); ok {
					eStr = s
				} else if obj, ok := re.(map[string]any); ok {
					eStr, _ = obj["reasoningEffort"].(string)
				}
				eStr = strings.ToLower(strings.TrimSpace(eStr))
				if eStr != "" && domain.ValidThinkingEffort(eStr) && !seen[eStr] {
					seen[eStr] = true
					modelEfforts = append(modelEfforts, eStr)
				}
			}
		}
		modelDefEffort, _ := item["defaultReasoningEffort"].(string)
		modelDefEffort = strings.ToLower(strings.TrimSpace(modelDefEffort))
		if id == cfgModel && cfgEffort != "" && (len(modelEfforts) == 0 || seen[cfgEffort]) {
			modelDefEffort = cfgEffort
		}
		if isDef, _ := item["isDefault"].(bool); isDef && defaultModel == "" {
			defaultModel = id
		}
		if hasImg {
			imageInput = true
		}
		if id == defaultModel || (len(efforts) == 0 && len(modelEfforts) > 0) {
			if len(modelEfforts) > 0 {
				efforts = modelEfforts
			}
			if modelDefEffort != "" {
				defaultEffort = modelDefEffort
			}
		}
		models = append(models, domain.AIModelOption{
			ID:                    id,
			DisplayName:           displayName,
			ContextWindow:         ctxWin,
			ImageInput:            hasImg,
			ThinkingEfforts:       modelEfforts,
			DefaultThinkingEffort: modelDefEffort,
		})
	}
	if defaultEffort == "" && cfgEffort != "" {
		defaultEffort = cfgEffort
	}
	return models, defaultModel, imageInput, efforts, defaultEffort
}

func parseCodexRateLimits(res map[string]any) []domain.AIProviderRateLimit {
	if res == nil {
		return nil
	}
	var out []domain.AIProviderRateLimit
	if byID, ok := res["rateLimitsByLimitId"].(map[string]any); ok && len(byID) > 0 {
		keys := make([]string, 0, len(byID))
		for k := range byID {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool {
			if keys[i] == "codex" {
				return true
			}
			if keys[j] == "codex" {
				return false
			}
			return keys[i] < keys[j]
		})
		multiple := len(keys) > 1
		for _, k := range keys {
			appendCodexLimitGroup(k, byID[k], multiple, &out)
		}
		return out
	}
	if single, ok := res["rateLimits"]; ok && single != nil {
		appendCodexLimitGroup("codex", single, false, &out)
	}
	return out
}

func appendCodexLimitGroup(key string, raw any, multiple bool, out *[]domain.AIProviderRateLimit) {
	group, ok := raw.(map[string]any)
	if !ok {
		return
	}
	limitID, _ := group["limitId"].(string)
	if strings.TrimSpace(limitID) == "" {
		limitID = key
	}
	displayGroup, _ := group["normalModelSlug"].(string)
	if strings.TrimSpace(displayGroup) == "" {
		displayGroup, _ = group["limitName"].(string)
	}
	if strings.TrimSpace(displayGroup) == "" && (multiple || !strings.EqualFold(limitID, "codex")) {
		displayGroup = limitID
	}

	slots := []struct {
		field         string
		defaultWindow string
		defaultLabel  string
	}{
		{"primary", "5h", "5h limit"},
		{"secondary", "weekly", "Weekly limit"},
	}
	for _, slot := range slots {
		winObj, ok := group[slot.field].(map[string]any)
		if !ok {
			continue
		}
		rawUsed, ok := winObj["usedPercent"].(float64)
		if !ok || math.IsNaN(rawUsed) || math.IsInf(rawUsed, 0) || rawUsed < 0 || rawUsed > 100 {
			continue
		}
		used := int(math.Round(rawUsed))
		rem := 100 - used
		win := slot.defaultWindow
		label := slot.defaultLabel
		if mins, ok := winObj["windowDurationMins"].(float64); ok && mins > 0 {
			switch int64(mins) {
			case 300:
				win, label = "5h", "5h limit"
			case 1440:
				win, label = "daily", "Daily limit"
			case 10080:
				win, label = "weekly", "Weekly limit"
			}
		}
		resetsAt := ""
		switch rv := winObj["resetsAt"].(type) {
		case float64:
			if rv > 0 {
				resetsAt = time.Unix(int64(rv), 0).UTC().Format(time.RFC3339)
			}
		case string:
			resetsAt = strings.TrimSpace(rv)
		}
		*out = append(*out, domain.AIProviderRateLimit{
			ID:               fmt.Sprintf("codex:%s:%s", limitID, slot.field),
			Label:            label,
			Window:           win,
			UsedPercent:      used,
			RemainingPercent: rem,
			ResetsAt:         resetsAt,
			Group:            strings.TrimSpace(displayGroup),
		})
	}
}

func extractCodexThreadID(res map[string]any) string {
	if threadObj, ok := res["thread"].(map[string]any); ok {
		if id, _ := threadObj["id"].(string); strings.TrimSpace(id) != "" {
			return id
		}
	}
	if id, _ := res["threadId"].(string); strings.TrimSpace(id) != "" {
		return id
	}
	return ""
}

func extractCodexTurnID(res map[string]any) string {
	if turnObj, ok := res["turn"].(map[string]any); ok {
		if id, _ := turnObj["id"].(string); strings.TrimSpace(id) != "" {
			return id
		}
	}
	if id, _ := res["turnId"].(string); strings.TrimSpace(id) != "" {
		return id
	}
	return ""
}

func codexEventMatchesTurn(frame map[string]any, threadID, turnID string) bool {
	params, _ := frame["params"].(map[string]any)
	if params == nil {
		return false
	}
	tID, _ := params["turnId"].(string)
	if tID == "" {
		if turnObj, ok := params["turn"].(map[string]any); ok {
			tID, _ = turnObj["id"].(string)
		}
	}
	if tID != turnID {
		return false
	}
	if thID, ok := params["threadId"].(string); ok && thID != "" {
		return thID == threadID
	}
	method, _ := frame["method"].(string)
	return method == "turn/completed"
}

func extractCodexUsage(params map[string]any) *domain.AIUsageSnapshot {
	tu, _ := params["tokenUsage"].(map[string]any)
	if tu == nil {
		return nil
	}
	last, _ := tu["last"].(map[string]any)
	if last == nil {
		return nil
	}
	intField := func(name string) int64 {
		if v, ok := last[name].(float64); ok && v > 0 {
			return int64(v)
		}
		return 0
	}
	inTok := intField("inputTokens")
	outTok := intField("outputTokens")
	cached := intField("cachedInputTokens")
	reason := intField("reasoningOutputTokens")
	if inTok == 0 && outTok == 0 && cached == 0 && reason == 0 {
		return nil
	}
	return &domain.AIUsageSnapshot{
		InputTokens:           inTok,
		CachedInputTokens:     cached,
		OutputTokens:          outTok,
		ReasoningOutputTokens: reason,
	}
}

// codexSessionSlot holds at most one warm Codex app-server process with idle eviction.
type codexSessionSlot struct {
	mu       sync.Mutex
	client   *codexRPCClient
	lastUsed time.Time
	closed   bool
	stopCh   chan struct{}
	once     sync.Once
}

func newCodexSessionSlot() *codexSessionSlot {
	s := &codexSessionSlot{stopCh: make(chan struct{})}
	go s.reapLoop()
	return s
}

func (s *codexSessionSlot) acquire(ctx context.Context, binPath string, env []string) (*codexRPCClient, error) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, context.Canceled
	}
	if s.client != nil && !s.client.isClosed() && s.client.binPath == binPath {
		s.lastUsed = time.Now()
		return s.client, nil
	}
	if s.client != nil {
		s.client.Close()
		s.client = nil
	}
	client, err := launchCodexRPC(ctx, binPath, env)
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	s.client = client
	s.lastUsed = time.Now()
	return client, nil
}

func (s *codexSessionSlot) release(keepAlive bool) {
	if !keepAlive && s.client != nil {
		s.client.Close()
		s.client = nil
	} else if s.client != nil {
		s.lastUsed = time.Now()
	}
	s.mu.Unlock()
}

func (s *codexSessionSlot) evict() {
	s.mu.Lock()
	if s.client != nil {
		s.client.Close()
		s.client = nil
	}
	s.mu.Unlock()
}

func (s *codexSessionSlot) Close() {
	s.once.Do(func() {
		s.mu.Lock()
		s.closed = true
		close(s.stopCh)
		if s.client != nil {
			s.client.Close()
			s.client = nil
		}
		s.mu.Unlock()
	})
}

func (s *codexSessionSlot) reapLoop() {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-s.stopCh:
			return
		case now := <-ticker.C:
			if s.mu.TryLock() {
				if s.client != nil && now.Sub(s.lastUsed) > warmSessionIdleTTL {
					s.client.Close()
					s.client = nil
				}
				s.mu.Unlock()
			}
		}
	}
}

func (r *Runner) tryGenerateCodexRPC(
	runCtx context.Context,
	preset providerPreset,
	binPath string,
	fp string,
	prompt string,
	attachments []domain.AIAttachmentInput,
	model string,
	effort string,
	onEvent domain.AIStreamCallback,
) (domain.AIGenerateResult, error, bool) {
	if r.codexSlot == nil {
		return domain.AIGenerateResult{}, nil, false
	}
	handshakeCtx, handshakeCancel := context.WithTimeout(runCtx, 2500*time.Millisecond)
	client, err := r.codexSlot.acquire(handshakeCtx, binPath, r.filteredEnv())
	handshakeCancel()
	if err != nil {
		if classifyAuthFailure(err.Error()) {
			meta := capabilityMetaFor(domain.ProviderCodex)
			r.cache.store(domain.ProviderCodex, readinessCacheEntry{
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
		r.markACPUnsupported(domain.ProviderCodex, fp)
		return domain.AIGenerateResult{}, nil, false
	}

	res, turnErr := client.runTurn(runCtx, prompt, attachments, model, effort, onEvent)
	if turnErr != nil {
		r.codexSlot.release(false)
		if runCtx.Err() == context.DeadlineExceeded {
			return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("%s timed out", preset.displayName)), true
		}
		if runCtx.Err() != nil {
			return domain.AIGenerateResult{}, runCtx.Err(), true
		}
		if classifyAuthFailure(turnErr.Error()) {
			meta := capabilityMetaFor(domain.ProviderCodex)
			r.cache.store(domain.ProviderCodex, readinessCacheEntry{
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
		return domain.AIGenerateResult{}, apperr.Unavailable(turnErr.Error()), true
	}
	r.codexSlot.release(true)
	return res, nil, true
}
