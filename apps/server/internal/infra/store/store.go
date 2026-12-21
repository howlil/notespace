// Package store coordinates Notespace's transactional SQLite persistence
// across Workspaces, Canvas scenes, Notes, Placements, Highlights, Tags,
// Assets, Trash, FTS5 Search, and portable Backups.
package store

import (
	"context"
	"sync"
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
}

// SetEmbedder attaches (or clears when nil) an optional local Embedder for Phase 04 hybrid retrieval.
func (s *Store) SetEmbedder(emb domain.Embedder) {
	s.embedderMu.Lock()
	s.embedder = emb
	s.embedderMu.Unlock()
}

func (s *Store) currentEmbedder() domain.Embedder {
	s.embedderMu.RLock()
	emb := s.embedder
	s.embedderMu.RUnlock()
	return emb
}

func Open(ctx context.Context, path string) (*Store, error) {
	db, err := sqlite.Open(ctx, path, sqlite.OpenOptions{
		MigrationHook: scrubRetiredNoteArtifactsTx,
	})
	if err != nil {
		return nil, err
	}
	st := &Store{
		db:         db,
		assetDir:   db.Path() + ".assets",
		pagination: paging.New(time.Now),
	}
	_ = st.GCUnreferencedAssetBlobs(ctx)
	return st, nil
}

func (s *Store) PoolStats() sqlite.PoolStats {
	return s.db.PoolStats()
}

func (s *Store) Close() error {
	return s.db.Close()
}

func (s *Store) Healthy(ctx context.Context) error {
	return s.db.Healthy(ctx)
}
