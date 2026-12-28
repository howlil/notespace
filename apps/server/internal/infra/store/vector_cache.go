package store

import (
	"container/list"
	"context"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

const (
	queryEmbedCacheMaxEntries = 256
	queryEmbedCacheTTL        = 10 * time.Minute
)

type cachedInt8Vector struct {
	chunkID     string
	noteID      string
	workspaceID string
	sourceKind  string
	contentHash string
	vec         []int8
	scale       float32
}

// quantizedVectorCache maintains an always-on, scope-aware in-memory int8 vector index
// covering all scopes (ScopeSelected, ScopeWhiteboard, ScopeLibrary, ScopeHybrid).
// Updates are applied incrementally on chunk/embedding mutations instead of wiping the cache.
// Top coarse hits are always re-scored with exact float32 vectors in SQLite.
type quantizedVectorCache struct {
	loadMu sync.Mutex

	mu          sync.RWMutex
	loaded      bool
	modelID     string
	dims        int
	entries     []cachedInt8Vector
	byChunk     map[string]int
	byNote      map[string][]int
	byWorkspace map[string][]int
	tombstones  int
}

func newQuantizedVectorCache() *quantizedVectorCache {
	return &quantizedVectorCache{}
}

// reset clears the entire cache (used only on full backup restore or embedding model switches).
func (c *quantizedVectorCache) reset() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.loaded = false
	c.modelID = ""
	c.dims = 0
	c.entries = nil
	c.byChunk = nil
	c.byNote = nil
	c.byWorkspace = nil
	c.tombstones = 0
	c.mu.Unlock()
}

// upsertBatch incrementally inserts or updates quantized vectors in RAM without wiping existing entries.
// If the cache has not been hydrated yet for (modelID, dims), this is a safe no-op so the first
// ensureLoaded call still hydrates the complete SQLite table.
func (c *quantizedVectorCache) upsertBatch(modelID string, dims int, items []cachedInt8Vector) {
	if c == nil || len(items) == 0 || modelID == "" || dims <= 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()

	if !c.loaded || c.modelID != modelID || c.dims != dims {
		return
	}
	if c.byChunk == nil {
		c.byChunk = make(map[string]int, len(items))
	}
	if c.byNote == nil {
		c.byNote = make(map[string][]int)
	}
	if c.byWorkspace == nil {
		c.byWorkspace = make(map[string][]int)
	}

	for _, item := range items {
		if item.chunkID == "" || len(item.vec) != dims {
			continue
		}
		if idx, exists := c.byChunk[item.chunkID]; exists {
			old := c.entries[idx]
			if old.noteID == item.noteID && old.workspaceID == item.workspaceID {
				c.entries[idx] = item
				continue
			}
			// Scope ownership changed; tombstone old slot and append new slot.
			c.entries[idx] = cachedInt8Vector{}
			c.tombstones++
		}
		newIdx := len(c.entries)
		c.entries = append(c.entries, item)
		c.byChunk[item.chunkID] = newIdx
		if item.noteID != "" {
			c.byNote[item.noteID] = append(c.byNote[item.noteID], newIdx)
		} else if item.workspaceID != "" {
			c.byWorkspace[item.workspaceID] = append(c.byWorkspace[item.workspaceID], newIdx)
		}
	}
	c.maybeCompactLocked()
}

// deleteByChunkIDs incrementally removes deleted or content-changed chunks from the RAM index.
func (c *quantizedVectorCache) deleteByChunkIDs(chunkIDs []string) {
	if c == nil || len(chunkIDs) == 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.loaded || len(c.byChunk) == 0 {
		return
	}
	for _, id := range chunkIDs {
		if idx, ok := c.byChunk[id]; ok {
			c.entries[idx] = cachedInt8Vector{}
			delete(c.byChunk, id)
			c.tombstones++
		}
	}
	c.maybeCompactLocked()
}

func (c *quantizedVectorCache) maybeCompactLocked() {
	if c.tombstones < 64 || c.tombstones*4 < len(c.entries) {
		return
	}
	liveCount := len(c.entries) - c.tombstones
	if liveCount < 0 {
		liveCount = 0
	}
	compacted := make([]cachedInt8Vector, 0, liveCount)
	byChunk := make(map[string]int, liveCount)
	byNote := make(map[string][]int)
	byWorkspace := make(map[string][]int)
	for _, e := range c.entries {
		if e.chunkID == "" {
			continue
		}
		idx := len(compacted)
		compacted = append(compacted, e)
		byChunk[e.chunkID] = idx
		if e.noteID != "" {
			byNote[e.noteID] = append(byNote[e.noteID], idx)
		} else if e.workspaceID != "" {
			byWorkspace[e.workspaceID] = append(byWorkspace[e.workspaceID], idx)
		}
	}
	c.entries = compacted
	c.byChunk = byChunk
	c.byNote = byNote
	c.byWorkspace = byWorkspace
	c.tombstones = 0
}

