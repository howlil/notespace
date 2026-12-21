package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

const (
	defaultEmbedBatchSize = 32
	embedBatchYield       = 150 * time.Millisecond
)

type pendingEmbeddingChunk struct {
	id          string
	contentHash string
	embedText   string
}

// SyncChunkEmbeddingsBatch embeds up to batchSize unembedded/changed knowledge chunks
// strictly outside any SQLite write transaction, then commits vectors in one short write tx
// while re-verifying content_hash so stale vectors are never persisted.
func (s *Store) SyncChunkEmbeddingsBatch(ctx context.Context, batchSize int) (int, error) {
	emb := s.currentEmbedder()
	if emb == nil || !emb.Available(ctx) {
		return 0, nil
	}
	if batchSize <= 0 {
		batchSize = defaultEmbedBatchSize
	}

	stale, err := s.knowledgeIndexIsStale(ctx)
	if err != nil {
		return 0, err
	}
	if stale {
		if _, _, err := s.syncKnowledgeIndex(ctx); err != nil {
			return 0, err
		}
	}

	modelID := emb.ModelID()
	pending, err := s.loadPendingEmbeddingChunks(ctx, modelID, batchSize)
	if err != nil || len(pending) == 0 {
		return 0, err
	}

	texts := make([]string, len(pending))
	for i, item := range pending {
		texts[i] = item.embedText
	}

	// Compute embeddings strictly outside any SQLite transaction so Canvas/Note autosave never blocks.
	vectors, err := emb.EmbedBatch(ctx, texts)
	if err != nil {
		return 0, err
	}
	if len(vectors) != len(pending) {
		return 0, nil
	}

	now := sqlite.NowUTC()
	written := 0
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		for i, item := range pending {
			vec := domain.NormalizeL2(vectors[i])
			if len(vec) == 0 {
				continue
			}
			// Re-verify chunk still exists with the exact same content_hash (0% stale vectors).
			var liveHash string
			err := tx.QueryRowContext(ctx, `SELECT content_hash FROM knowledge_chunks WHERE id=?`, item.id).Scan(&liveHash)
			if errors.Is(err, sql.ErrNoRows) || (err == nil && liveHash != item.contentHash) {
				continue
			}
			if err != nil {
				return err
			}
			blob := domain.EncodeVectorLE(vec)
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO chunk_embeddings(chunk_id, model, dimensions, content_hash, vector, created_at)
				VALUES (?,?,?,?,?,?)
				ON CONFLICT(chunk_id, model) DO UPDATE SET
					dimensions=excluded.dimensions,
					content_hash=excluded.content_hash,
					vector=excluded.vector,
					created_at=excluded.created_at`,
				item.id, modelID, len(vec), item.contentHash, blob, now,
			); err != nil {
				return err
			}
			written++
		}
		return nil
	})
	return written, err
}

// StartEmbeddingWorker runs a gentle background loop that drains pending chunk embeddings
// in small out-of-tx batches with yields between batches so interactive writes stay uncontested.
func (s *Store) StartEmbeddingWorker(ctx context.Context, interval time.Duration) <-chan struct{} {
	done := make(chan struct{})
	if interval <= 0 {
		interval = 5 * time.Second
	}
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		drain := func() {
			for {
				if ctx.Err() != nil {
					return
				}
				n, err := s.SyncChunkEmbeddingsBatch(ctx, defaultEmbedBatchSize)
				if err != nil || n < defaultEmbedBatchSize {
					return
				}
				timer := time.NewTimer(embedBatchYield)
				select {
				case <-ctx.Done():
					timer.Stop()
					return
				case <-timer.C:
				}
			}
		}

		// Initial gentle pass after startup.
		drain()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				drain()
			}
		}
	}()
	return done
}

func (s *Store) loadPendingEmbeddingChunks(ctx context.Context, modelID string, limit int) ([]pendingEmbeddingChunk, error) {
	var out []pendingEmbeddingChunk
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT c.id, c.content_hash, c.title, c.heading_path_json, c.content
			FROM knowledge_chunks c
			LEFT JOIN chunk_embeddings e
				ON e.chunk_id = c.id AND e.model = ? AND e.content_hash = c.content_hash
			WHERE e.chunk_id IS NULL
			ORDER BY c.updated_at DESC, c.id ASC
			LIMIT ?`, modelID, limit)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var id, hash, title, headingJSON, content string
			if err := rows.Scan(&id, &hash, &title, &headingJSON, &content); err != nil {
				return err
			}
			var headingPath []string
			_ = json.Unmarshal([]byte(headingJSON), &headingPath)
			var parts []string
			if len(headingPath) > 0 {
				parts = append(parts, strings.Join(headingPath, " > "))
			} else if strings.TrimSpace(title) != "" {
				parts = append(parts, strings.TrimSpace(title))
			}
			parts = append(parts, content)
			out = append(out, pendingEmbeddingChunk{
				id:          id,
				contentHash: hash,
				embedText:   strings.Join(parts, "\n"),
			})
		}
		return rows.Err()
	})
	return out, err
}

