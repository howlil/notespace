package aicli

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

const (
	readinessCacheVersion = 1
	readinessFreshTTL     = 30 * time.Minute
	readinessStaleMax     = 7 * 24 * time.Hour
	maxCachedModels       = 64
)

type cacheHitKind int

const (
	cacheMiss cacheHitKind = iota
	cacheFresh
	cacheStale
)

type readinessCacheEntry struct {
	BinaryFingerprint     string                 `json:"binaryFingerprint"`
	Version               string                 `json:"version,omitempty"`
	ReadinessState        string                 `json:"readinessState"`
	Reason                string                 `json:"reason,omitempty"`
	Recovery              string                 `json:"recovery,omitempty"`
	ImageInput            bool                   `json:"imageInput,omitempty"`
	Models                []domain.AIModelOption `json:"models,omitempty"`
	DefaultModel          string                 `json:"defaultModel,omitempty"`
	ThinkingEfforts       []string               `json:"thinkingEfforts,omitempty"`
	DefaultThinkingEffort string                 `json:"defaultThinkingEffort,omitempty"`
	CheckedAt             time.Time              `json:"checkedAt"`
}

type cachedRateLimitEntry struct {
	Limits    []domain.AIProviderRateLimit `json:"limits"`
	FetchedAt time.Time                    `json:"fetchedAt"`
}

type readinessCacheFile struct {
	Version    int                                           `json:"version"`
	Providers  map[domain.CLIProviderID]readinessCacheEntry  `json:"providers"`
	RateLimits map[domain.CLIProviderID]cachedRateLimitEntry `json:"rateLimits,omitempty"`
}

type readinessCacheStore struct {
	path       string
	mu         sync.Mutex
	entries    map[domain.CLIProviderID]readinessCacheEntry
	rateLimits map[domain.CLIProviderID]cachedRateLimitEntry
	gen        atomic.Uint64
}

func newReadinessCacheStore(path string) *readinessCacheStore {
	store := &readinessCacheStore{
		path:       path,
		entries:    make(map[domain.CLIProviderID]readinessCacheEntry),
		rateLimits: make(map[domain.CLIProviderID]cachedRateLimitEntry),
	}
	if path != "" {
		store.loadFromDisk()
	}
	return store
}

func binaryFingerprint(binPath string) string {
	info, err := os.Stat(binPath)
	if err != nil || info.IsDir() {
		return ""
	}
	return fmt.Sprintf("%s|%d|%d", binPath, info.Size(), info.ModTime().UnixNano())
}

func (c *readinessCacheStore) lookup(id domain.CLIProviderID, fingerprint string, now time.Time) (readinessCacheEntry, cacheHitKind) {
	if fingerprint == "" {
		return readinessCacheEntry{}, cacheMiss
	}
	c.mu.Lock()
	entry, ok := c.entries[id]
	c.mu.Unlock()
	if !ok || entry.BinaryFingerprint != fingerprint {
		return readinessCacheEntry{}, cacheMiss
	}
	if entry.CheckedAt.IsZero() {
		return readinessCacheEntry{}, cacheMiss
	}
	age := now.Sub(entry.CheckedAt)
	if age < 0 {
		age = 0
	}
	if age > readinessStaleMax {
		return readinessCacheEntry{}, cacheMiss
	}
	if entry.ReadinessState != domain.AIReadinessReady {
		// Surface auth/unsupported state immediately as stale so UI shows actionable
		// guidance without blocking, while allowing an explicit Retry to re-probe.
		return cloneCacheEntry(entry), cacheStale
	}
	if age > readinessFreshTTL {
		return cloneCacheEntry(entry), cacheStale
	}
	return cloneCacheEntry(entry), cacheFresh
}

func (c *readinessCacheStore) store(id domain.CLIProviderID, entry readinessCacheEntry) {
	if len(entry.Models) > maxCachedModels {
		entry.Models = entry.Models[:maxCachedModels]
	}
	c.mu.Lock()
	c.entries[id] = cloneCacheEntry(entry)
	c.gen.Add(1)
	snapshot := c.snapshotLocked()
	c.mu.Unlock()
	c.persist(snapshot)
}