// ensureLoaded hydrates the RAM int8 index once per (modelID, dims) from SQLite.
func (c *quantizedVectorCache) ensureLoaded(ctx context.Context, tx sqlite.DBTX, modelID string, dims int) bool {
	if c == nil || modelID == "" || dims <= 0 {
		return false
	}

	c.mu.RLock()
	if c.loaded && c.modelID == modelID && c.dims == dims {
		c.mu.RUnlock()
		return true
	}
	c.mu.RUnlock()

	c.loadMu.Lock()
	defer c.loadMu.Unlock()

	// Double-check after acquiring loadMu.
	c.mu.RLock()
	if c.loaded && c.modelID == modelID && c.dims == dims {
		c.mu.RUnlock()
		return true
	}
	c.mu.RUnlock()

	rows, err := tx.QueryContext(ctx, `
		SELECT e.chunk_id, c.note_id, c.workspace_id, c.source_kind, e.content_hash, e.vector
		FROM chunk_embeddings e
		INNER JOIN knowledge_chunks c ON c.id = e.chunk_id
		WHERE e.model = ? AND e.dimensions = ? AND e.content_hash = c.content_hash`,
		modelID, dims,
	)
	if err != nil {
		return false
	}
	defer func() { _ = rows.Close() }()

	loaded := make([]cachedInt8Vector, 0, 256)
	byChunk := make(map[string]int, 256)
	byNote := make(map[string][]int)
	byWorkspace := make(map[string][]int)

	for rows.Next() {
		var cid, noteID, wsID, kind, hash string
		var blob []byte
		if rows.Scan(&cid, &noteID, &wsID, &kind, &hash, &blob) != nil {
			continue
		}
		fv := domain.DecodeVectorLE(blob)
		if len(fv) != dims {
			continue
		}
		qv, sc := domain.QuantizeVectorInt8(fv)
		idx := len(loaded)
		loaded = append(loaded, cachedInt8Vector{
			chunkID:     cid,
			noteID:      noteID,
			workspaceID: wsID,
			sourceKind:  kind,
			contentHash: hash,
			vec:         qv,
			scale:       sc,
		})
		byChunk[cid] = idx
		if noteID != "" {
			byNote[noteID] = append(byNote[noteID], idx)
		} else if wsID != "" {
			byWorkspace[wsID] = append(byWorkspace[wsID], idx)
		}
	}
	if err := rows.Err(); err != nil {
		return false
	}

	c.mu.Lock()
	c.loaded = true
	c.modelID = modelID
	c.dims = dims
	c.entries = loaded
	c.byChunk = byChunk
	c.byNote = byNote
	c.byWorkspace = byWorkspace
	c.tombstones = 0
	c.mu.Unlock()
	return true
}

// searchScope scans strictly in-scope quantized vectors in RAM and returns the top-K chunk IDs,
// the scope-wide median int8 similarity, total in-scope vector count, and whether the cache served the search.
func (c *quantizedVectorCache) searchScope(
	ctx context.Context,
	tx sqlite.DBTX,
	modelID string,
	queryVec []float32,
	fullLibrary bool,
	allowedWorkspaceID string,
	allowedNoteIDs []string,
	minFloor float64,
	topK int,
) (candidateIDs []string, medianSim float64, sampleCount int, ok bool) {
	if c == nil || len(queryVec) == 0 || modelID == "" {
		return nil, 0, 0, false
	}
	if !c.ensureLoaded(ctx, tx, modelID, len(queryVec)) {
		return nil, 0, 0, false
	}

	qInt8, qScale := domain.QuantizeVectorInt8(queryVec)
	// Slightly relax the coarse floor so int8 quantization jitter never drops borderline float32 hits.
	coarseFloor := minFloor - 0.06
	if coarseFloor < 0.05 {
		coarseFloor = 0.05
	}

	type scored struct {
		id  string
		sim float64
	}

	c.mu.RLock()
	if !c.loaded || c.modelID != modelID || c.dims != len(queryVec) {
		c.mu.RUnlock()
		return nil, 0, 0, false
	}

	var hits []scored
	var allSims []float64

	evalEntry := func(e cachedInt8Vector) {
		if e.chunkID == "" {
			return
		}
		sim := domain.DotProductInt8(qInt8, qScale, e.vec, e.scale)
		allSims = append(allSims, sim)
		if sim >= coarseFloor {
			hits = append(hits, scored{id: e.chunkID, sim: sim})
		}
	}

	if fullLibrary {
		allSims = make([]float64, 0, len(c.entries))
		hits = make([]scored, 0, min(len(c.entries), topK*2))
		for _, e := range c.entries {
			evalEntry(e)
		}
	} else {
		if allowedWorkspaceID != "" {
			for _, idx := range c.byWorkspace[allowedWorkspaceID] {
				evalEntry(c.entries[idx])
			}
		}
		for _, nid := range allowedNoteIDs {
			for _, idx := range c.byNote[nid] {
				evalEntry(c.entries[idx])
			}
		}
	}
	c.mu.RUnlock()

	if len(allSims) == 0 {
		return nil, 0, 0, true
	}

	sort.Float64s(allSims)
	medianSim = allSims[len(allSims)/2]

	if len(hits) == 0 {
		return nil, medianSim, len(allSims), true
	}

	sort.Slice(hits, func(i, j int) bool {
		if hits[i].sim != hits[j].sim {
			return hits[i].sim > hits[j].sim
		}
		return hits[i].id < hits[j].id
	})
	if len(hits) > topK {
		hits = hits[:topK]
	}
	ids := make([]string, len(hits))
	for i, h := range hits {
		ids[i] = h.id
	}
	return ids, medianSim, len(allSims), true
}

