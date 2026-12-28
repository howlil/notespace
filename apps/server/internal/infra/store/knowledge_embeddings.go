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
	defaultEmbedBatchSize     = 32
	embedBatchYield           = 150 * time.Millisecond
	priorityEmbedBatchYield   = 40 * time.Millisecond
	onDemandEmbedTimeout      = 1200 * time.Millisecond
	onDemandEmbedMaxBatchSize = 4
)

type pendingEmbeddingChunk struct {
	id          string
	noteID      string
	workspaceID string
	sourceKind  string
	contentHash string
	embedText   string
}

// SyncChunkEmbeddingsBatch embeds up to batchSize unembedded/changed knowledge chunks
// strictly outside any SQLite write transaction, then commits vectors in one short write tx
// while re-verifying content_hash and updating the in-memory int8 vector cache incrementally.
func (s *Store) SyncChunkEmbeddingsBatch(ctx context.Context, batchSize int) (int, error) {
	emb := s.currentEmbedder()
	if emb == nil || !emb.Available(ctx) {
		return 0, nil
	}
	if batchSize <= 0 {
		batchSize = defaultEmbedBatchSize
	}

	if _, _, _, err := s.ensureKnowledgeIndexSynced(ctx); err != nil {
		return 0, err
	}

	modelID := emb.ModelID()
	pending, err := s.loadPendingEmbeddingChunks(ctx, modelID, batchSize)
	if err != nil || len(pending) == 0 {
		return 0, err
	}

	return s.commitPendingEmbeddings(ctx, emb, pending)
}

// commitPendingEmbeddings reuses existing content_hash vectors when available, computes missing
// embeddings strictly outside any SQLite tx, persists via WithTxQuiet, and incrementally updates
// the RAM int8 vector cache without invalidating unrelated entries.
func (s *Store) commitPendingEmbeddings(ctx context.Context, emb domain.Embedder, pending []pendingEmbeddingChunk) (int, error) {
	if emb == nil || len(pending) == 0 {
		return 0, nil
	}
	modelID := emb.ModelID()

	// 1. Content-hash vector deduplication: reuse vectors already persisted for the same (model, content_hash).
	reusedByHash := make(map[string][]float32)
	uniqueHashes := make([]string, 0, len(pending))
	seenHash := make(map[string]bool, len(pending))
	for _, item := range pending {
		if item.contentHash != "" && !seenHash[item.contentHash] {
			seenHash[item.contentHash] = true
			uniqueHashes = append(uniqueHashes, item.contentHash)
		}
	}
	if len(uniqueHashes) > 0 {
		_ = s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
			placeholders := strings.Repeat("?,", len(uniqueHashes)-1) + "?"
			args := make([]any, 0, 1+len(uniqueHashes))
			args = append(args, modelID)
			for _, h := range uniqueHashes {
				args = append(args, h)
			}
			rows, err := tx.QueryContext(ctx, `
				SELECT content_hash, vector
				FROM chunk_embeddings
				WHERE model = ? AND content_hash IN (`+placeholders+`)`, args...)
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var hash string
				var blob []byte
				if rows.Scan(&hash, &blob) == nil {
					if _, ok := reusedByHash[hash]; !ok {
						if fv := domain.DecodeVectorLE(blob); len(fv) > 0 {
							reusedByHash[hash] = fv
						}
					}
				}
			}
			return rows.Err()
		})
	}

	resolvedVecs := make([][]float32, len(pending))
	toEmbedIdx := make([]int, 0, len(pending))
	toEmbedTexts := make([]string, 0, len(pending))
	for i, item := range pending {
		if vec, ok := reusedByHash[item.contentHash]; ok && len(vec) > 0 {
			resolvedVecs[i] = vec
			continue
		}
		toEmbedIdx = append(toEmbedIdx, i)
		toEmbedTexts = append(toEmbedTexts, item.embedText)
	}

	// 2. Compute missing embeddings strictly outside any SQLite transaction so Canvas/Note autosave never blocks.
	if len(toEmbedTexts) > 0 {
		vectors, err := emb.EmbedBatch(ctx, toEmbedTexts)
		if err != nil {
			return 0, err
		}
		if len(vectors) != len(toEmbedTexts) {
			return 0, nil
		}
		for k, origIdx := range toEmbedIdx {
			resolvedVecs[origIdx] = domain.NormalizeL2(vectors[k])
		}
	}

	now := sqlite.NowUTC()
	written := 0
	var upserts []cachedInt8Vector
	dims := 0

	err := s.db.WithTxQuiet(ctx, func(tx *sql.Tx) error {
		for i, item := range pending {
			vec := resolvedVecs[i]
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
			dims = len(vec)
			qv, sc := domain.QuantizeVectorInt8(vec)
			upserts = append(upserts, cachedInt8Vector{
				chunkID:     item.id,
				noteID:      item.noteID,
				workspaceID: item.workspaceID,
				sourceKind:  item.sourceKind,
				contentHash: item.contentHash,
				vec:         qv,
				scale:       sc,
			})
			written++
		}
		return nil
	})
	if err == nil && len(upserts) > 0 && dims > 0 {
		s.vectorCache.upsertBatch(modelID, dims, upserts)
	}
	return written, err
}

