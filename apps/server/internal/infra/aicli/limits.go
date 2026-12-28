package aicli

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

const rateLimitCacheTTL = 5 * time.Minute

func versionSupportsAgyUsage(output string) bool {
	fields := strings.FieldsFunc(output, func(r rune) bool {
		return !(r >= '0' && r <= '9') && r != '.'
	})
	for _, tok := range fields {
		parts := strings.Split(tok, ".")
		if len(parts) != 3 {
			continue
		}
		major, err1 := strconv.Atoi(parts[0])
		minor, err2 := strconv.Atoi(parts[1])
		patch, err3 := strconv.Atoi(parts[2])
		if err1 != nil || err2 != nil || err3 != nil {
			continue
		}
		return major > 1 || (major == 1 && (minor > 2 || (minor == 2 && patch >= 15)))
	}
	return false
}

func parseAgyUsageJSON(raw []byte) []domain.AIProviderRateLimit {
	var root struct {
		Status         string `json:"status"`
		NumTurns       *int   `json:"num_turns"`
		ConversationID string `json:"conversation_id"`
		Command        *struct {
			Name string `json:"name"`
			Data *struct {
				Groups []struct {
					Name    string `json:"name"`
					Buckets []struct {
						ID                string   `json:"id"`
						Name              string   `json:"name"`
						Window            string   `json:"window"`
						RemainingFraction *float64 `json:"remaining_fraction"`
						ResetTime         string   `json:"reset_time"`
					} `json:"buckets"`
				} `json:"groups"`
			} `json:"data"`
		} `json:"command"`
	}
	if err := json.Unmarshal(raw, &root); err != nil {
		return nil
	}
	if root.Status != "SUCCESS" || root.NumTurns == nil || *root.NumTurns != 0 || strings.TrimSpace(root.ConversationID) != "" {
		return nil
	}
	if root.Command == nil || root.Command.Name != "usage" || root.Command.Data == nil {
		return nil
	}
	var out []domain.AIProviderRateLimit
	for _, g := range root.Command.Data.Groups {
		groupName := strings.TrimSpace(g.Name)
		if groupName == "" || len(groupName) > 80 {
			continue
		}
		for _, b := range g.Buckets {
			if b.RemainingFraction == nil {
				continue
			}
			frac := *b.RemainingFraction
			if math.IsNaN(frac) || math.IsInf(frac, 0) {
				continue
			}
			if frac < 0 {
				frac = 0
			}
			if frac > 1 {
				frac = 1
			}
			rem := int(math.Round(frac * 100))
			used := 100 - rem
			win := strings.TrimSpace(b.Window)
			if win == "" {
				win = strings.TrimSpace(b.ID)
			}
			if win == "" {
				win = "limit"
			}
			label := strings.TrimSpace(b.Name)
			if label == "" {
				label = win
			}
			keyPart := strings.TrimSpace(b.ID)
			if keyPart == "" {
				keyPart = win
			}
			out = append(out, domain.AIProviderRateLimit{
				ID:               fmt.Sprintf("agy:%s:%s", groupName, keyPart),
				Label:            label,
				Window:           win,
				UsedPercent:      used,
				RemainingPercent: rem,
				ResetsAt:         strings.TrimSpace(b.ResetTime),
				Group:            groupName,
			})
			if len(out) >= 32 {
				return out
			}
		}
	}
	return out
}

// ProbeRateLimits queries account quota/rate-limit windows for providers that expose
// them locally (Codex app-server and Antigravity CLI >= 1.2.15), caching results for 5 minutes.
func (r *Runner) ProbeRateLimits(ctx context.Context, id domain.CLIProviderID) ([]domain.AIProviderRateLimit, error) {
	preset, ok := findPreset(id)
	if !ok {
		return nil, domain.ErrAIInvalid
	}
	if id != domain.ProviderAgy && id != domain.ProviderCodex {
		return []domain.AIProviderRateLimit{}, nil
	}
	now := time.Now().UTC()
	if cached, fresh := r.cache.lookupRateLimits(id, now); fresh {
		return cached, nil
	}
	binPath, err := r.resolveBinary(preset)
	if err != nil {
		return []domain.AIProviderRateLimit{}, nil
	}
	if id == domain.ProviderCodex && r.codexSlot != nil {
		fp := binaryFingerprint(binPath)
		if r.isACPUnsupported(domain.ProviderCodex, fp) {
			return []domain.AIProviderRateLimit{}, nil
		}
		probeCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
		defer cancel()
		client, err := r.codexSlot.acquire(probeCtx, binPath, r.filteredEnv())
		if err != nil {
			r.markACPUnsupported(domain.ProviderCodex, fp)
			return []domain.AIProviderRateLimit{}, nil
		}
		limits, limErr := client.probeRateLimits(probeCtx)
		r.codexSlot.release(limErr == nil)
		if limErr != nil {
			return []domain.AIProviderRateLimit{}, nil
		}
		if len(limits) > 0 {
			r.cache.storeRateLimits(id, limits, now)
		}
		return limits, nil
	}
	version, _, verErr := r.probeVersionRaw(ctx, binPath)
	if verErr != nil || !versionSupportsAgyUsage(version) {
		return []domain.AIProviderRateLimit{}, nil
	}
	probeCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(probeCtx, binPath, "--output-format", "json", "-p", "/usage")
	cmd.Env = r.filteredEnv()
	var out limitedBuffer
	out.max = 256 * 1024
	cmd.Stdout = &out
	if err := runCommand(probeCtx, cmd); err != nil {
		return []domain.AIProviderRateLimit{}, nil
	}
	limits := parseAgyUsageJSON([]byte(out.String()))
	if len(limits) > 0 {
		r.cache.storeRateLimits(id, limits, now)
	}
	return limits, nil
}
