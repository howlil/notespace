// Package aicli implements Notespace's sandboxed multi-provider local CLI adapter.
// Only allowlisted CLI presets (codex, claude, agy, gemini, copilot, pi, qodercli,
// opencode, cursor) may run, strictly in read-only / prompt-only mode with stdin input,
// an isolated empty temp directory, bounded stdout/stderr capture, and hard timeouts.
package aicli

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/domain/apperr"
)

const (
	maxOutputBytes     = 2 << 20 // 2 MiB cap on stdout/stderr capture
	detectProbeTimeout = 3 * time.Second

	// agyStrictSettingsJSON overrides session permissions in Antigravity CLI headless mode
	// without saving to disk, blocking tool execution regardless of the user's global settings.
	agyStrictSettingsJSON = `{"toolPermission":"strict","agentMode":"","disableSlashCommands":true,"permissions":{"deny":["command(*)","write_file(*)","read_file(*)","read_url(*)","execute_url(*)","mcp(*)"]}}`
)

var (
	safeModelNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$`)
	ansiEscapeRe    = regexp.MustCompile(`\x1b\[[0-9;]*[A-Za-z]`)
)

type providerPreset struct {
	id          domain.CLIProviderID
	displayName string
	defaultBins []string
	envOverride string
	buildArgs   func(model, effort string) []string
	formatStdin func(prompt string) (string, error)
	parseOutput func(raw string) (string, error)
}

var allowlistedPresets = []providerPreset{
	{
		id:          domain.ProviderCodex,
		displayName: "Codex CLI",
		defaultBins: []string{"codex"},
		envOverride: "NOTESPACE_AI_CODEX_BIN",
		buildArgs: func(model, effort string) []string {
			args := []string{"exec", "--sandbox", "read-only", "--skip-git-repo-check"}
			if model != "" {
				args = append(args, "--model", model)
			}
			if effort != "" {
				args = append(args, "-c", "model_reasoning_effort="+effort)
			}
			// Read prompt strictly from stdin.
			args = append(args, "-")
			return args
		},
	},
	{
		id:          domain.ProviderClaude,
		displayName: "Claude Code CLI",
		defaultBins: []string{"claude"},
		envOverride: "NOTESPACE_AI_CLAUDE_BIN",
		buildArgs: func(model, effort string) []string {
			// --tools "" disables all file/bash tools; prompt is read from stdin.
			args := []string{"-p", "--tools", "", "--permission-mode", "plan", "--output-format", "text"}
			if model != "" {
				args = append(args, "--model", model)
			}
			if effort != "" {
				args = append(args, "--effort", effort)
			}
			return args
		},
	},
	{
		id:          domain.ProviderAgy,
		displayName: "Antigravity CLI",
		defaultBins: []string{"agy"},
		envOverride: "NOTESPACE_AI_AGY_BIN",
		buildArgs: func(model, _ string) []string {
			args := []string{
				"--settings", agyStrictSettingsJSON,
				"--disable-slash-commands",
				"--input-format", "stream-json",
				"--output-format", "stream-json",
			}
			if model != "" {
				args = append(args, "--model", model)
			}
			return args
		},
		formatStdin: formatAgyStreamInput,
		parseOutput: parseAgyStreamOutput,
	},
	{
		id:          domain.ProviderGemini,
		displayName: "Gemini CLI",
		defaultBins: []string{"gemini"},
		envOverride: "NOTESPACE_AI_GEMINI_BIN",
		buildArgs: func(model, _ string) []string {
			// Prompt arrives via stdin; plain text output without interactive approvals.
			args := []string{"-p", "", "--output-format", "text"}
			if model != "" {
				args = append(args, "--model", model)
			}
			return args
		},
	},
	{
		id:          domain.ProviderCopilot,
		displayName: "GitHub Copilot CLI",
		defaultBins: []string{"copilot"},
		envOverride: "NOTESPACE_AI_COPILOT_BIN",
		buildArgs: func(model, _ string) []string {
			args := []string{"-p", "", "--silent", "--allow-all-tools=false"}
			if model != "" {
				args = append(args, "--model", model)
			}
			return args
		},
	},
	{
		id:          domain.ProviderPi,
		displayName: "Pi Coding Agent",
		defaultBins: []string{"pi"},
		envOverride: "NOTESPACE_AI_PI_BIN",
		buildArgs: func(model, effort string) []string {
			// Ephemeral prompt-only print mode with all tools, extensions, MCP, and skills disabled.
			args := []string{
				"-p", "--mode", "text",
				"--no-tools", "--no-extensions", "--no-mcp",
				"--no-skills", "--no-prompt-templates", "--no-session",
			}
			if model != "" {
				args = append(args, "--model", model)
			}
			if effort != "" {
				args = append(args, "--thinking", effort)
			}
			return args
		},
	},
	{
		id:          domain.ProviderQoder,
		displayName: "Qoder CLI",
		defaultBins: []string{"qodercli", "qoder"},
		envOverride: "NOTESPACE_AI_QODER_BIN",
		buildArgs: func(model, _ string) []string {
			// Non-interactive print mode with built-in tools disabled and MCP restricted.
			args := []string{"-p", "--tools", "", "--output-format", "text", "--no-session-persistence", "--strict-mcp-config"}
			if model != "" {
				args = append(args, "--model", model)
			}
			return args
		},
	},
	{
		id:          domain.ProviderOpenCode,
		displayName: "OpenCode CLI",
		defaultBins: []string{"opencode"},
		envOverride: "NOTESPACE_AI_OPENCODE_BIN",
		buildArgs: func(model, _ string) []string {
			args := []string{"run", "--agent", "plan"}
			if model != "" {
				args = append(args, "--model", model)
			}
			return args
		},
	},
	{
		id:          domain.ProviderCursor,
		displayName: "Cursor Agent CLI",
		defaultBins: []string{"agent", "cursor-agent"},
		envOverride: "NOTESPACE_AI_CURSOR_BIN",
		buildArgs: func(model, _ string) []string {
			// Piped print mode without --force stays read-only.
			args := []string{"-p", "--output-format", "text"}
			if model != "" {
				args = append(args, "--model", model)
			}
			return args
		},
	},
}

func findPreset(id domain.CLIProviderID) (providerPreset, bool) {
	for _, p := range allowlistedPresets {
		if p.id == id {
			return p, true
		}
	}
	return providerPreset{}, false
}

// Options configures optional binary overrides, readiness cache path, and search directories.
type Options struct {
	BinaryOverrides map[domain.CLIProviderID]string
	ExtraSearchDirs []string
	DefaultTimeout  time.Duration
	CachePath       string
	LocalHTTP       *LocalHTTPOptions
}

type Runner struct {
	overrides       map[domain.CLIProviderID]string
	extraSearchDirs []string
	defaultTimeout  time.Duration
	cache           *readinessCacheStore
	pool            *acpSessionPool
	codexSlot       *codexSessionSlot
	localHTTP       *localHTTPProvider
	localHTTPErr    string

	pathMu         sync.RWMutex
	livePathDirs   []string
	acpMu          sync.RWMutex
	acpUnsupported map[domain.CLIProviderID]string

	detectMu        sync.RWMutex
	detectCached    []domain.AIProviderStatus
	detectCachedGen uint64
	detectExpiresAt time.Time
}

func NewRunner(opts Options) *Runner {
	timeout := opts.DefaultTimeout
	if timeout <= 0 {
		timeout = domain.DefaultAIGenerateTimeout
	}
	if timeout > domain.MaxAIGenerateTimeout {
		timeout = domain.MaxAIGenerateTimeout
	}
	overrides := make(map[domain.CLIProviderID]string, len(opts.BinaryOverrides))
	for k, v := range opts.BinaryOverrides {
		if domain.ValidCLIProviderID(k) && strings.TrimSpace(v) != "" {
			overrides[k] = strings.TrimSpace(v)
		}
	}
	var extraDirs []string
	for _, d := range opts.ExtraSearchDirs {
		if trimmed := strings.TrimSpace(d); trimmed != "" {
			extraDirs = append(extraDirs, trimmed)
		}
	}
	var (
		httpProv    *localHTTPProvider
		httpProvErr string
	)
	if opts.LocalHTTP != nil {
		if p, err := newLocalHTTPProvider(*opts.LocalHTTP); err != nil {
			httpProvErr = err.Error()
		} else {
			httpProv = p
		}
	} else if len(extraDirs) == 0 {
		if p, err := newLocalHTTPProviderFromEnv(); err != nil {
			httpProvErr = err.Error()
		} else {
			httpProv = p
		}
	}
	r := &Runner{
		overrides:       overrides,
		extraSearchDirs: extraDirs,
		defaultTimeout:  timeout,
		cache:           newReadinessCacheStore(strings.TrimSpace(opts.CachePath)),
		pool:            newACPSessionPool(),
		codexSlot:       newCodexSessionSlot(),
		localHTTP:       httpProv,
		localHTTPErr:    httpProvErr,
		acpUnsupported:  make(map[domain.CLIProviderID]string),
	}
	if len(extraDirs) == 0 {
		r.livePathDirs = readLivePathEntries()
	}
	return r
}

// Close terminates all warm standby CLI workers and cleans up sandbox temp dirs.
func (r *Runner) Close() {
	if r.pool != nil {
		r.pool.Close()
	}
	if r.codexSlot != nil {
		r.codexSlot.Close()
	}
}

func (r *Runner) isACPUnsupported(id domain.CLIProviderID, fp string) bool {
	if fp == "" {
		return false
	}
	r.acpMu.RLock()
	marked := r.acpUnsupported[id]
	r.acpMu.RUnlock()
	return marked == fp
}

func (r *Runner) markACPUnsupported(id domain.CLIProviderID, fp string) {
	if fp == "" {
		return
	}
	r.acpMu.Lock()
	r.acpUnsupported[id] = fp
	r.acpMu.Unlock()
}

// WarmProvider pre-starts a strict read-only warm session (Codex app-server or ACP)
// and enriches the readiness cache with live discovered models/capabilities/limits.
func (r *Runner) WarmProvider(ctx context.Context, id domain.CLIProviderID) error {
	if id == domain.ProviderLocalHTTP {
		if r.localHTTP == nil {
			return domain.ErrAIProviderUnavailable
		}
		return nil
	}
	preset, ok := findPreset(id)
	if !ok {
		return domain.ErrAIInvalid
	}
	binPath, err := r.resolveBinary(preset)
	if err != nil {
		return domain.ErrAIProviderUnavailable
	}
	fp := binaryFingerprint(binPath)
	if r.isACPUnsupported(id, fp) {
		return nil
	}
	if id == domain.ProviderCodex && r.codexSlot != nil {
		return r.warmCodexRPC(ctx, binPath, fp)
	}
	spec, hasACP := acpSpecFor(id)
	if !hasACP {
		return nil
	}
	entry, client, err := r.pool.acquire(ctx, id, preset.displayName, binPath, spec, r.filteredEnv())
	if err != nil {
		if classifyAuthFailure(err.Error()) {
			meta := capabilityMetaFor(id)
			r.cache.store(id, readinessCacheEntry{
				BinaryFingerprint:     fp,
				ReadinessState:        domain.AIReadinessAuthRequired,
				Reason:                fmt.Sprintf("%s requires sign-in.", preset.displayName),
				Recovery:              meta.authRecovery,
				ThinkingEfforts:       append([]string(nil), meta.thinkingEfforts...),
				DefaultThinkingEffort: meta.defaultThinkingEffort,
				CheckedAt:             time.Now().UTC(),
			})
			return err
		}
		r.markACPUnsupported(id, fp)
		return nil
	}
	info := client.session
	r.pool.release(entry, true)

	// Enrich cached readiness with live ACP models & thinking config if discovered.
	now := time.Now().UTC()
	existing, hit := r.cache.lookup(id, fp, now)
	if hit == cacheMiss {
		meta := capabilityMetaFor(id)
		existing = readinessCacheEntry{
			BinaryFingerprint:     fp,
			ReadinessState:        domain.AIReadinessReady,
			ThinkingEfforts:       append([]string(nil), meta.thinkingEfforts...),
			DefaultThinkingEffort: meta.defaultThinkingEffort,
		}
	}
	existing.BinaryFingerprint = fp
	existing.ReadinessState = domain.AIReadinessReady
	existing.ImageInput = existing.ImageInput || info.ImageInput
	existing.CheckedAt = now
	if len(info.Models) > 0 {
		existing.Models = info.Models
	}
	if info.DefaultModel != "" {
		existing.DefaultModel = info.DefaultModel
	}
	if len(info.ThinkingEfforts) > 0 {
		existing.ThinkingEfforts = info.ThinkingEfforts
	}
	if info.DefaultThinkingEffort != "" {
		existing.DefaultThinkingEffort = info.DefaultThinkingEffort
	}
	r.cache.store(id, existing)
	return nil
}

func (r *Runner) warmCodexRPC(ctx context.Context, binPath, fp string) error {
	client, err := r.codexSlot.acquire(ctx, binPath, r.filteredEnv())
	if err != nil {
		r.markACPUnsupported(domain.ProviderCodex, fp)
		return nil
	}
	info, probeErr := client.probeReadiness(ctx)
	if probeErr != nil {
		r.codexSlot.release(false)
		r.markACPUnsupported(domain.ProviderCodex, fp)
		return nil
	}
	keepWarm := info.ReadinessState == domain.AIReadinessReady
	r.codexSlot.release(keepWarm)

	now := time.Now().UTC()
	existing, hit := r.cache.lookup(domain.ProviderCodex, fp, now)
	if hit == cacheMiss {
		meta := capabilityMetaFor(domain.ProviderCodex)
		existing = readinessCacheEntry{
			BinaryFingerprint:     fp,
			ThinkingEfforts:       append([]string(nil), meta.thinkingEfforts...),
			DefaultThinkingEffort: meta.defaultThinkingEffort,
		}
	}
	existing.BinaryFingerprint = fp
	existing.ReadinessState = info.ReadinessState
	existing.Reason = info.Reason
	existing.Recovery = info.Recovery
	existing.ImageInput = existing.ImageInput || info.ImageInput
	existing.CheckedAt = now
	if len(info.Models) > 0 {
		existing.Models = info.Models
	}
	if info.DefaultModel != "" {
		existing.DefaultModel = info.DefaultModel
	}
	if len(info.ThinkingEfforts) > 0 {
		existing.ThinkingEfforts = info.ThinkingEfforts
	}
	if info.DefaultThinkingEffort != "" {
		existing.DefaultThinkingEffort = info.DefaultThinkingEffort
	}
	r.cache.store(domain.ProviderCodex, existing)
	if len(info.RateLimits) > 0 {
		r.cache.storeRateLimits(domain.ProviderCodex, info.RateLimits, now)
	}
	return nil
}

func (r *Runner) resolveCandidate(candidate string) (string, error) {
	if strings.ContainsAny(candidate, "\x00|&;<>`$") {
		return "", fmt.Errorf("invalid binary path")
	}
	if filepath.IsAbs(candidate) {
		info, err := os.Stat(candidate)
		if err != nil || info.IsDir() {
			return "", fmt.Errorf("binary not found")
		}
		return candidate, nil
	}
	if found, err := exec.LookPath(candidate); err == nil {
		return found, nil
	}
	for _, dir := range r.searchDirs() {
		if found := lookupExecutableInDir(dir, candidate); found != "" {
			return found, nil
		}
	}
	return "", fmt.Errorf("binary %q not found", candidate)
}

