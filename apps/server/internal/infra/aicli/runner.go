// Package aicli implements Notespace's sandboxed multi-provider local CLI adapter.
// Only allowlisted CLI presets (codex, claude, gemini, copilot) may run, strictly in
// read-only / prompt-only mode with stdin input, an isolated empty temp directory,
// bounded stdout/stderr capture, and hard timeouts.
package aicli

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/domain/apperr"
)

const (
	maxOutputBytes     = 2 << 20 // 2 MiB cap on stdout/stderr capture
	detectProbeTimeout = 3 * time.Second
)

var safeModelNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$`)

type providerPreset struct {
	id          domain.CLIProviderID
	displayName string
	defaultBin  string
	envOverride string
	buildArgs   func(model string) []string
}

var allowlistedPresets = []providerPreset{
	{
		id:          domain.ProviderCodex,
		displayName: "Codex CLI",
		defaultBin:  "codex",
		envOverride: "NOTESPACE_AI_CODEX_BIN",
		buildArgs: func(model string) []string {
			args := []string{"exec", "--sandbox", "read-only", "--skip-git-repo-check"}
			if model != "" {
				args = append(args, "--model", model)
			}
			// Read prompt strictly from stdin.
			args = append(args, "-")
			return args
		},
	},
	{
		id:          domain.ProviderClaude,
		displayName: "Claude Code CLI",
		defaultBin:  "claude",
		envOverride: "NOTESPACE_AI_CLAUDE_BIN",
		buildArgs: func(model string) []string {
			// --tools "" disables all file/bash tools; prompt is read from stdin.
			args := []string{"-p", "--tools", "", "--permission-mode", "plan", "--output-format", "text"}
			if model != "" {
				args = append(args, "--model", model)
			}
			return args
		},
	},
	{
		id:          domain.ProviderGemini,
		displayName: "Gemini CLI",
		defaultBin:  "gemini",
		envOverride: "NOTESPACE_AI_GEMINI_BIN",
		buildArgs: func(model string) []string {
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
		defaultBin:  "copilot",
		envOverride: "NOTESPACE_AI_COPILOT_BIN",
		buildArgs: func(model string) []string {
			args := []string{"-p", "", "--silent", "--allow-all-tools=false"}
			if model != "" {
				args = append(args, "--model", model)
			}
			return args
		},
	},
}

// Options configures optional binary overrides (for user settings or deterministic tests).
type Options struct {
	BinaryOverrides map[domain.CLIProviderID]string
	DefaultTimeout  time.Duration
}

type Runner struct {
	overrides      map[domain.CLIProviderID]string
	defaultTimeout time.Duration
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
	return &Runner{
		overrides:      overrides,
		defaultTimeout: timeout,
	}
}

func (r *Runner) resolveBinary(preset providerPreset) (string, error) {
	candidate := preset.defaultBin
	if envBin := strings.TrimSpace(os.Getenv(preset.envOverride)); envBin != "" {
		candidate = envBin
	}
	if override, ok := r.overrides[preset.id]; ok && override != "" {
		candidate = override
	}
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
	return exec.LookPath(candidate)
}

func (r *Runner) DetectProviders(ctx context.Context) []domain.AIProviderStatus {
	statuses := make([]domain.AIProviderStatus, 0, len(allowlistedPresets))
	for _, preset := range allowlistedPresets {
		st := domain.AIProviderStatus{
			ID:          preset.id,
			DisplayName: preset.displayName,
		}
		binPath, err := r.resolveBinary(preset)
		if err != nil {
			st.Available = false
			st.Reason = fmt.Sprintf("Executable %q not found on PATH", preset.defaultBin)
			statuses = append(statuses, st)
			continue
		}
		st.Available = true
		st.BinaryPath = binPath
		st.Version = probeVersion(ctx, binPath)
		statuses = append(statuses, st)
	}
	return statuses
}

func probeVersion(parent context.Context, binPath string) string {
	ctx, cancel := context.WithTimeout(parent, detectProbeTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, binPath, "--version")
	var out limitedBuffer
	out.max = 4096
	cmd.Stdout = &out
	cmd.Stderr = &out
	if err := cmd.Run(); err != nil {
		return ""
	}
	firstLine := strings.TrimSpace(strings.Split(out.String(), "\n")[0])
	if len(firstLine) > 80 {
		firstLine = firstLine[:80]
	}
	return firstLine
}

func (r *Runner) Generate(ctx context.Context, req domain.AIGenerateRequest) (domain.AIGenerateResult, error) {
	var preset *providerPreset
	for i := range allowlistedPresets {
		if allowlistedPresets[i].id == req.ProviderID {
			preset = &allowlistedPresets[i]
			break
		}
	}
	if preset == nil {
		return domain.AIGenerateResult{}, domain.ErrAIInvalid
	}

	model := strings.TrimSpace(req.Model)
	if model != "" && !safeModelNameRe.MatchString(model) {
		return domain.AIGenerateResult{}, domain.ErrAIInvalid
	}

	binPath, err := r.resolveBinary(*preset)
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

	// Isolated empty temp working directory so the CLI cannot observe repository/user files.
	tmpDir, err := os.MkdirTemp("", "notespace-aicli-*")
	if err != nil {
		return domain.AIGenerateResult{}, fmt.Errorf("create sandbox cwd: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	args := preset.buildArgs(model)
	cmd := exec.CommandContext(runCtx, binPath, args...)
	cmd.Dir = tmpDir
	cmd.Stdin = strings.NewReader(req.Prompt)
	cmd.Env = filteredEnv()

	var stdout, stderr limitedBuffer
	stdout.max = maxOutputBytes
	stderr.max = maxOutputBytes
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	started := time.Now()
	runErr := cmd.Run()
	elapsed := time.Since(started)

	if runCtx.Err() == context.DeadlineExceeded {
		return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("%s timed out after %s", preset.displayName, timeout.Round(time.Second)))
	}
	if ctx.Err() != nil {
		return domain.AIGenerateResult{}, ctx.Err()
	}
	if runErr != nil {
		errSnippet := strings.TrimSpace(stderr.String())
		if len(errSnippet) > 240 {
			errSnippet = errSnippet[:240]
		}
		if errSnippet != "" {
			return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("%s failed: %s", preset.displayName, errSnippet))
		}
		return domain.AIGenerateResult{}, apperr.Unavailable(fmt.Sprintf("%s exited with error: %v", preset.displayName, runErr))
	}

	return domain.AIGenerateResult{
		RawOutput: stdout.String(),
		Duration:  elapsed,
	}, nil
}

// filteredEnv passes through the current OS environment except Notespace's own DB/owner secrets.
func filteredEnv() []string {
	env := os.Environ()
	out := make([]string, 0, len(env))
	for _, entry := range env {
		upper := strings.ToUpper(entry)
		if strings.HasPrefix(upper, "NOTESPACE_OWNER_PASSWORD=") ||
			strings.HasPrefix(upper, "NOTESPACE_DB=") {
			continue
		}
		out = append(out, entry)
	}
	return out
}

type limitedBuffer struct {
	buf bytes.Buffer
	max int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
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
	return b.buf.String()
}
