package aicli

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

type providerCapabilityMeta struct {
	authRecovery          string
	installRecovery       string
	imageInput            bool
	thinkingEfforts       []string
	defaultThinkingEffort string
}

var providerCapabilities = map[domain.CLIProviderID]providerCapabilityMeta{
	domain.ProviderCodex: {
		authRecovery:          "Run `codex login` in your terminal, then click Retry.",
		installRecovery:       "Install Codex CLI and sign in with `codex login`, then refresh.",
		thinkingEfforts:       []string{"low", "medium", "high", "xhigh"},
		defaultThinkingEffort: "medium",
	},
	domain.ProviderClaude: {
		authRecovery:          "Run `claude login` in your terminal, then click Retry.",
		installRecovery:       "Install Claude Code CLI and sign in with `claude login`, then refresh.",
		imageInput:            true,
		thinkingEfforts:       []string{"low", "medium", "high", "max"},
		defaultThinkingEffort: "medium",
	},
	domain.ProviderAgy: {
		authRecovery:    "Sign in via `agy login` or Antigravity desktop, then click Retry.",
		installRecovery: "Install Antigravity CLI (`agy`) and sign in, then refresh.",
	},
	domain.ProviderGemini: {
		authRecovery:    "Run `gemini` in your terminal to complete Google sign-in, then click Retry.",
		installRecovery: "Install Gemini CLI (`gemini`) and sign in, then refresh.",
	},
	domain.ProviderCopilot: {
		authRecovery:    "Run `copilot login` (or `gh auth login`) in your terminal, then click Retry.",
		installRecovery: "Install GitHub Copilot CLI and sign in, then refresh.",
	},
	domain.ProviderPi: {
		authRecovery:          "Configure your provider API key or login for `pi`, then click Retry.",
		installRecovery:       "Install Pi Coding Agent (`pi`) and configure credentials, then refresh.",
		thinkingEfforts:       []string{"low", "medium", "high", "xhigh"},
		defaultThinkingEffort: "medium",
	},
	domain.ProviderQoder: {
		authRecovery:    "Sign in to Qoder CLI in your terminal, then click Retry.",
		installRecovery: "Install Qoder CLI (`qodercli`) and sign in, then refresh.",
	},
	domain.ProviderOpenCode: {
		authRecovery:    "Run `opencode auth login` in your terminal, then click Retry.",
		installRecovery: "Install OpenCode CLI (`opencode`) and sign in, then refresh.",
	},
	domain.ProviderCursor: {
		authRecovery:    "Run `agent login` (or `cursor-agent login`) in your terminal, then click Retry.",
		installRecovery: "Install Cursor Agent CLI and sign in, then refresh.",
	},
}

func capabilityMetaFor(id domain.CLIProviderID) providerCapabilityMeta {
	if meta, ok := providerCapabilities[id]; ok {
		return meta
	}
	return providerCapabilityMeta{
		authRecovery:    "Sign in to this CLI in your terminal, then click Retry.",
		installRecovery: "Install this CLI and ensure it is on PATH, then refresh.",
	}
}

func classifyAuthFailure(output string) bool {
	lower := strings.ToLower(output)
	if strings.TrimSpace(lower) == "" {
		return false
	}
	markers := []string{
		"not logged in",
		"not authenticated",
		"authentication required",
		"auth required",
		"login required",
		"please sign in",
		"please log in",
		"run codex login",
		"run `codex login`",
		"run claude login",
		"run `claude login`",
		"unauthorized",
		"invalid api key",
		"missing api key",
		"api key not set",
		"no api key",
		"credentials not found",
		"expired token",
		"401 unauthorized",
	}
	for _, marker := range markers {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return false
}

// discoverLocalProviderConfig reads lightweight, local-only CLI config files (0 subprocesses)
// so known configured models surface automatically in the model picker when available.
func discoverLocalProviderConfig(id domain.CLIProviderID) ([]domain.AIModelOption, string, string) {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return nil, "", ""
	}
	switch id {
	case domain.ProviderCodex:
		return readCodexLocalConfig(filepath.Join(home, ".codex", "config.toml"))
	default:
		return nil, "", ""
	}
}

func readCodexLocalConfig(configPath string) ([]domain.AIModelOption, string, string) {
	raw, err := os.ReadFile(configPath)
	if err != nil {
		return nil, "", ""
	}
	var configuredModel, configuredEffort string
	inRoot := true
	for _, line := range strings.Split(string(raw), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		if strings.HasPrefix(trimmed, "[") {
			inRoot = false
			continue
		}
		if !inRoot {
			continue
		}
		key, val, ok := strings.Cut(trimmed, "=")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		val = strings.TrimSpace(val)
		if idx := strings.Index(val, "#"); idx >= 0 {
			val = strings.TrimSpace(val[:idx])
		}
		val = strings.Trim(val, `"'`)
		switch key {
		case "model":
			if safeModelNameRe.MatchString(val) {
				configuredModel = val
			}
		case "model_reasoning_effort", "reasoning_effort":
			if domain.ValidThinkingEffort(val) {
				configuredEffort = strings.ToLower(val)
			}
		}
	}
	if configuredModel == "" {
		return nil, "", configuredEffort
	}
	meta := capabilityMetaFor(domain.ProviderCodex)
	effort := configuredEffort
	if effort == "" {
		effort = meta.defaultThinkingEffort
	}
	models := []domain.AIModelOption{
		{
			ID:                    configuredModel,
			DisplayName:           configuredModel,
			ThinkingEfforts:       append([]string(nil), meta.thinkingEfforts...),
			DefaultThinkingEffort: effort,
		},
	}
	return models, configuredModel, effort
}