func (r *Runner) resolveBinary(preset providerPreset) (string, error) {
	if override, ok := r.overrides[preset.id]; ok && override != "" {
		return r.resolveCandidate(override)
	}
	if envBin := strings.TrimSpace(os.Getenv(preset.envOverride)); envBin != "" {
		return r.resolveCandidate(envBin)
	}
	var lastErr error
	for _, binName := range preset.defaultBins {
		if found, err := r.resolveCandidate(binName); err == nil {
			return found, nil
		} else {
			lastErr = err
		}
	}
	if lastErr != nil {
		return "", lastErr
	}
	return "", fmt.Errorf("binary not found")
}

func (r *Runner) searchDirs() []string {
	if len(r.extraSearchDirs) > 0 {
		return r.extraSearchDirs
	}
	r.pathMu.RLock()
	live := append([]string(nil), r.livePathDirs...)
	r.pathMu.RUnlock()
	defaults := defaultSearchDirs()
	if len(live) == 0 {
		return defaults
	}
	return mergePathEntries(joinPathEntries(live), joinPathEntries(defaults))
}

// defaultSearchDirs returns common user-level CLI install directories so desktop launches
// (which may not inherit interactive shell profile PATH mutations like fnm/nvm/bun) still
// auto-discover installed AI CLIs.
func defaultSearchDirs() []string {
	home, _ := os.UserHomeDir()
	var dirs []string
	add := func(p string) {
		if p != "" {
			dirs = append(dirs, p)
		}
	}

	if runtime.GOOS == "windows" {
		localAppData := os.Getenv("LOCALAPPDATA")
		appData := os.Getenv("APPDATA")
		if localAppData != "" {
			add(filepath.Join(localAppData, "agy", "bin"))
			add(filepath.Join(localAppData, "Programs", "OpenAI", "Codex", "bin"))
			add(filepath.Join(localAppData, "Programs", "Microsoft VS Code", "bin", "copilot-shim"))
			add(filepath.Join(localAppData, "pnpm", "bin"))
			add(filepath.Join(localAppData, "pnpm"))
		}
		if appData != "" {
			add(filepath.Join(appData, "npm"))
			// Check fnm-managed Node installations where global npm shims may live.
			fnmRoot := filepath.Join(appData, "fnm", "node-versions")
			if entries, err := os.ReadDir(fnmRoot); err == nil {
				for _, entry := range entries {
					if entry.IsDir() {
						add(filepath.Join(fnmRoot, entry.Name(), "installation"))
					}
				}
			}
		}
		if home != "" {
			add(filepath.Join(home, ".local", "bin"))
			add(filepath.Join(home, ".bun", "bin"))
			add(filepath.Join(home, ".opencode", "bin"))
			add(filepath.Join(home, ".cursor", "bin"))
		}
		return dirs
	}

	if home != "" {
		add(filepath.Join(home, ".local", "bin"))
		add(filepath.Join(home, ".bun", "bin"))
		add(filepath.Join(home, ".opencode", "bin"))
		add(filepath.Join(home, ".cursor", "bin"))
		add(filepath.Join(home, ".npm-global", "bin"))
	}
	add("/opt/homebrew/bin")
	add("/usr/local/bin")
	return dirs
}