// queryKnowledgeSemanticTx scans strictly in-scope, content_hash-verified chunk_embeddings
// in pure Go using dot-product similarity over L2-normalized vectors.
func queryKnowledgeSemanticTx(
	ctx context.Context,
	tx sqlite.DBTX,
	req domain.RetrieveRequest,
	modelID string,
	queryVec []float32,
	limit int,
) ([]domain.EvidenceChunk, float64, error) {
	if len(queryVec) == 0 || modelID == "" {
		return nil, 0, nil
	}
	scopeWhere, scopeArgs := buildScopeWhereClause(req.Scope)
	args := make([]any, 0, 2+len(scopeArgs))
	args = append(args, modelID, len(queryVec))
	args = append(args, scopeArgs...)

	rows, err := tx.QueryContext(ctx, `
		SELECT c.id, c.source_kind, c.workspace_id, c.note_id, c.element_id,
			c.block_ids_json, c.heading_path_json, c.page_number, c.start_seconds, c.end_seconds,
			c.title, c.content, c.content_hash, c.source_revision, c.source_sha256,
			e.vector
		FROM chunk_embeddings e
		INNER JOIN knowledge_chunks c ON c.id = e.chunk_id
		WHERE e.model = ?
			AND e.dimensions = ?
			AND e.content_hash = c.content_hash
			AND `+scopeWhere, args...)
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = rows.Close() }()

	type vecHit struct {
		ev  domain.EvidenceChunk
		sim float64
	}
	var hits []vecHit
	for rows.Next() {
		var ev domain.EvidenceChunk
		var blockIDsJSON, headingPathJSON string
		var vecBlob []byte
		if err := rows.Scan(
			&ev.ChunkID, &ev.SourceKind, &ev.WorkspaceID, &ev.NoteID, &ev.ElementID,
			&blockIDsJSON, &headingPathJSON, &ev.PageNumber, &ev.StartSeconds, &ev.EndSeconds,
			&ev.Title, &ev.Content, &ev.ContentHash, &ev.SourceRevision, &ev.SourceSHA256,
			&vecBlob,
		); err != nil {
			return nil, 0, err
		}
		vec := domain.DecodeVectorLE(vecBlob)
		if len(vec) != len(queryVec) {
			continue
		}
		sim := domain.DotProduct(queryVec, vec)
		if sim < domain.MinSemanticCosineFloor {
			continue
		}
		_ = json.Unmarshal([]byte(blockIDsJSON), &ev.BlockIDs)
		_ = json.Unmarshal([]byte(headingPathJSON), &ev.HeadingPath)
		if ev.HeadingPath == nil {
			ev.HeadingPath = []string{}
		}
		ev.Score = sim
		ev.Signals = []string{"semantic"}
		hits = append(hits, vecHit{ev: ev, sim: sim})
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	if len(hits) == 0 {
		return nil, 0, nil
	}

	sort.Slice(hits, func(i, j int) bool {
		if hits[i].sim != hits[j].sim {
			return hits[i].sim > hits[j].sim
		}
		return hits[i].ev.ChunkID < hits[j].ev.ChunkID
	})

	topSim := hits[0].sim
	if len(hits) > limit {
		hits = hits[:limit]
	}
	out := make([]domain.EvidenceChunk, len(hits))
	for i := range hits {
		out[i] = hits[i].ev
	}
	return out, topSim, nil
}
