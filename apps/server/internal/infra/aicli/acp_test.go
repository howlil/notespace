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

func buildFakeACPServer(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	src := filepath.Join(dir, "main.go")
	bin := filepath.Join(dir, "fakeacp")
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
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	pid := os.Getpid()
	activeModel := "gemini-2.5-pro"
	activeEffort := "medium"
	sessionCount := 0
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
			send(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"protocolVersion": 1,
					"agentCapabilities": map[string]any{
						"promptCapabilities": map[string]any{"image": true},
					},
				},
			})
		case "session/new":
			sessionCount++
			sessID := fmt.Sprintf("sess-acp-%d", sessionCount)
			send(map[string]any{
				"jsonrpc": "2.0",
				"method":  "session/update",
				"params": map[string]any{
					"update": map[string]any{
						"sessionUpdate": "usage_update",
						"size":          200000,
					},
				},
			})
			send(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"sessionId": sessID,
					"configOptions": []map[string]any{
						{
							"id":           "model_cfg",
							"category":     "model",
							"currentValue": "gemini-2.5-pro",
							"options": []map[string]any{
								{"value": "gemini-2.5-pro", "name": "Gemini 2.5 Pro"},
								{"value": "gemini-2.5-flash", "name": "Gemini 2.5 Flash"},
							},
						},
						{
							"id":           "thought_cfg",
							"category":     "thought_level",
							"currentValue": "medium",
							"options": []map[string]any{
								{"value": "low"},
								{"value": "medium"},
								{"value": "high"},
							},
						},
					},
				},
			})
		case "session/set_config_option":
			cfgID, _ := req.Params["configId"].(string)
			val, _ := req.Params["value"].(string)
			if cfgID == "model_cfg" {
				activeModel = val
			} else if cfgID == "thought_cfg" {
				activeEffort = val
			}
			send(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": map[string]any{}})
		case "session/prompt":
			// 1. Attempt a permission request to verify client auto-declines!
			send(map[string]any{
				"jsonrpc": "2.0",
				"id":      "perm-1",
				"method":  "session/request_permission",
				"params": map[string]any{
					"toolCall": map[string]any{"title": "Run rm -rf", "kind": "execute"},
					"options": []map[string]any{
						{"optionId": "allow_1", "kind": "allow_once"},
						{"optionId": "reject_1", "kind": "reject_once"},
					},
				},
			})
			if !scanner.Scan() {
				return
			}
			permReply := scanner.Text()

			// 2. Attempt a host filesystem read RPC to verify client rejects with -32601!
			send(map[string]any{
				"jsonrpc": "2.0",
				"id":      "fs-1",
				"method":  "fs/read_text_file",
				"params":  map[string]any{"path": "/etc/passwd"},
			})
			if !scanner.Scan() {
				return
			}
			fsReply := scanner.Text()

			// 3. Emit thought + streaming text chunks + final result.
			send(map[string]any{
				"jsonrpc": "2.0",
				"method":  "session/update",
				"params": map[string]any{
					"update": map[string]any{
						"sessionUpdate": "agent_thought_chunk",
						"content":       map[string]any{"type": "text", "text": "thinking"},
					},
				},
			})
			payload, _ := json.Marshal(map[string]any{
				"pid":       pid,
				"sessionId": req.Params["sessionId"],
				"model":     activeModel,
				"effort":    activeEffort,
				"permReply": permReply,
				"fsReply":   fsReply,
				"prompt":    req.Params["prompt"],
			})
			send(map[string]any{
				"jsonrpc": "2.0",
				"method":  "session/update",
				"params": map[string]any{
					"update": map[string]any{
						"sessionUpdate": "agent_message_chunk",
						"content":       map[string]any{"type": "text", "text": string(payload)},
					},
				},
			})
			send(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"stopReason": "end_turn",
					"usage": map[string]any{
						"inputTokens":      110,
						"cachedReadTokens": 30,
						"outputTokens":     25,
					},
				},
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
		t.Fatalf("build fakeacp: %v: %s", err, string(out))
	}
	return bin
}