func lookupExecutableInDir(dir, name string) string {
	var candidates []string
	if runtime.GOOS == "windows" {
		if filepath.Ext(name) != "" {
			candidates = []string{name}
		} else {
			candidates = []string{name + ".exe", name + ".cmd", name + ".bat"}
		}
	} else {
		candidates = []string{name}
	}
	for _, c := range candidates {
		full := filepath.Join(dir, c)
		info, err := os.Stat(full)
		if err != nil || info.IsDir() {
			continue
		}
		if runtime.GOOS != "windows" && info.Mode()&0o111 == 0 {
			continue
		}
		return full
	}
	return ""
}

const detectProvidersMemTTL = 30 * time.Second

func cloneProviderStatuses(in []domain.AIProviderStatus) []domain.AIProviderStatus {
	out := make([]domain.AIProviderStatus, len(in))
	for i, st := range in {
		cp := st
		if len(st.Models) > 0 {
			cp.Models = append([]domain.AIModelOption(nil), st.Models...)
		}
		if len(st.ThinkingEfforts) > 0 {
			cp.ThinkingEfforts = append([]string(nil), st.ThinkingEfforts...)
		}
		if len(st.RateLimits) > 0 {
			cp.RateLimits = append([]domain.AIProviderRateLimit(nil), st.RateLimits...)
		}
		out[i] = cp
	}
	return out
}