// syncScopePendingEmbeddings embeds up to maxBatch unembedded chunks inside the active scope
// on demand (strictly outside any SQLite tx, bounded by a short timeout) so newly edited notes
// get immediate semantic coverage without waiting for the background worker.
func (s *Store) syncScopePendingEmbeddings(ctx context.Context, scope domain.RetrievalScope, emb domain.Embedder, maxBatch int) {
	if emb == nil || maxBatch <= 0 {
		return
	}
	modelID := emb.ModelID()
	profile := domain.EmbeddingProfileForModel(modelID)
	scopeWhere, scopeArgs := buildScopeWhereClause(scope)

	var pending []pendingEmbeddingChunk
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		args := make([]any, 0, 1+len(scopeArgs)+1)
		args = append(args, modelID)
		args = append(args, scopeArgs...)
		args = append(args, maxBatch+1)
		rows, err := tx.QueryContext(ctx, `
			SELECT c.id, c.note_id, c.workspace_id, c.content_hash, c.source_kind, c.title, c.heading_path_json, c.page_number, c.start_seconds, c.content
			FROM knowledge_chunks c
			LEFT JOIN chunk_embeddings e
				ON e.chunk_id = c.id AND e.model = ? AND e.content_hash = c.content_hash
			WHERE e.chunk_id IS NULL AND `+scopeWhere+`
			ORDER BY c.updated_at DESC, c.id ASC
			LIMIT ?`, args...)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var id, noteID, wsID, hash, sourceKind, title, headingJSON, content string
			var pageNumber int
			var startSeconds float64
			if err := rows.Scan(&id, &noteID, &wsID, &hash, &sourceKind, &title, &headingJSON, &pageNumber, &startSeconds, &content); err != nil {
				return err
			}
			pending = append(pending, pendingEmbeddingChunk{
				id:          id,
				noteID:      noteID,
				workspaceID: wsID,
				sourceKind:  sourceKind,
				contentHash: hash,
				embedText:   formatChunkEmbedText(profile.DocumentPrefix, sourceKind, title, headingJSON, pageNumber, startSeconds, content),
			})
		}
		return rows.Err()
	})
	if err != nil || len(pending) == 0 || len(pending) > maxBatch {
		// Only run synchronous micro-batch when the pending set is genuinely small (<= maxBatch);
		// bulk backfills (e.g. a newly indexed PDF book) stay in the priority background worker.
		return
	}

	embedCtx, cancel := context.WithTimeout(ctx, onDemandEmbedTimeout)
	defer cancel()
	_, _ = s.commitPendingEmbeddings(embedCtx, emb, pending)
}

func (s *Store) resolveQueryEmbedding(ctx context.Context, emb domain.Embedder, profile domain.EmbeddingProfile, query string) ([]float32, bool) {
	if emb == nil {
		return nil, false
	}
	modelID := emb.ModelID()
	prefixed := profile.QueryPrefix + query
	if cached, ok := s.queryEmbedCache.get(modelID, prefixed); ok && len(cached) > 0 {
		return cached, true
	}
	vecs, embErr := emb.EmbedBatch(ctx, []string{prefixed})
	if embErr != nil || len(vecs) != 1 || len(vecs[0]) == 0 {
		return nil, false
	}
	norm := domain.NormalizeL2(vecs[0])
	s.queryEmbedCache.put(modelID, prefixed, norm)
	return norm, false
}

func formatChunkEmbedText(docPrefix, sourceKind, title, headingJSON string, pageNumber int, startSeconds float64, content string) string {
	var headingPath []string
	_ = json.Unmarshal([]byte(headingJSON), &headingPath)
	header := domain.FormatContextualChunkHeader(sourceKind, title, headingPath, pageNumber, startSeconds)
	if header != "" {
		return docPrefix + header + "\n" + content
	}
	return docPrefix + content
}

