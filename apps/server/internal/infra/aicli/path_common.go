package aicli

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// mergePathEntries deduplicates and preserves order across multiple OS PATH strings.
func mergePathEntries(lists ...string) []string {
	seen := make(map[string]struct{})
	var out []string
	for _, raw := range lists {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		for _, entry := range filepath.SplitList(raw) {
			trimmed := strings.TrimSpace(entry)
			trimmed = strings.TrimRight(trimmed, `\/`)
			if trimmed == "" {
				continue
			}
			key := trimmed
			if runtime.GOOS == "windows" {
				key = strings.ToLower(trimmed)
			}
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			out = append(out, trimmed)
		}
	}
	return out
}

func joinPathEntries(entries []string) string {
	return strings.Join(entries, string(os.PathListSeparator))
}