// stats returns the current cached entry count and loaded state (used by diagnostics and tests).
func (c *quantizedVectorCache) stats() (loaded bool, count int, modelID string) {
	if c == nil {
		return false, 0, ""
	}
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.loaded, len(c.byChunk), c.modelID
}

// queryEmbeddingLRU caches normalized query vectors in memory so repeated queries,
// follow-up retries, and multi-hop decompositions avoid redundant HTTP embedder calls.
type queryEmbeddingLRU struct {
	mu      sync.Mutex
	maxSize int
	ttl     time.Duration
	ll      *list.List
	items   map[string]*list.Element
}

type queryEmbedEntry struct {
	key       string
	vec       []float32
	expiresAt time.Time
}

func newQueryEmbeddingLRU(maxSize int, ttl time.Duration) *queryEmbeddingLRU {
	if maxSize <= 0 {
		maxSize = queryEmbedCacheMaxEntries
	}
	if ttl <= 0 {
		ttl = queryEmbedCacheTTL
	}
	return &queryEmbeddingLRU{
		maxSize: maxSize,
		ttl:     ttl,
		ll:      list.New(),
		items:   make(map[string]*list.Element, maxSize),
	}
}

func queryEmbedCacheKey(modelID, prefixedQuery string) string {
	return modelID + "\x00" + strings.TrimSpace(prefixedQuery)
}

func (q *queryEmbeddingLRU) get(modelID, prefixedQuery string) ([]float32, bool) {
	if q == nil || modelID == "" {
		return nil, false
	}
	key := queryEmbedCacheKey(modelID, prefixedQuery)
	now := time.Now()
	q.mu.Lock()
	defer q.mu.Unlock()
	el, ok := q.items[key]
	if !ok {
		return nil, false
	}
	ent := el.Value.(*queryEmbedEntry)
	if now.After(ent.expiresAt) {
		q.ll.Remove(el)
		delete(q.items, key)
		return nil, false
	}
	q.ll.MoveToFront(el)
	return ent.vec, true
}

func (q *queryEmbeddingLRU) put(modelID, prefixedQuery string, vec []float32) {
	if q == nil || modelID == "" || len(vec) == 0 {
		return
	}
	key := queryEmbedCacheKey(modelID, prefixedQuery)
	cp := append([]float32(nil), vec...)
	exp := time.Now().Add(q.ttl)

	q.mu.Lock()
	defer q.mu.Unlock()
	if el, ok := q.items[key]; ok {
		ent := el.Value.(*queryEmbedEntry)
		ent.vec = cp
		ent.expiresAt = exp
		q.ll.MoveToFront(el)
		return
	}
	el := q.ll.PushFront(&queryEmbedEntry{
		key:       key,
		vec:       cp,
		expiresAt: exp,
	})
	q.items[key] = el
	for q.ll.Len() > q.maxSize {
		back := q.ll.Back()
		if back == nil {
			break
		}
		q.ll.Remove(back)
		delete(q.items, back.Value.(*queryEmbedEntry).key)
	}
}

func (q *queryEmbeddingLRU) clear() {
	if q == nil {
		return
	}
	q.mu.Lock()
	q.ll.Init()
	q.items = make(map[string]*list.Element, q.maxSize)
	q.mu.Unlock()
}