// DetectProviders performs a zero-subprocess filesystem catalog scan merged with the
// fingerprinted disk readiness cache, memoized in memory for 30s per readiness cache generation
// so per-turn AI requests do not re-stat all 9 provider binaries repeatedly.
func (r *Runner) DetectProviders(_ context.Context) []domain.AIProviderStatus {
	now := time.Now().UTC()
	cacheGen := r.cache.gen.Load()

	r.detectMu.RLock()
	if len(r.detectCached) > 0 && r.detectCachedGen == cacheGen && now.Before(r.detectExpiresAt) {
		out := cloneProviderStatuses(r.detectCached)
		r.detectMu.RUnlock()
		return out
	}
	r.detectMu.RUnlock()

	statuses := make([]domain.AIProviderStatus, len(allowlistedPresets), len(allowlistedPresets)+1)

	for i, preset := range allowlistedPresets {
		meta := capabilityMetaFor(preset.id)
		st := domain.AIProviderStatus{
			ID:                    preset.id,
			DisplayName:           preset.displayName,
			ImageInput:            meta.imageInput,
			ThinkingEfforts:       append([]string(nil), meta.thinkingEfforts...),
			DefaultThinkingEffort: meta.defaultThinkingEffort,
		}
		binPath, err := r.resolveBinary(preset)
		if err != nil {
			primaryBin := string(preset.id)
			if len(preset.defaultBins) > 0 {
				primaryBin = preset.defaultBins[0]
			}
			st.Available = false
			st.ReadinessState = domain.AIReadinessMissing
			st.Reason = fmt.Sprintf("Executable %q not found on PATH", primaryBin)
			st.Recovery = meta.installRecovery
			statuses[i] = st
			continue
		}
		st.Available = true
		st.BinaryPath = binPath
		fp := binaryFingerprint(binPath)
		if cached, hit := r.cache.lookup(preset.id, fp, now); hit != cacheMiss {
			applyCacheEntry(&st, cached, hit == cacheStale)
		} else {
			st.ReadinessState = domain.AIReadinessUnknown
			if len(r.extraSearchDirs) == 0 {
				models, defModel, defEffort := discoverLocalProviderConfig(preset.id)
				st.Models = models
				st.DefaultModel = defModel
				if defEffort != "" {
					st.DefaultThinkingEffort = defEffort
				}
			}
		}
		if limits, _ := r.cache.lookupRateLimits(preset.id, now); len(limits) > 0 {
			st.RateLimits = limits
		}
		statuses[i] = st
	}

	// Append optional Direct Local / OpenAI-compatible HTTP LLM provider status (zero network calls).
	httpStatus := domain.AIProviderStatus{
		ID:          domain.ProviderLocalHTTP,
		DisplayName: localHTTPDisplayName,
		ImageInput:  true,
	}
	switch {
	case r.localHTTP != nil:
		httpStatus.Available = true
		httpStatus.BinaryPath = r.localHTTP.baseURL
		httpStatus.DefaultModel = r.localHTTP.model
		if cached, hit := r.cache.lookup(domain.ProviderLocalHTTP, r.localHTTP.baseURL, now); hit != cacheMiss {
			applyCacheEntry(&httpStatus, cached, hit == cacheStale)
		} else {
			httpStatus.ReadinessState = domain.AIReadinessUnknown
		}
	case r.localHTTPErr != "":
		httpStatus.Available = false
		httpStatus.ReadinessState = domain.AIReadinessUnsupported
		httpStatus.Reason = r.localHTTPErr
		httpStatus.Recovery = "Use a loopback URL (e.g. http://127.0.0.1:11434/v1) or set NOTESPACE_LLM_ALLOW_REMOTE=1 with https://."
	default:
		httpStatus.Available = false
		httpStatus.ReadinessState = domain.AIReadinessMissing
		httpStatus.Reason = "Set NOTESPACE_LLM_BASE_URL to connect Ollama, LM Studio, or an OpenAI-compatible API."
		httpStatus.Recovery = "Example: NOTESPACE_LLM_BASE_URL=http://127.0.0.1:11434/v1 NOTESPACE_LLM_MODEL=qwen2.5:14b"
	}
	statuses = append(statuses, httpStatus)

	r.detectMu.Lock()
	r.detectCached = cloneProviderStatuses(statuses)
	r.detectCachedGen = cacheGen
	r.detectExpiresAt = now.Add(detectProvidersMemTTL)
	r.detectMu.Unlock()
	return statuses
}

