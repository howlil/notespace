package aicli

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func buildFakeCodexAppServer(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	src := filepath.Join(dir, "main.go")
	bin := filepath.Join(dir, "fakecodex")
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	code := `package main
import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)
func send(v any) {
	b, _ := json.Marshal(v)
	fmt.Println(string(b))
}
func main() {
	if len(os.Args) > 1 && os.Args[1] == "--version" {
		fmt.Println("codex-cli 0.120.0")
		return
	}
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	pid := os.Getpid()
	for scanner.Scan() {
		var req struct {
			ID     any            ` + "`json:\"id\"`" + `
			Method string         ` + "`json:\"method\"`" + `
			Params map[string]any ` + "`json:\"params\"`" + `
		}
		if err := json.Unmarshal(scanner.Bytes(), &req); err != nil {
			continue
		}
		switch req.Method {
		case "initialize":
			send(map[string]any{"id": req.ID, "result": map[string]any{"serverInfo": map[string]any{"name": "codex"}}})
		case "initialized":
			// notification
		case "account/read":
			send(map[string]any{
				"id": req.ID,
				"result": map[string]any{
					"account":            map[string]any{"type": "chatgpt"},
					"requiresOpenaiAuth": true,
				},
			})
		case "model/list":
			send(map[string]any{
				"id": req.ID,
				"result": map[string]any{
					"data": []map[string]any{
						{
							"model":                     "gpt-5.4",
							"displayName":               "GPT-5.4",
							"isDefault":                 true,
							"contextWindow":             400000,
							"inputModalities":           []string{"text", "image"},
							"defaultReasoningEffort":    "medium",
							"supportedReasoningEfforts": []string{"low", "medium", "high", "xhigh"},
						},
					},
				},
			})
		case "config/read":
			send(map[string]any{
				"id": req.ID,
				"result": map[string]any{
					"config": map[string]any{"model": "gpt-5.4", "model_reasoning_effort": "high"},
				},
			})
		case "account/rateLimits/read":
			send(map[string]any{
				"id": req.ID,
				"result": map[string]any{
					"rateLimits": map[string]any{
						"limitId": "codex",
						"primary": map[string]any{"usedPercent": 20, "windowDurationMins": 300, "resetsAt": 1792100000},
						"secondary": map[string]any{"usedPercent": 8, "windowDurationMins": 10080, "resetsAt": 1792500000},
					},
				},
			})
		case "thread/start":
			send(map[string]any{
				"id":     req.ID,
				"result": map[string]any{"thread": map[string]any{"id": "th-1"}},
			})
		case "turn/start":
			send(map[string]any{
				"id":     req.ID,
				"result": map[string]any{"turn": map[string]any{"id": "turn-1"}},
			})
			// Attempt interactive approval to prove strict auto-decline.
			send(map[string]any{
				"id":     "appr-1",
				"method": "item/commandExecution/requestApproval",
				"params": map[string]any{"command": "rm -rf /"},
			})
			if !scanner.Scan() {
				return
			}
			approvalReply := scanner.Text()

			send(map[string]any{
				"method": "item/reasoning/summaryTextDelta",
				"params": map[string]any{"threadId": "th-1", "turnId": "turn-1", "delta": "thinking"},
			})
			obs, _ := json.Marshal(map[string]any{
				"pid":           pid,
				"input":         req.Params["input"],
				"approvalReply": approvalReply,
			})
			send(map[string]any{
				"method": "item/agentMessage/delta",
				"params": map[string]any{"threadId": "th-1", "turnId": "turn-1", "delta": string(obs)},
			})
			send(map[string]any{
				"method": "thread/tokenUsage/updated",
				"params": map[string]any{
					"threadId": "th-1",
					"turnId":   "turn-1",
					"tokenUsage": map[string]any{
						"last": map[string]any{"inputTokens": 95, "cachedInputTokens": 20, "outputTokens": 15},
					},
				},
			})
			send(map[string]any{
				"method": "turn/completed",
				"params": map[string]any{"threadId": "th-1", "turn": map[string]any{"id": "turn-1", "status": "completed"}},
			})
		}
	}
}
`
	if err := os.WriteFile(src, []byte(code), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("go", "build", "-o", bin, src)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build fakecodex: %v: %s", err, string(out))
	}
	return bin
}