// WarmVectorCache pre-hydrates the in-memory int8 vector index on startup so the first
// semantic query never pays a cold-load penalty.
func (s *Store) WarmVectorCache(ctx context.Context) {
	emb := s.currentEmbedder()
	if emb == nil {
		return
	}
	modelID := emb.ModelID()
	var dims int
	_ = s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT dimensions FROM chunk_embeddings WHERE model=? LIMIT 1`, modelID).Scan(&dims); err != nil || dims <= 0 {
			return nil
		}
		s.vectorCache.ensureLoaded(ctx, tx, modelID, dims)
		return nil
	})
}

// StartKnowledgeIngestWorker runs an event-driven background loop that:
//  1. Wakes immediately when notes or PDF source texts are saved (zero 5s polling wait),
//  2. Chunks priority notes incrementally (even when no local embedder is configured),
//  3. Embeds priority note chunks (TOC/early pages first) out-of-tx and upserts into RAM vectorCache,
//  4. Periodically backfills any remaining unembedded library chunks with gentle yields.
func (s *Store) StartKnowledgeIngestWorker(ctx context.Context, interval time.Duration) <-chan struct{} {
	done := make(chan struct{})
	if interval <= 0 {
		interval = 5 * time.Second
	}
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		// Warm RAM vector cache asynchronously on startup before serving queries.
		s.WarmVectorCache(ctx)

		drainPriority := func() {
			for {
				if ctx.Err() != nil {
					return
				}
				var noteIDs []string
				s.priorityNotes.Range(func(key, _ any) bool {
					if id, ok := key.(string); ok {
						noteIDs = append(noteIDs, id)
						s.priorityNotes.Delete(key)
					}
					return true
				})
				if len(noteIDs) == 0 {
					return
				}
				for _, nid := range noteIDs {
					if ctx.Err() != nil {
						return
					}
					_ = s.syncSingleNoteKnowledge(ctx, nid)
					if emb := s.currentEmbedder(); emb != nil && emb.Available(ctx) {
						s.drainNoteEmbeddingsPriority(ctx, nid, emb)
					}
				}
			}
		}

		drainBackfill := func() {
			if ctx.Err() != nil {
				return
			}
			emb := s.currentEmbedder()
			if emb == nil || !emb.Available(ctx) {
				// Still keep derived chunks warm if authoring writes occurred.
				_, _, _, _ = s.ensureKnowledgeIndexSynced(ctx)
				return
			}
			for {
				if ctx.Err() != nil {
					return
				}
				// Always preempt backfill if a new high-priority upload/edit arrived.
				drainPriority()
				n, err := s.SyncChunkEmbeddingsBatch(ctx, defaultEmbedBatchSize)
				if err != nil || n < defaultEmbedBatchSize {
					return
				}
				timer := time.NewTimer(embedBatchYield)
				select {
				case <-ctx.Done():
					timer.Stop()
					return
				case <-s.ingestWakeCh:
					timer.Stop()
					drainPriority()
				case <-timer.C:
				}
			}
		}

		// Initial gentle pass after startup.
		drainPriority()
		drainBackfill()
		for {
			select {
			case <-ctx.Done():
				return
			case <-s.ingestWakeCh:
				drainPriority()
			case <-ticker.C:
				drainPriority()
				drainBackfill()
			}
		}
	}()
	return done
}

func (s *Store) drainNoteEmbeddingsPriority(ctx context.Context, noteID string, emb domain.Embedder) {
	if noteID == "" || emb == nil {
		return
	}
	modelID := emb.ModelID()
	for {
		if ctx.Err() != nil {
			return
		}
		pending, err := s.loadPendingEmbeddingChunksForNote(ctx, modelID, noteID, defaultEmbedBatchSize)
		if err != nil || len(pending) == 0 {
			return
		}
		written, err := s.commitPendingEmbeddings(ctx, emb, pending)
		if err != nil || written == 0 || len(pending) < defaultEmbedBatchSize {
			return
		}
		timer := time.NewTimer(priorityEmbedBatchYield)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (s *Store) loadPendingEmbeddingChunksForNote(ctx context.Context, modelID, noteID string, limit int) ([]pendingEmbeddingChunk, error) {
	var out []pendingEmbeddingChunk
	profile := domain.EmbeddingProfileForModel(modelID)
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT c.id, c.note_id, c.workspace_id, c.content_hash, c.source_kind, c.title, c.heading_path_json, c.page_number, c.start_seconds, c.content
			FROM knowledge_chunks c
			LEFT JOIN chunk_embeddings e
				ON e.chunk_id = c.id AND e.model = ? AND e.content_hash = c.content_hash
			WHERE c.note_id = ? AND e.chunk_id IS NULL
			ORDER BY
				CASE WHEN c.element_id = 'pdf_overview' THEN 0 ELSE 1 END ASC,
				c.page_number ASC,
				c.ordinal ASC,
				c.id ASC
			LIMIT ?`, modelID, noteID, limit)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var id, nid, wsID, hash, sourceKind, title, headingJSON, content string
			var pageNumber int
			var startSeconds float64
			if err := rows.Scan(&id, &nid, &wsID, &hash, &sourceKind, &title, &headingJSON, &pageNumber, &startSeconds, &content); err != nil {
				return err
			}
			out = append(out, pendingEmbeddingChunk{
				id:          id,
				noteID:      nid,
				workspaceID: wsID,
				sourceKind:  sourceKind,
				contentHash: hash,
				embedText:   formatChunkEmbedText(profile.DocumentPrefix, sourceKind, title, headingJSON, pageNumber, startSeconds, content),
			})
		}
		return rows.Err()
	})
	return out, err
}