// RefreshProviders re-reads live OS PATH (Windows HKLM/HKCU Registry on Windows),
// evicts warm sessions, clears cached readiness entries, and returns an updated catalog.
func (r *Runner) RefreshProviders(ctx context.Context) []domain.AIProviderStatus {
	if len(r.extraSearchDirs) == 0 {
		fresh := readLivePathEntries()
		r.pathMu.Lock()
		r.livePathDirs = fresh
		r.pathMu.Unlock()
	}
	r.acpMu.Lock()
	r.acpUnsupported = make(map[domain.CLIProviderID]string)
	r.acpMu.Unlock()
	if r.pool != nil {
		r.pool.evictAll()
	}
	if r.codexSlot != nil {
		r.codexSlot.evict()
	}
	r.cache.clear()
	return r.DetectProviders(ctx)
}

func (r *Runner) Generate(ctx context.Context, req domain.AIGenerateRequest) (domain.AIGenerateResult, error) {
	return r.GenerateStream(ctx, req, nil)
}

func formatAgyStreamInput(prompt string) (string, error) {
	payload := struct {
		Event   string `json:"event"`
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	}{
		Event: "user",
	}
	payload.Message.Content = prompt
	encoded, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	return string(encoded) + "\n", nil
}

func parseAgyStreamOutput(raw string) (string, error) {
	type agyResult struct {
		Status   string `json:"status"`
		Response string `json:"response"`
		Error    string `json:"error"`
	}
	type agyEvent struct {
		Event  string     `json:"event"`
		Result *agyResult `json:"result"`
	}

	var lastResult *agyResult
	for _, line := range strings.Split(raw, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || !strings.HasPrefix(trimmed, "{") {
			continue
		}
		var ev agyEvent
		if err := json.Unmarshal([]byte(trimmed), &ev); err != nil {
			continue
		}
		if ev.Event == "result" && ev.Result != nil {
			lastResult = ev.Result
		}
	}
	if lastResult == nil {
		return "", apperr.Unavailable("Antigravity CLI returned no result event")
	}
	if lastResult.Status != "" && lastResult.Status != "SUCCESS" {
		detail := strings.TrimSpace(lastResult.Error)
		if detail == "" {
			detail = fmt.Sprintf("status %s", lastResult.Status)
		}
		if len(detail) > 240 {
			detail = detail[:240]
		}
		return "", apperr.Unavailable(fmt.Sprintf("Antigravity CLI failed: %s", detail))
	}
	return lastResult.Response, nil
}