func TestCodexAppServer_WarmReuse_Models_Limits_Vision_AndStrictDecline(t *testing.T) {
	codexBin := buildFakeCodexAppServer(t)
	runner := NewRunner(Options{
		BinaryOverrides: map[domain.CLIProviderID]string{
			domain.ProviderCodex: codexBin,
		},
		ExtraSearchDirs: []string{t.TempDir()},
		DefaultTimeout:  10 * time.Second,
	})
	defer runner.Close()

	// 1. WarmProvider enriches cache with live Codex models, imageInput, efforts, and rate limits.
	if err := runner.WarmProvider(context.Background(), domain.ProviderCodex); err != nil {
		t.Fatalf("WarmProvider(codex) failed: %v", err)
	}
	var status domain.AIProviderStatus
	for _, st := range runner.DetectProviders(context.Background()) {
		if st.ID == domain.ProviderCodex {
			status = st
		}
	}
	if status.ReadinessState != domain.AIReadinessReady || !status.ImageInput || len(status.Models) != 1 || status.Models[0].ID != "gpt-5.4" {
		t.Fatalf("unexpected codex warm status: %+v", status)
	}
	if len(status.RateLimits) != 2 || status.RateLimits[0].RemainingPercent != 80 || status.RateLimits[1].RemainingPercent != 92 {
		t.Fatalf("unexpected codex rate limits: %+v", status.RateLimits)
	}

	// 2. Turn 1 delivers localImage PNG, streams deltas, auto-declines approval, and reports usage.
	validPNG := base64.StdEncoding.EncodeToString([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 0})
	var deltas []string
	var thoughts []string
	res1, err := runner.GenerateStream(context.Background(), domain.AIGenerateRequest{
		ProviderID:     domain.ProviderCodex,
		Model:          "gpt-5.4",
		ThinkingEffort: "high",
		Prompt:         "analyze whiteboard",
		Attachments: []domain.AIAttachmentInput{
			{Label: "board.png", MimeType: "image/png", DataBase64: validPNG},
		},
	}, func(ev domain.AIStreamEvent) {
		if ev.Kind == "delta" {
			deltas = append(deltas, ev.Delta)
		} else if ev.Kind == "thought" {
			thoughts = append(thoughts, ev.Thought)
		}
	})
	if err != nil {
		t.Fatalf("codex RPC turn 1 failed: %v", err)
	}
	if len(deltas) == 0 || strings.Join(thoughts, "") != "thinking" || res1.Usage == nil || res1.Usage.InputTokens != 95 {
		t.Fatalf("expected streaming deltas, thought, and usage, got deltas=%d thoughts=%v usage=%+v", len(deltas), thoughts, res1.Usage)
	}
	var obs1 struct {
		PID           int              `json:"pid"`
		Input         []map[string]any `json:"input"`
		ApprovalReply string           `json:"approvalReply"`
	}
	if err := json.Unmarshal([]byte(res1.RawOutput), &obs1); err != nil {
		t.Fatalf("unmarshal obs1: %v", err)
	}
	if !strings.Contains(obs1.ApprovalReply, `"decline"`) {
		t.Fatalf("expected strict auto-decline on approval request, got %s", obs1.ApprovalReply)
	}
	if len(obs1.Input) != 2 || obs1.Input[1]["type"] != "localImage" {
		t.Fatalf("expected localImage input in codex turn, got %+v", obs1.Input)
	}

	// 3. Turn 2 reuses the exact same warm Codex app-server PID.
	res2, err := runner.GenerateStream(context.Background(), domain.AIGenerateRequest{
		ProviderID: domain.ProviderCodex,
		Prompt:     "follow up",
	}, nil)
	if err != nil {
		t.Fatalf("codex RPC turn 2 failed: %v", err)
	}
	var obs2 struct {
		PID int `json:"pid"`
	}
	if err := json.Unmarshal([]byte(res2.RawOutput), &obs2); err != nil {
		t.Fatalf("unmarshal obs2: %v", err)
	}
	if obs2.PID != obs1.PID {
		t.Fatalf("expected warm Codex PID reuse (%d), got %d", obs1.PID, obs2.PID)
	}
}