func (s *Store) loadPendingEmbeddingChunks(ctx context.Context, modelID string, limit int) ([]pendingEmbeddingChunk, error) {
	var out []pendingEmbeddingChunk
	profile := domain.EmbeddingProfileForModel(modelID)
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT c.id, c.note_id, c.workspace_id, c.content_hash, c.source_kind, c.title, c.heading_path_json, c.page_number, c.start_seconds, c.content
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
			var id, nid, wsID, hash, sourceKind, title, headingJSON, content string
			var pageNumber int
			var startSeconds float64
			if err := rows.Scan(&id, &nid, &wsID, &hash, &sourceKind, &title, &headingJSON, &pageNumber, &startSeconds, &content); err != nil {
				return err
			}
			out = append(out, pendingEmbeddingChunk{
				id:          id,
				noteID:      nid,
				workspaceID: wsID,
				sourceKind:  sourceKind,
				contentHash: hash,
				embedText:   formatChunkEmbedText(profile.DocumentPrefix, sourceKind, title, headingJSON, pageNumber, startSeconds, content),
			})
		}
		return rows.Err()
	})
	return out, err
}

// resolveScopeFilterForVectorCacheTx resolves exact in-scope note IDs and optional workspace ID
// for pre-filtered in-memory int8 vector scanning while honoring trash and highlight rules.
func resolveScopeFilterForVectorCacheTx(ctx context.Context, tx sqlite.DBTX, scope domain.RetrievalScope) (fullLibrary bool, allowedWorkspaceID string, allowedNoteIDs []string, err error) {
	effectiveMode := scope.Mode
	if effectiveMode == domain.ScopeHybrid {
		if len(scope.NoteIDs) > 0 {
			effectiveMode = domain.ScopeSelected
		} else if scope.WorkspaceID != "" {
			effectiveMode = domain.ScopeWhiteboard
		} else {
			effectiveMode = domain.ScopeLibrary
		}
	}

	switch effectiveMode {
	case domain.ScopeSelected:
		if len(scope.NoteIDs) == 0 {
			return false, "", nil, nil
		}
		placeholders := strings.Repeat("?,", len(scope.NoteIDs)-1) + "?"
		args := make([]any, 0, len(scope.NoteIDs)*2)
		for _, id := range scope.NoteIDs {
			args = append(args, id)
		}
		for _, id := range scope.NoteIDs {
			args = append(args, id)
		}
		rows, qErr := tx.QueryContext(ctx, `
			SELECT id FROM canvas_notes WHERE id IN (`+placeholders+`) AND deleted_at IS NULL
			UNION
			SELECT nh.highlight_note_id
			FROM note_highlights nh
			INNER JOIN canvas_notes hn ON hn.id = nh.highlight_note_id
			INNER JOIN canvas_notes sn ON sn.id = nh.source_note_id
			WHERE nh.source_note_id IN (`+placeholders+`) AND hn.deleted_at IS NULL AND sn.deleted_at IS NULL`, args...)
		if qErr != nil {
			return false, "", nil, qErr
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil && id != "" {
				allowedNoteIDs = append(allowedNoteIDs, id)
			}
		}
		return false, "", allowedNoteIDs, rows.Err()

	case domain.ScopeWhiteboard:
		rows, qErr := tx.QueryContext(ctx, `
			SELECT i.note_id FROM canvas_note_instances i
			INNER JOIN canvas_notes n ON n.id = i.note_id
			WHERE i.workspace_id = ? AND n.deleted_at IS NULL
			UNION
			SELECT nh.highlight_note_id FROM note_highlights nh
			INNER JOIN canvas_note_instances i ON i.note_id = nh.source_note_id
			INNER JOIN canvas_notes hn ON hn.id = nh.highlight_note_id
			INNER JOIN canvas_notes sn ON sn.id = nh.source_note_id
			WHERE i.workspace_id = ? AND hn.deleted_at IS NULL AND sn.deleted_at IS NULL`,
			scope.WorkspaceID, scope.WorkspaceID,
		)
		if qErr != nil {
			return false, "", nil, qErr
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil && id != "" {
				allowedNoteIDs = append(allowedNoteIDs, id)
			}
		}
		return false, scope.WorkspaceID, allowedNoteIDs, rows.Err()

	default:
		return true, "", nil, nil
	}
}

