// Package store coordinates Notespace's transactional SQLite persistence
// across Workspaces, Canvas scenes, Notes, Placements, Highlights, Tags,
// Assets, Trash, FTS5 Search, and portable Backups.
package store

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
	"github.com/howlil/notespace/apps/server/internal/infra/store/paging"
)

// Store is the single transactional persistence coordinator composing Notespace's
// dual-pool SQLite handle and ephemeral workspace pagination snapshot cache.
type Store struct {
	db         *sqlite.DB
	assetDir   string
	pagination *paging.Cache

	embedderMu sync.RWMutex
	embedder   domain.Embedder

	rerankerMu sync.RWMutex
	reranker   domain.Reranker

	vectorCache        *quantizedVectorCache
	queryEmbedCache    *queryEmbeddingLRU
	knowledgeSyncedGen atomic.Uint64

	ingestWakeCh  chan struct{}
	priorityNotes sync.Map // map[string]struct{} of noteIDs awaiting priority chunk/embed

	memQueueMu sync.Mutex
	memClosed  bool
	memQueue   chan memoryJob
	memDone    chan struct{}
}

// SetEmbedder attaches (or clears when nil) an optional local Embedder for hybrid retrieval.
func (s *Store) SetEmbedder(emb domain.Embedder) {
	s.embedderMu.Lock()
	old := s.embedder
	s.embedder = emb
	s.embedderMu.Unlock()

	oldModel := ""
	if old != nil {
		oldModel = old.ModelID()
	}
	newModel := ""
	if emb != nil {
		newModel = emb.ModelID()
	}
	if oldModel != newModel {
		s.vectorCache.reset()
		s.queryEmbedCache.clear()
	}
	if emb != nil {
		s.signalIngestWorker()
	}
}

func (s *Store) currentEmbedder() domain.Embedder {
	s.embedderMu.RLock()
	emb := s.embedder
	s.embedderMu.RUnlock()
	return emb
}

// SetReranker attaches (or clears when nil) an optional Stage-2 cross-encoder Reranker.
func (s *Store) SetReranker(rr domain.Reranker) {
	s.rerankerMu.Lock()
	s.reranker = rr
	s.rerankerMu.Unlock()
}

func (s *Store) currentReranker() domain.Reranker {
	s.rerankerMu.RLock()
	rr := s.reranker
	s.rerankerMu.RUnlock()
	return rr
}

// enqueueKnowledgeIngest wakes the background knowledge/embedding worker immediately
// to prioritize chunking and embedding a newly saved note or PDF source text.
func (s *Store) enqueueKnowledgeIngest(noteID string) {
	if id := strings.TrimSpace(noteID); id != "" {
		s.priorityNotes.Store(id, struct{}{})
	}
	s.signalIngestWorker()
}

func (s *Store) signalIngestWorker() {
	if s.ingestWakeCh == nil {
		return
	}
	select {
	case s.ingestWakeCh <- struct{}{}:
	default:
	}
}

// resetKnowledgeCaches clears derived in-memory RAG caches after full library restore.
func (s *Store) resetKnowledgeCaches() {
	s.knowledgeSyncedGen.Store(0)
	s.vectorCache.reset()
	s.queryEmbedCache.clear()
	s.signalIngestWorker()
}

func (s *Store) advanceKnowledgeSyncedGen(gen uint64) {
	for {
		cur := s.knowledgeSyncedGen.Load()
		if cur >= gen {
			return
		}
		if s.knowledgeSyncedGen.CompareAndSwap(cur, gen) {
			return
		}
	}
}

func Open(ctx context.Context, path string) (*Store, error) {
	db, err := sqlite.Open(ctx, path, sqlite.OpenOptions{
		MigrationHook: scrubRetiredNoteArtifactsTx,
	})
	if err != nil {
		return nil, err
	}
	st := &Store{
		db:              db,
		assetDir:        db.Path() + ".assets",
		pagination:      paging.New(time.Now),
		vectorCache:     newQuantizedVectorCache(),
		queryEmbedCache: newQueryEmbeddingLRU(queryEmbedCacheMaxEntries, queryEmbedCacheTTL),
		ingestWakeCh:    make(chan struct{}, 1),
		memQueue:        make(chan memoryJob, 128),
		memDone:         make(chan struct{}),
	}
	st.startMemoryWorker()
	_ = st.GCUnreferencedAssetBlobs(ctx)
	return st, nil
}

func (s *Store) PoolStats() sqlite.PoolStats {
	return s.db.PoolStats()
}

func (s *Store) Close() error {
	s.stopMemoryWorker()
	return s.db.Close()
}

func (s *Store) Healthy(ctx context.Context) error {
	return s.db.Healthy(ctx)
}
