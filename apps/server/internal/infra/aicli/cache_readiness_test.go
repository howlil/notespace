package aicli

import (
	"context"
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

func buildCountingFakeCLI(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	src := filepath.Join(dir, "main.go")
	bin := filepath.Join(dir, "countcli")
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	code := `package main
import (
	"fmt"
	"os"
)
func main() {
	if marker := os.Getenv("FAKE_MARKER_FILE"); marker != "" {
		f, err := os.OpenFile(marker, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err == nil {
			_, _ = f.WriteString("x\n")
			_ = f.Close()
		}
	}
	if os.Getenv("FAKE_AUTH_FAIL") == "1" {
		fmt.Fprintln(os.Stderr, "Error: Not logged in. Please run codex login.")
		os.Exit(1)
	}
	if len(os.Args) > 1 && os.Args[1] == "--version" {
		fmt.Println("count-cli 2.0.0")
		return
	}
	fmt.Println("ok")
}
`
	if err := os.WriteFile(src, []byte(code), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("go", "build", "-o", bin, src)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build countcli: %v: %s", err, string(out))
	}
	return bin
}

func countMarkerLines(path string) int {
	raw, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return 0
	}
	return len(strings.Split(trimmed, "\n"))
}

func TestReadinessCache_ZeroSubprocessCatalog_DiskPersistence_AndFingerprintInvalidation(t *testing.T) {
	bin := buildCountingFakeCLI(t)
	marker := filepath.Join(t.TempDir(), "invocations.log")
	cachePath := filepath.Join(t.TempDir(), "ai-readiness-cache.json")
	t.Setenv("FAKE_MARKER_FILE", marker)

	runner := NewRunner(Options{
		BinaryOverrides: map[domain.CLIProviderID]string{
			domain.ProviderCodex: bin,
		},
		ExtraSearchDirs: []string{t.TempDir()},
		CachePath:       cachePath,
	})

	// 1. DetectProviders must execute 0 subprocesses.
	statuses := runner.DetectProviders(context.Background())
	if got := countMarkerLines(marker); got != 0 {
		t.Fatalf("expected DetectProviders to run 0 subprocesses, ran %d", got)
	}
	var codex domain.AIProviderStatus
	for _, st := range statuses {
		if st.ID == domain.ProviderCodex {
			codex = st
		}
	}
	if !codex.Available || codex.ReadinessState != domain.AIReadinessUnknown {
		t.Fatalf("expected available+unknown before probe, got %+v", codex)
	}

	// 2. First ProbeProvider runs 1 subprocess and persists to disk cache.
	probed, err := runner.ProbeProvider(context.Background(), domain.ProviderCodex, false)
	if err != nil {
		t.Fatalf("ProbeProvider failed: %v", err)
	}
	if probed.ReadinessState != domain.AIReadinessReady || probed.Version != "count-cli 2.0.0" || probed.Stale {
		t.Fatalf("unexpected first probe result: %+v", probed)
	}
	if got := countMarkerLines(marker); got != 1 {
		t.Fatalf("expected 1 subprocess after first probe, got %d", got)
	}

	// 3. Second Runner reading the same disk CachePath serves cached version/readiness with 0 subprocesses.
	runner2 := NewRunner(Options{
		BinaryOverrides: map[domain.CLIProviderID]string{
			domain.ProviderCodex: bin,
		},
		ExtraSearchDirs: []string{t.TempDir()},
		CachePath:       cachePath,
	})
	statuses2 := runner2.DetectProviders(context.Background())
	for _, st := range statuses2 {
		if st.ID == domain.ProviderCodex {
			codex = st
		}
	}
	if codex.Version != "count-cli 2.0.0" || codex.ReadinessState != domain.AIReadinessReady {
		t.Fatalf("expected disk-cached readiness on DetectProviders, got %+v", codex)
	}
	probedCached, err := runner2.ProbeProvider(context.Background(), domain.ProviderCodex, false)
	if err != nil || probedCached.Version != "count-cli 2.0.0" {
		t.Fatalf("expected cached probe hit, got %+v (err=%v)", probedCached, err)
	}
	if got := countMarkerLines(marker); got != 1 {
		t.Fatalf("expected still 1 subprocess total after disk cache hit, got %d", got)
	}

	// 4. Touching binary mtime changes binaryFingerprint -> invalidates cache and re-probes.
	future := time.Now().Add(2 * time.Second)
	if err := os.Chtimes(bin, future, future); err != nil {
		t.Fatal(err)
	}
	probedAfterTouch, err := runner2.ProbeProvider(context.Background(), domain.ProviderCodex, false)
	if err != nil || probedAfterTouch.ReadinessState != domain.AIReadinessReady {
		t.Fatalf("expected re-probe after binary touch, got %+v (err=%v)", probedAfterTouch, err)
	}
	if got := countMarkerLines(marker); got != 2 {
		t.Fatalf("expected 2 subprocesses after fingerprint change, got %d", got)
	}
}