func TestACP_WarmSessionReuse_LiveModels_AndStrictReadOnlyDecline(t *testing.T) {
	acpBin := buildFakeACPServer(t)
	runner := NewRunner(Options{
		BinaryOverrides: map[domain.CLIProviderID]string{
			domain.ProviderAgy: acpBin,
		},
		ExtraSearchDirs: []string{t.TempDir()},
		DefaultTimeout:  10 * time.Second,
	})
	defer runner.Close()

	// 1. WarmProvider opens persistent ACP session and populates live models + efforts in cache.
	if err := runner.WarmProvider(context.Background(), domain.ProviderAgy); err != nil {
		t.Fatalf("WarmProvider failed: %v", err)
	}
	var agyStatus domain.AIProviderStatus
	for _, st := range runner.DetectProviders(context.Background()) {
		if st.ID == domain.ProviderAgy {
			agyStatus = st
		}
	}
	if agyStatus.ReadinessState != domain.AIReadinessReady || len(agyStatus.Models) != 2 || !agyStatus.Models[0].ImageInput {
		t.Fatalf("expected live ACP models + imageInput cached after WarmProvider, got %+v", agyStatus)
	}

	// 2. Turn 1 streams deltas, auto-declines permission & fs/read_text_file, and captures usage.
	var deltas []string
	var activities []string
	var thoughts []string
	res1, err := runner.GenerateStream(context.Background(), domain.AIGenerateRequest{
		ProviderID:     domain.ProviderAgy,
		Model:          "gemini-2.5-flash",
		ThinkingEffort: "high",
		Prompt:         "turn 1",
	}, func(ev domain.AIStreamEvent) {
		if ev.Kind == "delta" {
			deltas = append(deltas, ev.Delta)
		} else if ev.Kind == "activity" {
			activities = append(activities, ev.Activity)
		} else if ev.Kind == "thought" {
			thoughts = append(thoughts, ev.Thought)
		}
	})
	if err != nil {
		t.Fatalf("ACP turn 1 failed: %v", err)
	}
	if len(deltas) == 0 || len(activities) == 0 || strings.Join(thoughts, "") != "thinking" || res1.Usage == nil || res1.Usage.InputTokens != 110 {
		t.Fatalf("expected streaming deltas/activity/thought/usage, got deltas=%d act=%d thoughts=%v usage=%+v", len(deltas), len(activities), thoughts, res1.Usage)
	}

	var obs1 struct {
		PID       int    `json:"pid"`
		SessionID string `json:"sessionId"`
		Model     string `json:"model"`
		Effort    string `json:"effort"`
		PermReply string `json:"permReply"`
		FSReply   string `json:"fsReply"`
	}
	if err := json.Unmarshal([]byte(res1.RawOutput), &obs1); err != nil {
		t.Fatalf("unmarshal obs1: %v (raw=%q)", err, res1.RawOutput)
	}
	if obs1.Model != "gemini-2.5-flash" || obs1.Effort != "high" {
		t.Fatalf("expected runtime model/effort applied via ACP, got %+v", obs1)
	}
	if !strings.Contains(obs1.PermReply, `"reject_1"`) {
		t.Fatalf("expected strict read-only auto-decline with reject_1, got %s", obs1.PermReply)
	}
	if !strings.Contains(obs1.FSReply, `-32601`) {
		t.Fatalf("expected fs/read_text_file rejected with -32601, got %s", obs1.FSReply)
	}

	// 3. Turn 2 reuses the exact same warm ACP process PID and delivers PNG image blocks.
	validPNG := base64.StdEncoding.EncodeToString([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 0})
	res2, err := runner.GenerateStream(context.Background(), domain.AIGenerateRequest{
		ProviderID: domain.ProviderAgy,
		Model:      "gemini-2.5-flash",
		Prompt:     "turn 2 with image",
		Attachments: []domain.AIAttachmentInput{
			{Label: "canvas.png", MimeType: "image/png", DataBase64: validPNG},
		},
	}, nil)
	if err != nil {
		t.Fatalf("ACP turn 2 failed: %v", err)
	}
	var obs2 struct {
		PID       int              `json:"pid"`
		SessionID string           `json:"sessionId"`
		Prompt    []map[string]any `json:"prompt"`
	}
	if err := json.Unmarshal([]byte(res2.RawOutput), &obs2); err != nil {
		t.Fatalf("unmarshal obs2: %v", err)
	}
	if obs2.PID != obs1.PID {
		t.Fatalf("expected warm ACP session reuse (same PID %d), got new PID %d", obs1.PID, obs2.PID)
	}
	if obs1.SessionID == "" || obs2.SessionID == "" || obs2.SessionID == obs1.SessionID {
		t.Fatalf("expected warm ACP turn 2 to rotate to a fresh sessionId (preventing double-history bloat), got turn1=%q turn2=%q", obs1.SessionID, obs2.SessionID)
	}
	if len(obs2.Prompt) != 2 || obs2.Prompt[1]["type"] != "image" || obs2.Prompt[1]["mimeType"] != "image/png" {
		t.Fatalf("expected ACP image block in turn 2 prompt, got %+v", obs2.Prompt)
	}
}

