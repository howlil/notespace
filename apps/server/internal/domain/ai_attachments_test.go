package domain

import (
	"encoding/base64"
	"errors"
	"testing"
)

func TestValidateAIAttachments(t *testing.T) {
	validPNG := base64.StdEncoding.EncodeToString(append([]byte(nil), pngMagicBytes...))

	// 1. Valid PNG passes.
	out, err := ValidateAIAttachments([]AIAttachmentInput{
		{Label: "whiteboard.png", MimeType: "image/png", DataBase64: validPNG},
	})
	if err != nil || len(out) != 1 || out[0].MimeType != "image/png" {
		t.Fatalf("expected valid PNG attachment, got out=%+v err=%v", out, err)
	}

	// 2. Rejects SVG and non-PNG MIME types.
	if _, err := ValidateAIAttachments([]AIAttachmentInput{
		{MimeType: "image/svg+xml", DataBase64: validPNG},
	}); !errors.Is(err, ErrAIInvalid) {
		t.Fatalf("expected ErrAIInvalid for image/svg+xml, got %v", err)
	}

	// 3. Rejects non-PNG magic bytes disguised as image/png.
	fakeBytes := base64.StdEncoding.EncodeToString([]byte("<svg xmlns='http://www.w3.org/2000/svg'/>"))
	if _, err := ValidateAIAttachments([]AIAttachmentInput{
		{MimeType: "image/png", DataBase64: fakeBytes},
	}); !errors.Is(err, ErrAIInvalid) {
		t.Fatalf("expected ErrAIInvalid for fake PNG magic bytes, got %v", err)
	}

	// 4. Rejects exceeding MaxAIAttachments.
	if _, err := ValidateAIAttachments([]AIAttachmentInput{
		{MimeType: "image/png", DataBase64: validPNG},
		{MimeType: "image/png", DataBase64: validPNG},
		{MimeType: "image/png", DataBase64: validPNG},
	}); !errors.Is(err, ErrAIInvalid) {
		t.Fatalf("expected ErrAIInvalid when > MaxAIAttachments, got %v", err)
	}
}

func TestLearningModeValidationAndPromptGuidance(t *testing.T) {
	for _, valid := range []string{"", "direct", "mentor", "simple", "quiz", "synthesize"} {
		if !ValidAILearningMode(valid) {
			t.Fatalf("expected %q to be a valid learning mode", valid)
		}
	}
	if ValidAILearningMode("hacked-mode") {
		t.Fatal("expected unknown learning mode to be rejected")
	}

	prompt := BuildGroundedPromptWithMode(
		"Explain Raft",
		RetrievalScope{Mode: ScopeHybrid},
		nil,
		nil,
		AILearningModeMentor,
	)
	if !containsSubstr(prompt, "LEARNING MODE: mentor") {
		t.Fatalf("expected mentor learning guidance in prompt, got:\n%s", prompt)
	}
}

func containsSubstr(s, sub string) bool {
	return len(sub) == 0 || (len(s) >= len(sub) && indexSubstr(s, sub) >= 0)
}

func indexSubstr(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