func TestProbeAndGenerate_ClassifyAuthRequired_AndRejectInvalidEffort(t *testing.T) {
	bin := buildCountingFakeCLI(t)
	runner := NewRunner(Options{
		BinaryOverrides: map[domain.CLIProviderID]string{
			domain.ProviderCodex: bin,
		},
		ExtraSearchDirs: []string{t.TempDir()},
	})

	// Auth failure during ProbeProvider is classified as auth_required with recovery hint.
	t.Setenv("FAKE_AUTH_FAIL", "1")
	st, err := runner.ProbeProvider(context.Background(), domain.ProviderCodex, true)
	if err != nil {
		t.Fatalf("ProbeProvider returned unexpected error: %v", err)
	}
	if st.ReadinessState != domain.AIReadinessAuthRequired || !strings.Contains(st.Recovery, "codex login") {
		t.Fatalf("expected auth_required with codex login recovery, got %+v", st)
	}

	// Auth failure during Generate surfaces actionable recovery hint.
	_, genErr := runner.Generate(context.Background(), domain.AIGenerateRequest{
		ProviderID: domain.ProviderCodex,
		Prompt:     "hello",
	})
	if genErr == nil || !strings.Contains(genErr.Error(), "codex login") {
		t.Fatalf("expected actionable auth recovery error from Generate, got %v", genErr)
	}

	// Invalid thinking effort is rejected before execution.
	_, effortErr := runner.Generate(context.Background(), domain.AIGenerateRequest{
		ProviderID:     domain.ProviderCodex,
		ThinkingEffort: "turbo;rm -rf /",
		Prompt:         "hello",
	})
	if !errors.Is(effortErr, domain.ErrAIInvalid) {
		t.Fatalf("expected ErrAIInvalid for unsafe thinking effort, got %v", effortErr)
	}
}

func TestMergePathEntriesAndCodexLocalConfig(t *testing.T) {
	sep := string(os.PathListSeparator)
	base := t.TempDir()
	toolsDir := filepath.Join(base, "Tools")
	binDir := filepath.Join(base, "Bin")
	extraDir := filepath.Join(base, "Extra")
	merged := mergePathEntries(
		toolsDir+sep+binDir+string(filepath.Separator),
		binDir+sep+extraDir,
	)
	if len(merged) != 3 {
		t.Fatalf("expected 3 deduplicated entries, got %v", merged)
	}

	cfgPath := filepath.Join(t.TempDir(), "config.toml")
	toml := `
model = "gpt-5.4" # inline comment
model_reasoning_effort = "high"

[projects."/demo"]
model = "should-ignore-section"
`
	if err := os.WriteFile(cfgPath, []byte(toml), 0o600); err != nil {
		t.Fatal(err)
	}
	models, defModel, defEffort := readCodexLocalConfig(cfgPath)
	if defModel != "gpt-5.4" || defEffort != "high" || len(models) != 1 || models[0].ID != "gpt-5.4" {
		t.Fatalf("unexpected codex config parse: models=%+v model=%q effort=%q", models, defModel, defEffort)
	}
}
