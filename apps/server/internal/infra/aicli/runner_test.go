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
		if os.Getenv("FAKE_AICLI_ANSI_VERSION") == "1" {
			fmt.Println("\x1b[32mfake-cli 1.2.3\x1b[0m")
			return
		}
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
	if os.Getenv("FAKE_AICLI_AGY_ERROR") == "1" {
		errEv, _ := json.Marshal(map[string]any{
			"event": "result",
			"result": map[string]any{
				"status": "ERROR",
				"error":  "invalid model selection",
			},
		})
		_, _ = os.Stdout.Write(append(errEv, '\n'))
		os.Exit(1)
	}
	isStreamJSON := false
	for i := 1; i+1 < len(os.Args); i++ {
		if os.Args[i] == "--output-format" && os.Args[i+1] == "stream-json" {
			isStreamJSON = true
			break
		}
	}
	if isStreamJSON {
		initEv := "{\"event\":\"init\",\"conversation_id\":\"test-conv\",\"init\":{\"permission_mode\":\"strict\"}}\n"
		resEv, _ := json.Marshal(map[string]any{
			"event": "result",
			"result": map[string]any{
				"status":   "SUCCESS",
				"response": string(out),
			},
		})
		_, _ = os.Stdout.WriteString(initEv)
		_, _ = os.Stdout.Write(append(resEv, '\n'))
		return
	}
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
			domain.ProviderAgy:    fakeBin,
		},
		DefaultTimeout: 10 * time.Second,
	})

	// 1. DetectProviders performs zero-subprocess catalog lookup; ProbeProvider probes version & caches readiness.
	statuses := runner.DetectProviders(context.Background())
	var codexStatus, agyStatus domain.AIProviderStatus
	for _, s := range statuses {
		if s.ID == domain.ProviderCodex {
			codexStatus = s
		}
		if s.ID == domain.ProviderAgy {
			agyStatus = s
		}
	}
	if !codexStatus.Available || codexStatus.ReadinessState != domain.AIReadinessUnknown {
		t.Fatalf("unexpected codex catalog status: %+v", codexStatus)
	}
	if !agyStatus.Available || agyStatus.DisplayName != "Antigravity CLI" {
		t.Fatalf("unexpected agy catalog status: %+v", agyStatus)
	}
	probedCodex, err := runner.ProbeProvider(context.Background(), domain.ProviderCodex, false)
	if err != nil || !probedCodex.Available || probedCodex.Version != "fake-cli 1.2.3" || probedCodex.ReadinessState != domain.AIReadinessReady {
		t.Fatalf("unexpected probed codex status: %+v (err=%v)", probedCodex, err)
	}
	probedAgy, err := runner.ProbeProvider(context.Background(), domain.ProviderAgy, false)
	if err != nil || !probedAgy.Available || probedAgy.DisplayName != "Antigravity CLI" || probedAgy.Version != "fake-cli 1.2.3" {
		t.Fatalf("unexpected probed agy status: %+v (err=%v)", probedAgy, err)
	}

	// 2. Codex executes in read-only sandbox inside empty temp dir, receiving prompt via stdin, with secrets stripped.
	res, err := runner.Generate(context.Background(), domain.AIGenerateRequest{
		ProviderID:     domain.ProviderCodex,
		Model:          "o4-mini",
		ThinkingEffort: "high",
		Prompt:         "hello grounded prompt",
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
	if !strings.Contains(joinedArgs, "--sandbox read-only") || !strings.Contains(joinedArgs, "--model o4-mini") || !strings.Contains(joinedArgs, "model_reasoning_effort=high") {
		t.Fatalf("expected read-only sandbox + model + effort flags, got %v", obs.Args)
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

	// 3b. Antigravity CLI enforces strict settings, disables slash commands, streams NDJSON stdin/stdout, and parses result.response.
	agyRes, err := runner.Generate(context.Background(), domain.AIGenerateRequest{
		ProviderID: domain.ProviderAgy,
		Model:      "gemini-3.8-flash-medium",
		Prompt:     "agy grounded prompt",
	})
	if err != nil {
		t.Fatalf("agy generate failed: %v", err)
	}
	var agyObs struct {
		Args        []string `json:"args"`
		Stdin       string   `json:"stdin"`
		CwdBase     string   `json:"cwdBase"`
		CwdEntries  int      `json:"cwdEntries"`
		HasPassword bool     `json:"hasPassword"`
		HasDB       bool     `json:"hasDB"`
	}
	if err := json.Unmarshal([]byte(agyRes.RawOutput), &agyObs); err != nil {
		t.Fatalf("unmarshal agy obs: %v (raw=%q)", err, agyRes.RawOutput)
	}
	agyJoined := strings.Join(agyObs.Args, " ")
	for _, want := range []string{
		"--disable-slash-commands",
		"--input-format stream-json",
		"--output-format stream-json",
		"--model gemini-3.8-flash-medium",
		`"toolPermission":"strict"`,
	} {
		if !strings.Contains(agyJoined, want) {
			t.Fatalf("expected agy arg %q, got %v", want, agyObs.Args)
		}
	}
	var agyIn struct {
		Event   string `json:"event"`
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(agyObs.Stdin)), &agyIn); err != nil {
		t.Fatalf("unmarshal agy stdin: %v (raw=%q)", err, agyObs.Stdin)
	}
	if agyIn.Event != "user" || agyIn.Message.Content != "agy grounded prompt" {
		t.Fatalf("unexpected agy stdin payload: %+v", agyIn)
	}
	if !strings.HasPrefix(agyObs.CwdBase, "notespace-aicli-") || agyObs.CwdEntries != 0 {
		t.Fatalf("expected isolated empty temp cwd for agy, got base=%q entries=%d", agyObs.CwdBase, agyObs.CwdEntries)
	}
	if agyObs.HasPassword || agyObs.HasDB {
		t.Fatalf("expected Notespace secrets stripped for agy: %+v", agyObs)
	}

	// 3c. Antigravity CLI surfaces structured stream-json ERROR result when stderr is empty.
	t.Run("agy stream error", func(t *testing.T) {
		t.Setenv("FAKE_AICLI_AGY_ERROR", "1")
		_, err := runner.Generate(context.Background(), domain.AIGenerateRequest{
			ProviderID: domain.ProviderAgy,
			Prompt:     "bad model",
		})
		if err == nil || !strings.Contains(err.Error(), "invalid model selection") {
			t.Fatalf("expected structured agy error, got %v", err)
		}
	})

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

func TestRunner_AutoDiscoveryAndAdditionalPresets(t *testing.T) {
	fakeBin := buildFakeCLIScript(t)
	fakeBytes, err := os.ReadFile(fakeBin)
	if err != nil {
		t.Fatalf("read fakecli binary: %v", err)
	}

	// Place fake binaries for pi and fallback alias qoder in an extra search dir (not on PATH).
	extraDir := t.TempDir()
	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	for _, name := range []string{"pi", "qoder", "opencode", "cursor-agent"} {
		dst := filepath.Join(extraDir, name+ext)
		if err := os.WriteFile(dst, fakeBytes, 0o755); err != nil {
			t.Fatalf("write %s: %v", dst, err)
		}
	}

	t.Setenv("PATH", t.TempDir())
	t.Setenv("FAKE_AICLI_ANSI_VERSION", "1")
	runner := NewRunner(Options{
		ExtraSearchDirs: []string{extraDir},
		DefaultTimeout:  10 * time.Second,
	})

	statuses := runner.DetectProviders(context.Background())
	if len(statuses) != len(allowlistedPresets)+1 {
		t.Fatalf("expected %d statuses (presets + local_http), got %d", len(allowlistedPresets)+1, len(statuses))
	}
	byID := make(map[domain.CLIProviderID]domain.AIProviderStatus, len(statuses))
	for i, st := range statuses {
		if i < len(allowlistedPresets) && st.ID != allowlistedPresets[i].id {
			t.Fatalf("status order mismatch at %d: got %q want %q", i, st.ID, allowlistedPresets[i].id)
		}
		byID[st.ID] = st
	}
	if _, hasHTTP := byID[domain.ProviderLocalHTTP]; !hasHTTP {
		t.Fatalf("expected local_http status in DetectProviders")
	}

	for _, id := range []domain.CLIProviderID{domain.ProviderPi, domain.ProviderQoder, domain.ProviderOpenCode, domain.ProviderCursor} {
		st := byID[id]
		if !st.Available {
			t.Fatalf("expected %s auto-discovered from ExtraSearchDirs, got %+v", id, st)
		}
		probed, err := runner.ProbeProvider(context.Background(), id, false)
		if err != nil || probed.Version != "fake-cli 1.2.3" {
			t.Fatalf("expected ANSI-stripped version for %s, got %+v (err=%v)", id, probed, err)
		}
	}
	if byID[domain.ProviderCodex].Available {
		t.Fatalf("expected codex unavailable when absent from PATH and ExtraSearchDirs")
	}

	// Verify sandbox/no-tools flags for newly supported CLIs.
	cases := []struct {
		id        domain.CLIProviderID
		wantFlags []string
	}{
		{domain.ProviderPi, []string{"--no-tools", "--no-extensions", "--no-mcp", "--no-session"}},
		{domain.ProviderQoder, []string{"--tools", "--strict-mcp-config", "--no-session-persistence"}},
		{domain.ProviderOpenCode, []string{"run", "--agent", "plan"}},
		{domain.ProviderCursor, []string{"-p", "--output-format", "text"}},
	}
	for _, tc := range cases {
		res, err := runner.Generate(context.Background(), domain.AIGenerateRequest{
			ProviderID: tc.id,
			Prompt:     "test prompt",
		})
		if err != nil {
			t.Fatalf("%s generate failed: %v", tc.id, err)
		}
		for _, flag := range tc.wantFlags {
			if !strings.Contains(res.RawOutput, flag) {
				t.Fatalf("%s missing expected flag %q in %s", tc.id, flag, res.RawOutput)
			}
		}
	}
}
