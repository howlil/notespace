package domain

import (
	"context"
	"fmt"
	"io"
	"math"
	"regexp"
	"strconv"
	"strings"
)

const (
	TranscriptStatusIdle       = "idle"
	TranscriptStatusProcessing = "processing"
	TranscriptStatusReady      = "ready"
	TranscriptStatusFailed     = "failed"

	TranscriptSourceYouTube = "youtube"
	TranscriptSourceWhisper = "whisper"
	TranscriptSourceManual  = "manual"
)

type TranscriptSegment struct {
	ID           string  `json:"id"`
	StartSeconds float64 `json:"startSeconds"`
	EndSeconds   float64 `json:"endSeconds"`
	Text         string  `json:"text"`
}

type NoteTranscript struct {
	NoteID       string              `json:"noteId"`
	Status       string              `json:"status"`
	Source       string              `json:"source"`
	Language     string              `json:"language"`
	Segments     []TranscriptSegment `json:"segments"`
	ErrorMessage string              `json:"errorMessage,omitempty"`
	UpdatedAt    string              `json:"updatedAt"`
}

type UpdateNoteTranscriptRequest struct {
	Language string              `json:"language,omitempty"`
	Source   string              `json:"source,omitempty"`
	Segments []TranscriptSegment `json:"segments,omitempty"`
	RawText  string              `json:"rawText,omitempty"`
}

type TranscriptGenerateRequest struct {
	APIURL   string `json:"apiUrl,omitempty"`
	APIKey   string `json:"apiKey,omitempty"`
	Model    string `json:"model,omitempty"`
	Language string `json:"language,omitempty"`
}

type MediaMetadata struct {
	Title     string `json:"title"`
	MediaType string `json:"mediaType"`
	YouTubeID string `json:"youtubeId,omitempty"`
}

type TranscriptSource interface {
	FetchMediaMetadata(ctx context.Context, rawURL string) (MediaMetadata, error)
	FetchYouTubeTranscript(ctx context.Context, videoID, preferredLang string) ([]TranscriptSegment, string, error)
	TranscribeMedia(ctx context.Context, filename, mimeType string, content io.Reader, opts TranscriptGenerateRequest) ([]TranscriptSegment, string, error)
}

func ValidTranscriptStatus(status string) bool {
	switch status {
	case TranscriptStatusIdle, TranscriptStatusProcessing, TranscriptStatusReady, TranscriptStatusFailed:
		return true
	default:
		return false
	}
}

func ValidTranscriptSourceKind(source string) bool {
	switch source {
	case TranscriptSourceYouTube, TranscriptSourceWhisper, TranscriptSourceManual:
		return true
	default:
		return false
	}
}

func ValidateTranscriptSegments(segments []TranscriptSegment) ([]TranscriptSegment, error) {
	if len(segments) > 20000 {
		return nil, ErrNoteInvalid
	}
	out := make([]TranscriptSegment, 0, len(segments))
	for i, seg := range segments {
		if math.IsNaN(seg.StartSeconds) || math.IsInf(seg.StartSeconds, 0) || seg.StartSeconds < 0 {
			return nil, ErrNoteInvalid
		}
		if math.IsNaN(seg.EndSeconds) || math.IsInf(seg.EndSeconds, 0) || seg.EndSeconds < 0 {
			return nil, ErrNoteInvalid
		}
		text := strings.TrimSpace(seg.Text)
		if text == "" {
			continue
		}
		id := strings.TrimSpace(seg.ID)
		if id == "" {
			id = fmt.Sprintf("seg-%d", i+1)
		}
		end := seg.EndSeconds
		if end < seg.StartSeconds {
			end = seg.StartSeconds
		}
		out = append(out, TranscriptSegment{
			ID:           id,
			StartSeconds: seg.StartSeconds,
			EndSeconds:   end,
			Text:         text,
		})
	}
	return out, nil
}

