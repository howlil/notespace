package aicli

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func buildFakeCLIScript(t *testing.T) string {
	t.Helper()
	// Compile a tiny standalone Go binary in t.TempDir() so exec.Command works identically
	// across Windows/macOS/Linux without any shell wrapper or extra arguments.
	dir := t.TempDir()
	src := filepath.Join(dir, "main.go")
	bin := filepath.Join(dir, "fakecli")
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	code := `package main
import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"
)
func main() {
	if len(os.Args) > 1 && os.Args[1] == "--version" {
		fmt.Println("fake-cli 1.2.3")
		return
	}
	if os.Getenv("FAKE_AICLI_SLEEP") == "1" {
		time.Sleep(5 * time.Second)
	}
	stdinBytes, _ := io.ReadAll(os.Stdin)
	cwd, _ := os.Getwd()
	entries, _ := os.ReadDir(cwd)
	out, _ := json.Marshal(map[string]any{
		"args":        os.Args[1:],
		"stdin":       string(stdinBytes),
		"cwdBase":     filepath.Base(cwd),
		"cwdEntries":  len(entries),
		"hasPassword": os.Getenv("NOTESPACE_OWNER_PASSWORD") != "",
		"hasDB":       os.Getenv("NOTESPACE_DB") != "",
	})
	_, _ = os.Stdout.Write(out)
}
`
	if err := os.WriteFile(src, []byte(code), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("go", "build", "-o", bin, src)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build fakecli: %v: %s", err, string(out))
	}
	return bin
}

func TestRunner_SandboxedExecutionAndSecurityBoundaries(t *testing.T) {
	fakeBin := buildFakeCLIScript(t)
	t.Setenv("NOTESPACE_OWNER_PASSWORD", "super-secret")
	t.Setenv("NOTESPACE_DB", "/secret/notespace.db")

	runner := NewRunner(Options{
		BinaryOverrides: map[domain.CLIProviderID]string{
			domain.ProviderCodex:  fakeBin,
			domain.ProviderClaude: fakeBin,
		},
		DefaultTimeout: 10 * time.Second,
	})

	// 1. DetectProviders detects overridden binaries & version.
	statuses := runner.DetectProviders(context.Background())
	var codexStatus domain.AIProviderStatus
	for _, s := range statuses {
		if s.ID == domain.ProviderCodex {
			codexStatus = s
		}
	}
	if !codexStatus.Available || codexStatus.Version != "fake-cli 1.2.3" {
		t.Fatalf("unexpected codex detect status: %+v", codexStatus)
	}

	// 2. Codex executes in read-only sandbox inside empty temp dir, receiving prompt via stdin, with secrets stripped.
	res, err := runner.Generate(context.Background(), domain.AIGenerateRequest{
		ProviderID: domain.ProviderCodex,
		Model:      "o4-mini",
		Prompt:     "hello grounded prompt",
	})
	if err != nil {
		t.Fatalf("codex generate failed: %v", err)
	}
	var obs struct {
		Args        []string `json:"args"`
		Stdin       string   `json:"stdin"`
		CwdBase     string   `json:"cwdBase"`
		CwdEntries  int      `json:"cwdEntries"`
		HasPassword bool     `json:"hasPassword"`
		HasDB       bool     `json:"hasDB"`
	}
	if err := json.Unmarshal([]byte(res.RawOutput), &obs); err != nil {
		t.Fatalf("unmarshal obs: %v (raw=%q)", err, res.RawOutput)
	}
	joinedArgs := strings.Join(obs.Args, " ")
	if !strings.Contains(joinedArgs, "--sandbox read-only") || !strings.Contains(joinedArgs, "--model o4-mini") {
		t.Fatalf("expected read-only sandbox flags, got %v", obs.Args)
	}
	if obs.Stdin != "hello grounded prompt" {
		t.Fatalf("stdin mismatch: %q", obs.Stdin)
	}
	if !strings.HasPrefix(obs.CwdBase, "notespace-aicli-") || obs.CwdEntries != 0 {
		t.Fatalf("expected isolated empty temp cwd, got base=%q entries=%d", obs.CwdBase, obs.CwdEntries)
	}
	if obs.HasPassword || obs.HasDB {
		t.Fatalf("expected Notespace secrets stripped from child env: %+v", obs)
	}

	// 3. Claude disables tools explicitly (--tools "").
	claudeRes, err := runner.Generate(context.Background(), domain.AIGenerateRequest{
		ProviderID: domain.ProviderClaude,
		Prompt:     "claude prompt",
	})
	if err != nil {
		t.Fatalf("claude generate failed: %v", err)
	}
	if !strings.Contains(claudeRes.RawOutput, `"--tools",""`) {
		t.Fatalf("expected claude --tools \"\", got %s", claudeRes.RawOutput)
	}

	// 4. Rejects unsafe flag-injection model names and unknown provider IDs.
	if _, err := runner.Generate(context.Background(), domain.AIGenerateRequest{
		ProviderID: domain.ProviderCodex,
		Model:      "--dangerously-bypass",
		Prompt:     "x",
	}); !errors.Is(err, domain.ErrAIInvalid) {
		t.Fatalf("expected ErrAIInvalid for flag-like model name, got %v", err)
	}
	if _, err := runner.Generate(context.Background(), domain.AIGenerateRequest{
		ProviderID: "bash",
		Prompt:     "x",
	}); !errors.Is(err, domain.ErrAIInvalid) {
		t.Fatalf("expected ErrAIInvalid for non-allowlisted provider, got %v", err)
	}

	// 5. Enforces timeout cleanly.
	t.Setenv("FAKE_AICLI_SLEEP", "1")
	if _, err := runner.Generate(context.Background(), domain.AIGenerateRequest{
		ProviderID: domain.ProviderCodex,
		Prompt:     "slow",
		Timeout:    150 * time.Millisecond,
	}); err == nil {
		t.Fatalf("expected timeout error")
	}
}