// queryKnowledgeSemanticTx performs scope-aware int8 coarse screening in RAM across all scopes
// (ScopeSelected, ScopeWhiteboard, ScopeLibrary, ScopeHybrid), then re-scores only the top
// candidates with exact float32 vectors and content_hash verification in SQLite.
func queryKnowledgeSemanticTx(
	ctx context.Context,
	tx sqlite.DBTX,
	vCache *quantizedVectorCache,
	req domain.RetrieveRequest,
	modelID string,
	queryVec []float32,
	limit int,
) ([]domain.EvidenceChunk, float64, float64, int, bool, error) {
	if len(queryVec) == 0 || modelID == "" {
		return nil, 0, 0, 0, false, nil
	}
	profile := domain.EmbeddingProfileForModel(modelID)
	scopeWhere, scopeArgs := buildScopeWhereClause(req.Scope)

	var candidateFilterSQL string
	args := make([]any, 0, 2+len(scopeArgs)+64)
	args = append(args, modelID, len(queryVec))
	args = append(args, scopeArgs...)

	usedCache := false
	cachedMedian := 0.0
	cachedSampleCount := 0

	if vCache != nil {
		fullLib, allowedWS, allowedNotes, scopeErr := resolveScopeFilterForVectorCacheTx(ctx, tx, req.Scope)
		if scopeErr == nil {
			preTopK := max(48, limit*3)
			if preIDs, med, cnt, ok := vCache.searchScope(ctx, tx, modelID, queryVec, fullLib, allowedWS, allowedNotes, profile.MinCosineFloor, preTopK); ok {
				usedCache = true
				cachedMedian = med
				cachedSampleCount = cnt
				if len(preIDs) == 0 {
					return nil, 0, cachedMedian, cachedSampleCount, true, nil
				}
				placeholders := strings.Repeat("?,", len(preIDs)-1) + "?"
				candidateFilterSQL = " AND c.id IN (" + placeholders + ")"
				for _, id := range preIDs {
					args = append(args, id)
				}
			}
		}
	}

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
			AND `+scopeWhere+candidateFilterSQL, args...)
	if err != nil {
		return nil, 0, 0, 0, usedCache, err
	}
	defer func() { _ = rows.Close() }()

	type vecHit struct {
		ev  domain.EvidenceChunk
		sim float64
	}
	var hits []vecHit
	var allSims []float64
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
			return nil, 0, 0, 0, usedCache, err
		}
		vec := domain.DecodeVectorLE(vecBlob)
		if len(vec) != len(queryVec) {
			continue
		}
		sim := domain.DotProduct(queryVec, vec)
		allSims = append(allSims, sim)
		if sim < profile.MinCosineFloor {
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
		return nil, 0, 0, 0, usedCache, err
	}

	sampleCount := len(allSims)
	medianSim := 0.0
	if len(allSims) > 0 {
		sort.Float64s(allSims)
		medianSim = allSims[len(allSims)/2]
	}
	if usedCache && cachedSampleCount > sampleCount {
		sampleCount = cachedSampleCount
		medianSim = cachedMedian
	}

	if len(hits) == 0 {
		return nil, 0, medianSim, sampleCount, usedCache, nil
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
	return out, topSim, medianSim, sampleCount, usedCache, nil
}