var (
	srtTimeRangeRe = regexp.MustCompile(`^\s*(\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?\s*-->\s*(\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?`)
	bracketTimeRe  = regexp.MustCompile(`^\s*[\[\(]?((?:\d{1,2}:)?\d{1,2}:\d{2}(?:\.\d{1,3})?)[\]\)]?\s*(.*)$`)
)

func parseSubtitleClock(raw string) (float64, bool) {
	clean := strings.ReplaceAll(strings.TrimSpace(raw), ",", ".")
	parts := strings.Split(clean, ":")
	if len(parts) < 2 || len(parts) > 3 {
		return 0, false
	}
	var hours, mins, secs float64
	var err error
	if len(parts) == 3 {
		hours, err = strconv.ParseFloat(parts[0], 64)
		if err != nil {
			return 0, false
		}
		mins, err = strconv.ParseFloat(parts[1], 64)
		if err != nil {
			return 0, false
		}
		secs, err = strconv.ParseFloat(parts[2], 64)
		if err != nil {
			return 0, false
		}
	} else {
		mins, err = strconv.ParseFloat(parts[0], 64)
		if err != nil {
			return 0, false
		}
		secs, err = strconv.ParseFloat(parts[1], 64)
		if err != nil {
			return 0, false
		}
	}
	total := hours*3600 + mins*60 + secs
	if math.IsNaN(total) || math.IsInf(total, 0) || total < 0 {
		return 0, false
	}
	return total, true
}

// ParseSubtitleText parses .srt, .vtt, or timestamped/plain .txt transcripts into segments.
func ParseSubtitleText(raw string) []TranscriptSegment {
	normalized := strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\r", "\n")
	lines := strings.Split(normalized, "\n")
	segments := []TranscriptSegment{}

	for i := 0; i < len(lines); i++ {
		trimmed := strings.TrimSpace(lines[i])
		if trimmed == "" || strings.EqualFold(trimmed, "WEBVTT") {
			continue
		}
		if srtTimeRangeRe.MatchString(trimmed) {
			arrowIdx := strings.Index(trimmed, "-->")
			startRaw := strings.TrimSpace(trimmed[:arrowIdx])
			rest := strings.TrimSpace(trimmed[arrowIdx+3:])
			endRaw := strings.Fields(rest)[0]
			startSec, ok1 := parseSubtitleClock(startRaw)
			endSec, ok2 := parseSubtitleClock(endRaw)
			if !ok1 {
				continue
			}
			if !ok2 || endSec < startSec {
				endSec = startSec
			}
			var body []string
			for i+1 < len(lines) && strings.TrimSpace(lines[i+1]) != "" {
				i++
				body = append(body, strings.TrimSpace(lines[i]))
			}
			text := strings.Join(body, " ")
			if text != "" {
				segments = append(segments, TranscriptSegment{
					ID:           fmt.Sprintf("seg-%d", len(segments)+1),
					StartSeconds: startSec,
					EndSeconds:   endSec,
					Text:         text,
				})
			}
			continue
		}

		// Skip numeric SRT cue indices right before a timestamp range line
		if _, err := strconv.Atoi(trimmed); err == nil && i+1 < len(lines) && srtTimeRangeRe.MatchString(lines[i+1]) {
			continue
		}

		if m := bracketTimeRe.FindStringSubmatch(trimmed); len(m) == 3 {
			if startSec, ok := parseSubtitleClock(m[1]); ok && strings.TrimSpace(m[2]) != "" {
				segments = append(segments, TranscriptSegment{
					ID:           fmt.Sprintf("seg-%d", len(segments)+1),
					StartSeconds: startSec,
					EndSeconds:   startSec,
					Text:         strings.TrimSpace(m[2]),
				})
				continue
			}
		}

		segments = append(segments, TranscriptSegment{
			ID:           fmt.Sprintf("seg-%d", len(segments)+1),
			StartSeconds: 0,
			EndSeconds:   0,
			Text:         trimmed,
		})
	}
	return segments
}