func (c *readinessCacheStore) clear() {
	c.mu.Lock()
	c.entries = make(map[domain.CLIProviderID]readinessCacheEntry)
	c.rateLimits = make(map[domain.CLIProviderID]cachedRateLimitEntry)
	c.gen.Add(1)
	snapshot := c.snapshotLocked()
	c.mu.Unlock()
	c.persist(snapshot)
}

func (c *readinessCacheStore) lookupRateLimits(id domain.CLIProviderID, now time.Time) ([]domain.AIProviderRateLimit, bool) {
	c.mu.Lock()
	entry, ok := c.rateLimits[id]
	c.mu.Unlock()
	if !ok || len(entry.Limits) == 0 || entry.FetchedAt.IsZero() {
		return nil, false
	}
	fresh := now.Sub(entry.FetchedAt) <= rateLimitCacheTTL
	return append([]domain.AIProviderRateLimit(nil), entry.Limits...), fresh
}

func (c *readinessCacheStore) storeRateLimits(id domain.CLIProviderID, limits []domain.AIProviderRateLimit, now time.Time) {
	if len(limits) == 0 {
		return
	}
	c.mu.Lock()
	c.rateLimits[id] = cachedRateLimitEntry{
		Limits:    append([]domain.AIProviderRateLimit(nil), limits...),
		FetchedAt: now,
	}
	c.gen.Add(1)
	snapshot := c.snapshotLocked()
	c.mu.Unlock()
	c.persist(snapshot)
}

func (c *readinessCacheStore) snapshotLocked() readinessCacheFile {
	out := readinessCacheFile{
		Version:    readinessCacheVersion,
		Providers:  make(map[domain.CLIProviderID]readinessCacheEntry, len(c.entries)),
		RateLimits: make(map[domain.CLIProviderID]cachedRateLimitEntry, len(c.rateLimits)),
	}
	for k, v := range c.entries {
		out.Providers[k] = cloneCacheEntry(v)
	}
	for k, v := range c.rateLimits {
		out.RateLimits[k] = cachedRateLimitEntry{
			Limits:    append([]domain.AIProviderRateLimit(nil), v.Limits...),
			FetchedAt: v.FetchedAt,
		}
	}
	return out
}

func (c *readinessCacheStore) loadFromDisk() {
	data, err := os.ReadFile(c.path)
	if err != nil {
		return
	}
	var parsed readinessCacheFile
	if err := json.Unmarshal(data, &parsed); err != nil {
		return
	}
	if parsed.Version != readinessCacheVersion || parsed.Providers == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for id, entry := range parsed.Providers {
		if domain.ValidCLIProviderID(id) {
			c.entries[id] = cloneCacheEntry(entry)
		}
	}
	for id, rl := range parsed.RateLimits {
		if domain.ValidCLIProviderID(id) && len(rl.Limits) > 0 {
			c.rateLimits[id] = cachedRateLimitEntry{
				Limits:    append([]domain.AIProviderRateLimit(nil), rl.Limits...),
				FetchedAt: rl.FetchedAt,
			}
		}
	}
}

func (c *readinessCacheStore) persist(snapshot readinessCacheFile) {
	if c.path == "" {
		return
	}
	dir := filepath.Dir(c.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return
	}
	encoded, err := json.MarshalIndent(snapshot, "", "  ")
	if err != nil {
		return
	}
	tmp, err := os.CreateTemp(dir, "ai-readiness-cache-*.tmp")
	if err != nil {
		return
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(encoded); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return
	}
	if err := os.Rename(tmpPath, c.path); err != nil {
		_ = os.Remove(tmpPath)
	}
}

func cloneCacheEntry(entry readinessCacheEntry) readinessCacheEntry {
	out := entry
	if len(entry.ThinkingEfforts) > 0 {
		out.ThinkingEfforts = append([]string(nil), entry.ThinkingEfforts...)
	}
	if len(entry.Models) > 0 {
		out.Models = make([]domain.AIModelOption, len(entry.Models))
		for i, m := range entry.Models {
			mCopy := m
			if len(m.ThinkingEfforts) > 0 {
				mCopy.ThinkingEfforts = append([]string(nil), m.ThinkingEfforts...)
			}
			out.Models[i] = mCopy
		}
	}
	return out
}
