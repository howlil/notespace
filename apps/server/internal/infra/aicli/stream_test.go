package aicli

import (
	"strings"
	"testing"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

func TestConsumeClaudeStreamAndParseOutput(t *testing.T) {
	ndjson := strings.Join([]string{
		`{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hmm"}}}`,
		`{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello "}}}`,
		`{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"world!"}}}`,
		`{"type":"result","result":"Hello world!","usage":{"input_tokens":120,"cache_read_input_tokens":40,"output_tokens":18}}`,
	}, "\n") + "\n"

	var dst limitedBuffer
	dst.max = maxOutputBytes
	var deltas []string
	var activities []string
	var thoughts []string
	usage := consumeClaudeStream(strings.NewReader(ndjson), &dst, func(ev domain.AIStreamEvent) {
		switch ev.Kind {
		case "delta":
			deltas = append(deltas, ev.Delta)
		case "activity":
			activities = append(activities, ev.Activity)
		case "thought":
			thoughts = append(thoughts, ev.Thought)
		}
	})

	if strings.Join(deltas, "") != "Hello world!" {
		t.Fatalf("unexpected claude deltas: %v", deltas)
	}
	if len(activities) != 1 || activities[0] != "Thinking…" {
		t.Fatalf("unexpected claude activities: %v", activities)
	}
	if strings.Join(thoughts, "") != "hmm" {
		t.Fatalf("unexpected claude thoughts: %v", thoughts)
	}
	if usage == nil || usage.InputTokens != 120 || usage.CachedInputTokens != 40 || usage.OutputTokens != 18 {
		t.Fatalf("unexpected claude usage: %+v", usage)
	}
	parsed, ok := parseClaudeStreamOutput(dst.String())
	if !ok || parsed != "Hello world!" {
		t.Fatalf("unexpected parsed claude output: ok=%v parsed=%q", ok, parsed)
	}
}

func TestConsumeAgyStream(t *testing.T) {
	ndjson := strings.Join([]string{
		`{"event":"thought","text":"checking"}`,
		`{"event":"delta","delta":"Part 1 "}`,
		`{"event":"delta","delta":"Part 2"}`,
		`{"event":"result","result":{"status":"SUCCESS","response":"Part 1 Part 2","usage":{"input_tokens":50,"output_tokens":10}}}`,
	}, "\n") + "\n"

	var dst limitedBuffer
	dst.max = maxOutputBytes
	var deltas []string
	var activities []string
	var thoughts []string
	usage := consumeAgyStream(strings.NewReader(ndjson), &dst, func(ev domain.AIStreamEvent) {
		switch ev.Kind {
		case "delta":
			deltas = append(deltas, ev.Delta)
		case "activity":
			activities = append(activities, ev.Activity)
		case "thought":
			thoughts = append(thoughts, ev.Thought)
		}
	})
	if strings.Join(deltas, "") != "Part 1 Part 2" {
		t.Fatalf("unexpected agy deltas: %v", deltas)
	}
	if len(activities) != 1 {
		t.Fatalf("expected 1 activity event, got %v", activities)
	}
	if strings.Join(thoughts, "") != "checking" {
		t.Fatalf("expected agy thought text 'checking', got %v", thoughts)
	}
	if usage == nil || usage.InputTokens != 50 || usage.OutputTokens != 10 {
		t.Fatalf("unexpected agy usage: %+v", usage)
	}
}