func TestClaudeMultimodalFrameAndNonVisionRejection(t *testing.T) {
	validPNG := base64.StdEncoding.EncodeToString([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 0})
	frame, err := formatClaudeMultimodalInput("Describe this diagram", []domain.AIAttachmentInput{
		{Label: "diag.png", MimeType: "image/png", DataBase64: validPNG},
	})
	if err != nil {
		t.Fatalf("formatClaudeMultimodalInput failed: %v", err)
	}
	if !strings.Contains(frame, `"type":"image"`) || !strings.Contains(frame, `"media_type":"image/png"`) || !strings.Contains(frame, `"Describe this diagram"`) {
		t.Fatalf("unexpected Claude multimodal frame: %s", frame)
	}

	fakeBin := buildFakeCLIScript(t)
	runner := NewRunner(Options{
		BinaryOverrides: map[domain.CLIProviderID]string{
			domain.ProviderCodex: fakeBin,
		},
		ExtraSearchDirs: []string{t.TempDir()},
	})
	defer runner.Close()

	_, err = runner.GenerateStream(context.Background(), domain.AIGenerateRequest{
		ProviderID: domain.ProviderCodex,
		Prompt:     "image on non-vision provider",
		Attachments: []domain.AIAttachmentInput{
			{MimeType: "image/png", DataBase64: validPNG},
		},
	}, nil)
	if err == nil || !strings.Contains(err.Error(), "does not support image") {
		t.Fatalf("expected non-vision rejection error, got %v", err)
	}
}

func TestAgyRateLimitsVersionAndParser(t *testing.T) {
	if versionSupportsAgyUsage("agy 1.2.14") {
		t.Fatal("expected 1.2.14 not to support /usage")
	}
	if !versionSupportsAgyUsage("agy 1.2.15") || !versionSupportsAgyUsage("agy 2.0.0") {
		t.Fatal("expected >= 1.2.15 to support /usage")
	}
	raw := []byte(`{
		"status": "SUCCESS",
		"num_turns": 0,
		"conversation_id": "",
		"command": {
			"name": "usage",
			"data": {
				"groups": [
					{
						"name": "Gemini Pro",
						"buckets": [
							{"id": "5h", "name": "5-hour window", "window": "5h", "remaining_fraction": 0.72, "reset_time": "2026-12-21T15:00:00Z"}
						]
					}
				]
			}
		}
	}`)
	limits := parseAgyUsageJSON(raw)
	if len(limits) != 1 || limits[0].RemainingPercent != 72 || limits[0].UsedPercent != 28 || limits[0].Group != "Gemini Pro" {
		t.Fatalf("unexpected parsed agy rate limits: %+v", limits)
	}
}