// ProbeProvider runs a targeted readiness & version probe for a single allowlisted CLI
// provider, serving fresh results from ReadinessCacheStore unless force is true.
func (r *Runner) ProbeProvider(ctx context.Context, id domain.CLIProviderID, force bool) (domain.AIProviderStatus, error) {
	if id == domain.ProviderLocalHTTP {
		if r.localHTTP == nil {
			reason := r.localHTTPErr
			if reason == "" {
				reason = "Set NOTESPACE_LLM_BASE_URL to connect Ollama, LM Studio, or an OpenAI-compatible API."
			}
			return domain.AIProviderStatus{
				ID:             domain.ProviderLocalHTTP,
				DisplayName:    localHTTPDisplayName,
				Available:      false,
				ReadinessState: domain.AIReadinessMissing,
				Reason:         reason,
				Recovery:       "Example: NOTESPACE_LLM_BASE_URL=http://127.0.0.1:11434/v1 NOTESPACE_LLM_MODEL=qwen2.5:14b",
			}, nil
		}
		now := time.Now().UTC()
		if !force {
			if cached, hit := r.cache.lookup(id, r.localHTTP.baseURL, now); hit == cacheFresh {
				st := domain.AIProviderStatus{
					ID:          domain.ProviderLocalHTTP,
					DisplayName: localHTTPDisplayName,
					Available:   true,
					BinaryPath:  r.localHTTP.baseURL,
					ImageInput:  true,
				}
				applyCacheEntry(&st, cached, false)
				return st, nil
			}
		}
		st := r.localHTTP.probe(ctx)
		r.cache.store(id, readinessCacheEntry{
			BinaryFingerprint: r.localHTTP.baseURL,
			ReadinessState:    st.ReadinessState,
			Reason:            st.Reason,
			Recovery:          st.Recovery,
			ImageInput:        st.ImageInput,
			Models:            st.Models,
			DefaultModel:      st.DefaultModel,
			CheckedAt:         now,
		})
		return st, nil
	}

	preset, ok := findPreset(id)
	if !ok {
		return domain.AIProviderStatus{}, domain.ErrAIInvalid
	}
	meta := capabilityMetaFor(id)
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
		return st, nil
	}

	st.Available = true
	st.BinaryPath = binPath
	fp := binaryFingerprint(binPath)
	now := time.Now().UTC()

	if !force {
		if cached, hit := r.cache.lookup(id, fp, now); hit == cacheFresh {
			applyCacheEntry(&st, cached, false)
			return st, nil
		}
	}

	version, rawOut, probeErr := r.probeVersionRaw(ctx, binPath)
	entry := readinessCacheEntry{
		BinaryFingerprint:     fp,
		Version:               version,
		ImageInput:            meta.imageInput,
		ThinkingEfforts:       append([]string(nil), meta.thinkingEfforts...),
		DefaultThinkingEffort: meta.defaultThinkingEffort,
		CheckedAt:             now,
	}

	if len(r.extraSearchDirs) == 0 {
		models, defModel, defEffort := discoverLocalProviderConfig(id)
		entry.Models = models
		entry.DefaultModel = defModel
		if defEffort != "" {
			entry.DefaultThinkingEffort = defEffort
		}
	}

	switch {
	case classifyAuthFailure(rawOut):
		entry.ReadinessState = domain.AIReadinessAuthRequired
		entry.Reason = fmt.Sprintf("%s requires sign-in.", preset.displayName)
		entry.Recovery = meta.authRecovery
	case probeErr != nil && version == "":
		entry.ReadinessState = domain.AIReadinessUnsupported
		entry.Reason = fmt.Sprintf("%s could not complete readiness check.", preset.displayName)
		entry.Recovery = meta.authRecovery
	default:
		entry.ReadinessState = domain.AIReadinessReady
	}

	r.cache.store(id, entry)
	applyCacheEntry(&st, entry, false)
	return st, nil
}

func (r *Runner) probeVersionRaw(parent context.Context, binPath string) (version string, combined string, err error) {
	ctx, cancel := context.WithTimeout(parent, detectProbeTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, binPath, "--version")
	cmd.Env = r.filteredEnv()
	var out limitedBuffer
	out.max = 4096
	cmd.Stdout = &out
	cmd.Stderr = &out
	runErr := runCommand(ctx, cmd)
	cleaned := ansiEscapeRe.ReplaceAllString(out.String(), "")
	for _, line := range strings.Split(cleaned, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		if len(trimmed) > 80 {
			trimmed = trimmed[:80]
		}
		version = trimmed
		break
	}
	return version, cleaned, runErr
}

func applyCacheEntry(st *domain.AIProviderStatus, entry readinessCacheEntry, stale bool) {
	st.Version = entry.Version
	st.ReadinessState = entry.ReadinessState
	st.Reason = entry.Reason
	st.Recovery = entry.Recovery
	st.ImageInput = st.ImageInput || entry.ImageInput
	st.Models = entry.Models
	st.DefaultModel = entry.DefaultModel
	if len(entry.ThinkingEfforts) > 0 {
		st.ThinkingEfforts = entry.ThinkingEfforts
	}
	if entry.DefaultThinkingEffort != "" {
		st.DefaultThinkingEffort = entry.DefaultThinkingEffort
	}
	st.Stale = stale
	if !entry.CheckedAt.IsZero() {
		st.CheckedAt = entry.CheckedAt.UTC().Format(time.RFC3339)
	}
}