// filteredEnv passes through the current OS environment except Notespace's own DB/owner secrets,
// and injects refreshed live PATH entries when available.
func (r *Runner) filteredEnv() []string {
	env := os.Environ()
	r.pathMu.RLock()
	livePath := joinPathEntries(r.livePathDirs)
	r.pathMu.RUnlock()

	out := make([]string, 0, len(env)+1)
	pathReplaced := false
	for _, entry := range env {
		upper := strings.ToUpper(entry)
		if strings.HasPrefix(upper, "NOTESPACE_OWNER_PASSWORD=") ||
			strings.HasPrefix(upper, "NOTESPACE_DB=") ||
			strings.HasPrefix(upper, "NOTESPACE_LLM_API_KEY=") {
			continue
		}
		if livePath != "" && strings.HasPrefix(upper, "PATH=") {
			key, _, _ := strings.Cut(entry, "=")
			out = append(out, key+"="+livePath)
			pathReplaced = true
			continue
		}
		out = append(out, entry)
	}
	if livePath != "" && !pathReplaced {
		out = append(out, "PATH="+livePath)
	}
	return out
}

type limitedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
	max int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	remaining := b.max - b.buf.Len()
	if remaining <= 0 {
		return len(p), nil
	}
	if len(p) > remaining {
		_, _ = b.buf.Write(p[:remaining])
		return len(p), nil
	}
	return b.buf.Write(p)
}

func (b *limitedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}
