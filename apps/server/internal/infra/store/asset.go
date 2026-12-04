package store

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

type bytesReadSeekCloser struct {
	*bytes.Reader
}

func (bytesReadSeekCloser) Close() error { return nil }

func (s *Store) ensureAssetDir() error {
	if s.assetDir == "" {
		return errors.New("asset directory is not configured")
	}
	if err := os.MkdirAll(s.assetDir, 0700); err != nil {
		return err
	}
	info, err := os.Lstat(s.assetDir)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("asset path is not a real directory: %s", s.assetDir)
	}
	return nil
}

func (s *Store) assetBlobPath(sha string) (string, error) {
	if len(sha) != 64 {
		return "", domain.ErrAssetInvalid
	}
	for _, c := range sha {
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return "", domain.ErrAssetInvalid
		}
	}
	return filepath.Join(s.assetDir, sha), nil
}

func (s *Store) writeExternalAssetBytes(data []byte) (string, int64, error) {
	if err := s.ensureAssetDir(); err != nil {
		return "", 0, err
	}
	sum := sha256.Sum256(data)
	sha := hex.EncodeToString(sum[:])
	target, err := s.assetBlobPath(sha)
	if err != nil {
		return "", 0, err
	}
	if _, err := os.Stat(target); err == nil {
		return sha, int64(len(data)), nil
	}
	var suffix [8]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return "", 0, err
	}
	tmp := filepath.Join(s.assetDir, "."+sha+"."+hex.EncodeToString(suffix[:])+".tmp")
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", 0, err
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmp)
		}
	}()
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return "", 0, err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return "", 0, err
	}
	if err := f.Close(); err != nil {
		return "", 0, err
	}
	if err := os.Rename(tmp, target); err != nil {
		if _, statErr := os.Stat(target); statErr == nil {
			cleanup = false
			_ = os.Remove(tmp)
			return sha, int64(len(data)), nil
		}
		return "", 0, err
	}
	cleanup = false
	return sha, int64(len(data)), nil
}

func (s *Store) streamAssetToTempOrMem(r io.Reader) (sha string, size int64, sample []byte, inlineData []byte, tmpPath string, err error) {
	if err := s.ensureAssetDir(); err != nil {
		return "", 0, nil, nil, "", err
	}
	var suffix [8]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return "", 0, nil, nil, "", err
	}
	tmp := filepath.Join(s.assetDir, ".upload-"+hex.EncodeToString(suffix[:])+".tmp")
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", 0, nil, nil, "", err
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmp)
		}
	}()

	hasher := sha256.New()
	var head bytes.Buffer
	var inlineBuf bytes.Buffer
	const inlineCap = 256 * 1024

	buf := make([]byte, 32*1024)
	for {
		n, readErr := r.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			if head.Len() < 512 {
				take := 512 - head.Len()
				if take > len(chunk) {
					take = len(chunk)
				}
				head.Write(chunk[:take])
			}
			if size+int64(n) <= inlineCap {
				inlineBuf.Write(chunk)
			}
			if _, wErr := f.Write(chunk); wErr != nil {
				_ = f.Close()
				return "", 0, nil, nil, "", wErr
			}
			_, _ = hasher.Write(chunk)
			size += int64(n)
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_ = f.Close()
			return "", 0, nil, nil, "", readErr
		}
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return "", 0, nil, nil, "", err
	}
	if err := f.Close(); err != nil {
		return "", 0, nil, nil, "", err
	}
	sha = hex.EncodeToString(hasher.Sum(nil))
	cleanup = false
	if size <= inlineCap {
		return sha, size, head.Bytes(), inlineBuf.Bytes(), tmp, nil
	}
	return sha, size, head.Bytes(), nil, tmp, nil
}

func (s *Store) commitStreamedBlob(sha string, tmpPath string) error {
	target, err := s.assetBlobPath(sha)
	if err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if _, err := os.Stat(target); err == nil {
		_ = os.Remove(tmpPath)
		return nil
	}
	if err := os.Rename(tmpPath, target); err != nil {
		if _, statErr := os.Stat(target); statErr == nil {
			_ = os.Remove(tmpPath)
			return nil
		}
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

func (s *Store) hydrateAssetData(value domain.StoredAsset) (domain.StoredAsset, error) {
	if len(value.Data) > 0 || value.BlobSHA256 == "" {
		return value, nil
	}
	p, err := s.assetBlobPath(value.BlobSHA256)
	if err != nil {
		return domain.StoredAsset{}, err
	}
	data, err := os.ReadFile(p)
	if err != nil {
		return domain.StoredAsset{}, err
	}
	value.Data = data
	if value.ByteSize == 0 {
		value.ByteSize = int64(len(data))
	}
	return value, nil
}

func (s *Store) prepareAssetRowForStore(value domain.StoredAsset) (data []byte, sha string, size int64, err error) {
	size = int64(len(value.Data))
	if domain.ShouldExternalizeAsset(value.MimeType, size) {
		sha, size, err = s.writeExternalAssetBytes(value.Data)
		if err != nil {
			return nil, "", 0, err
		}
		return []byte{}, sha, size, nil
	}
	return value.Data, "", size, nil
}

// PutAsset atomically verifies workspace existence, tombstone state, and
// asset persistence inside a single write transaction (eliminating TOCTOU).
func (s *Store) PutAsset(ctx context.Context, value domain.StoredAsset) (domain.StoredAsset, error) {
	normalized, err := domain.NormalizeStoredAsset(value)
	if err != nil {
		return domain.StoredAsset{}, err
	}
	value = normalized
	if value.CreatedAt == "" {
		value.CreatedAt = sqlite.NowUTC()
	}
	rowData, sha, size, err := s.prepareAssetRowForStore(value)
	if err != nil {
		return domain.StoredAsset{}, err
	}
	value.BlobSHA256 = sha
	value.ByteSize = size
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		var wsExists, referenced, tombstoned int
		if err := tx.QueryRowContext(ctx, `SELECT
EXISTS(SELECT 1 FROM projects WHERE id=?),
EXISTS(SELECT 1 FROM workspace_asset_references WHERE workspace_id=? AND asset_id=?),
EXISTS(SELECT 1 FROM workspace_asset_tombstones WHERE workspace_id=? AND id=?)`,
			value.WorkspaceID, value.WorkspaceID, value.ID, value.WorkspaceID, value.ID,
		).Scan(&wsExists, &referenced, &tombstoned); err != nil {
			return err
		}
		if wsExists == 0 {
			return domain.ErrWorkspaceNotFound
		}
		if tombstoned != 0 {
			if strings.HasPrefix(value.ID, domain.ReusableIconAssetPrefix) {
				if _, err := tx.ExecContext(ctx, `DELETE FROM workspace_asset_tombstones WHERE workspace_id=? AND id=?`, value.WorkspaceID, value.ID); err != nil {
					return err
				}
			} else {
				return domain.ErrAssetNotFound
			}
		}
		staged := 1
		if referenced != 0 {
			staged = 0
		}
		return tx.QueryRowContext(ctx, `INSERT INTO workspace_assets(workspace_id,id,mime_type,data,blob_sha256,byte_size,created_at,staged)
VALUES (?,?,?,?,?,?,?,?)
ON CONFLICT(workspace_id,id) DO UPDATE SET
  mime_type=excluded.mime_type,
  data=excluded.data,
  blob_sha256=excluded.blob_sha256,
  byte_size=excluded.byte_size,
  staged=excluded.staged
RETURNING created_at`,
			value.WorkspaceID, value.ID, value.MimeType, rowData, sha, size, value.CreatedAt, staged,
		).Scan(&value.CreatedAt)
	})
	if err != nil {
		return domain.StoredAsset{}, err
	}
	return value, nil
}

// PutAssetStream streams an asset payload directly to managed disk storage when
// externalized, avoiding buffering large media payloads in memory.
func (s *Store) PutAssetStream(ctx context.Context, workspaceID, assetID, mimeType string, body io.Reader) (domain.StoredAsset, error) {
	sha, size, sample, inlineData, tmpPath, err := s.streamAssetToTempOrMem(body)
	if err != nil {
		return domain.StoredAsset{}, err
	}
	normalizedMime, err := domain.ValidateAssetHeader(assetID, workspaceID, mimeType, sample, size)
	if err != nil {
		_ = os.Remove(tmpPath)
		return domain.StoredAsset{}, err
	}
	externalize := domain.ShouldExternalizeAsset(normalizedMime, size)
	var rowData []byte
	var storedSHA string
	if externalize {
		if err := s.commitStreamedBlob(sha, tmpPath); err != nil {
			return domain.StoredAsset{}, err
		}
		rowData = []byte{}
		storedSHA = sha
	} else {
		_ = os.Remove(tmpPath)
		rowData = inlineData
	}

	out := domain.StoredAsset{
		ID:          strings.TrimSpace(assetID),
		WorkspaceID: strings.TrimSpace(workspaceID),
		MimeType:    normalizedMime,
		BlobSHA256:  storedSHA,
		ByteSize:    size,
		CreatedAt:   sqlite.NowUTC(),
	}
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		var wsExists, referenced, tombstoned int
		if err := tx.QueryRowContext(ctx, `SELECT
EXISTS(SELECT 1 FROM projects WHERE id=?),
EXISTS(SELECT 1 FROM workspace_asset_references WHERE workspace_id=? AND asset_id=?),
EXISTS(SELECT 1 FROM workspace_asset_tombstones WHERE workspace_id=? AND id=?)`,
			out.WorkspaceID, out.WorkspaceID, out.ID, out.WorkspaceID, out.ID,
		).Scan(&wsExists, &referenced, &tombstoned); err != nil {
			return err
		}
		if wsExists == 0 {
			return domain.ErrWorkspaceNotFound
		}
		if tombstoned != 0 {
			if strings.HasPrefix(out.ID, domain.ReusableIconAssetPrefix) {
				if _, err := tx.ExecContext(ctx, `DELETE FROM workspace_asset_tombstones WHERE workspace_id=? AND id=?`, out.WorkspaceID, out.ID); err != nil {
					return err
				}
			} else {
				return domain.ErrAssetNotFound
			}
		}
		staged := 1
		if referenced != 0 {
			staged = 0
		}
		return tx.QueryRowContext(ctx, `INSERT INTO workspace_assets(workspace_id,id,mime_type,data,blob_sha256,byte_size,created_at,staged)
VALUES (?,?,?,?,?,?,?,?)
ON CONFLICT(workspace_id,id) DO UPDATE SET
  mime_type=excluded.mime_type,
  data=excluded.data,
  blob_sha256=excluded.blob_sha256,
  byte_size=excluded.byte_size,
  staged=excluded.staged
RETURNING created_at`,
			out.WorkspaceID, out.ID, out.MimeType, rowData, storedSHA, size, out.CreatedAt, staged,
		).Scan(&out.CreatedAt)
	})
	if err != nil {
		return domain.StoredAsset{}, err
	}
	return out, nil
}

// PutNoteAsset atomically validates a live Note, resolves a surviving workspace
// for asset ownership (preferring the Note's earliest live placement), and stores
// the asset with staged=0 inside a single write transaction.
func (s *Store) PutNoteAsset(ctx context.Context, noteID string, value domain.StoredAsset) (domain.StoredAsset, error) {
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) {
		return domain.StoredAsset{}, domain.ErrNoteInvalid
	}
	var out domain.StoredAsset
	err := s.db.WithTx(ctx, func(tx *sql.Tx) error {
		workspaceID, err := resolveNoteAssetWorkspaceTx(ctx, tx, noteID)
		if err != nil {
			return err
		}
		value.WorkspaceID = workspaceID
		normalized, err := domain.NormalizeStoredAsset(value)
		if err != nil {
			return err
		}
		value = normalized
		if value.CreatedAt == "" {
			value.CreatedAt = sqlite.NowUTC()
		}
		rowData, sha, size, err := s.prepareAssetRowForStore(value)
		if err != nil {
			return err
		}
		value.BlobSHA256 = sha
		value.ByteSize = size

		if err := clearReusableIconTombstoneOrFailTx(ctx, tx, value.WorkspaceID, value.ID); err != nil {
			return err
		}

		if err := tx.QueryRowContext(ctx, `INSERT INTO workspace_assets(workspace_id,id,mime_type,data,blob_sha256,byte_size,created_at,staged)
VALUES (?,?,?,?,?,?,?,0)
ON CONFLICT(workspace_id,id) DO UPDATE SET
  mime_type=excluded.mime_type,
  data=excluded.data,
  blob_sha256=excluded.blob_sha256,
  byte_size=excluded.byte_size,
  staged=0
RETURNING created_at`,
			value.WorkspaceID, value.ID, value.MimeType, rowData, sha, size, value.CreatedAt,
		).Scan(&value.CreatedAt); err != nil {
			return err
		}
		out = value
		return nil
	})
	if err != nil {
		return domain.StoredAsset{}, err
	}
	return out, nil
}

// PutNoteAssetStream streams a note media asset to managed disk storage.
func (s *Store) PutNoteAssetStream(ctx context.Context, noteID, assetID, mimeType string, body io.Reader) (domain.StoredAsset, error) {
	if !domain.ValidID(noteID, domain.MaxNoteIDLength) {
		return domain.StoredAsset{}, domain.ErrNoteInvalid
	}
	sha, size, sample, inlineData, tmpPath, err := s.streamAssetToTempOrMem(body)
	if err != nil {
		return domain.StoredAsset{}, err
	}
	normalizedMime, err := domain.ValidateAssetHeader(assetID, "placeholder", mimeType, sample, size)
	if err != nil {
		_ = os.Remove(tmpPath)
		return domain.StoredAsset{}, err
	}
	externalize := domain.ShouldExternalizeAsset(normalizedMime, size)
	var rowData []byte
	var storedSHA string
	if externalize {
		if err := s.commitStreamedBlob(sha, tmpPath); err != nil {
			return domain.StoredAsset{}, err
		}
		rowData = []byte{}
		storedSHA = sha
	} else {
		_ = os.Remove(tmpPath)
		rowData = inlineData
	}

	var out domain.StoredAsset
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		workspaceID, err := resolveNoteAssetWorkspaceTx(ctx, tx, noteID)
		if err != nil {
			return err
		}
		if err := clearReusableIconTombstoneOrFailTx(ctx, tx, workspaceID, strings.TrimSpace(assetID)); err != nil {
			return err
		}
		candidate := domain.StoredAsset{
			ID:          strings.TrimSpace(assetID),
			WorkspaceID: workspaceID,
			MimeType:    normalizedMime,
			BlobSHA256:  storedSHA,
			ByteSize:    size,
			CreatedAt:   sqlite.NowUTC(),
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO workspace_assets(workspace_id,id,mime_type,data,blob_sha256,byte_size,created_at,staged)
VALUES (?,?,?,?,?,?,?,0)
ON CONFLICT(workspace_id,id) DO UPDATE SET
  mime_type=excluded.mime_type,
  data=excluded.data,
  blob_sha256=excluded.blob_sha256,
  byte_size=excluded.byte_size,
  staged=0
RETURNING created_at`,
			candidate.WorkspaceID, candidate.ID, candidate.MimeType, rowData, storedSHA, size, candidate.CreatedAt,
		).Scan(&candidate.CreatedAt); err != nil {
			return err
		}
		out = candidate
		return nil
	})
	if err != nil {
		return domain.StoredAsset{}, err
	}
	return out, nil
}

func resolveNoteAssetWorkspaceTx(ctx context.Context, tx *sql.Tx, noteID string) (string, error) {
	var deletedAt sql.NullString
	err := tx.QueryRowContext(ctx, `SELECT deleted_at FROM canvas_notes WHERE id=?`, noteID).Scan(&deletedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return "", domain.ErrNoteNotFound
	}
	if err != nil {
		return "", err
	}
	if deletedAt.Valid && deletedAt.String != "" {
		return "", domain.ErrNoteTrashed
	}

	var workspaceID string
	err = tx.QueryRowContext(ctx, `
		SELECT i.workspace_id
		FROM canvas_note_instances i
		INNER JOIN projects p ON p.id = i.workspace_id
		WHERE i.note_id = ?
		ORDER BY i.created_at ASC LIMIT 1`,
		noteID,
	).Scan(&workspaceID)
	if errors.Is(err, sql.ErrNoRows) {
		err = tx.QueryRowContext(ctx, `SELECT id FROM projects ORDER BY created_at ASC, id ASC LIMIT 1`).Scan(&workspaceID)
	}
	if errors.Is(err, sql.ErrNoRows) {
		now := sqlite.NowUTC()
		created := domain.Workspace{
			WorkspaceSummary: domain.WorkspaceSummary{
				ID:        rand.Text(),
				ParentID:  nil,
				Title:     "General",
				CreatedAt: now,
				UpdatedAt: now,
				Version:   1,
			},
			Canvas:        domain.CanvasSnapshot{Format: "excalidraw", Version: 1, Data: json.RawMessage(`{"elements":[],"appState":{},"files":{}}`)},
			CanvasVersion: 1,
		}
		if insErr := insertWorkspaceTx(ctx, tx, created, 0); insErr != nil {
			return "", insErr
		}
		return created.ID, nil
	}
	return workspaceID, err
}

func clearReusableIconTombstoneOrFailTx(ctx context.Context, tx *sql.Tx, workspaceID, assetID string) error {
	var tombstoned int
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM workspace_asset_tombstones WHERE workspace_id=? AND id=?)`, workspaceID, assetID).Scan(&tombstoned); err != nil {
		return err
	}
	if tombstoned == 0 {
		return nil
	}
	if strings.HasPrefix(assetID, domain.ReusableIconAssetPrefix) {
		_, err := tx.ExecContext(ctx, `DELETE FROM workspace_asset_tombstones WHERE workspace_id=? AND id=?`, workspaceID, assetID)
		return err
	}
	return domain.ErrAssetNotFound
}

// GetAsset executes primary lookup and canonical Note asset survival fallback
// inside one consistent WAL read transaction, hydrating disk-backed blobs when needed.
func (s *Store) GetAsset(ctx context.Context, workspaceID, id string) (domain.StoredAsset, error) {
	workspaceID = strings.TrimSpace(workspaceID)
	id = strings.TrimSpace(id)
	if workspaceID == "" || id == "" {
		return domain.StoredAsset{}, domain.ErrAssetInvalid
	}
	var out domain.StoredAsset
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		stored, err := s.lookupAssetTx(ctx, tx, workspaceID, id)
		if err != nil {
			return err
		}
		out = stored
		return nil
	})
	if err != nil {
		return domain.StoredAsset{}, err
	}
	return s.hydrateAssetData(out)
}

// OpenAsset returns a seekable stream for HTTP 206 Range serving without loading
// large disk-backed media blobs into memory.
func (s *Store) OpenAsset(ctx context.Context, workspaceID, id string) (domain.AssetStream, error) {
	workspaceID = strings.TrimSpace(workspaceID)
	id = strings.TrimSpace(id)
	if workspaceID == "" || id == "" {
		return domain.AssetStream{}, domain.ErrAssetInvalid
	}
	var out domain.StoredAsset
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		stored, err := s.lookupAssetTx(ctx, tx, workspaceID, id)
		if err != nil {
			return err
		}
		out = stored
		return nil
	})
	if err != nil {
		return domain.AssetStream{}, err
	}
	if len(out.Data) == 0 && out.BlobSHA256 != "" {
		p, err := s.assetBlobPath(out.BlobSHA256)
		if err != nil {
			return domain.AssetStream{}, err
		}
		f, err := os.Open(p)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return domain.AssetStream{}, domain.ErrAssetNotFound
			}
			return domain.AssetStream{}, err
		}
		info, err := f.Stat()
		if err != nil {
			_ = f.Close()
			return domain.AssetStream{}, err
		}
		return domain.AssetStream{
			ID:          out.ID,
			WorkspaceID: out.WorkspaceID,
			MimeType:    out.MimeType,
			CreatedAt:   out.CreatedAt,
			Size:        info.Size(),
			Reader:      f,
		}, nil
	}
	return domain.AssetStream{
		ID:          out.ID,
		WorkspaceID: out.WorkspaceID,
		MimeType:    out.MimeType,
		CreatedAt:   out.CreatedAt,
		Size:        int64(len(out.Data)),
		Reader:      bytesReadSeekCloser{bytes.NewReader(out.Data)},
	}, nil
}

func (s *Store) lookupAssetTx(ctx context.Context, tx *sql.Tx, workspaceID, id string) (domain.StoredAsset, error) {
	stored, err := getAssetTx(ctx, tx, workspaceID, id)
	if !errors.Is(err, domain.ErrAssetNotFound) {
		return stored, err
	}
	referenced, refErr := noteReferencesAssetTx(ctx, tx, id)
	if refErr != nil || !referenced {
		return domain.StoredAsset{}, domain.ErrAssetNotFound
	}
	if rehomed, findErr := getAssetByIDTx(ctx, tx, id); findErr == nil {
		rehomed.WorkspaceID = workspaceID
		return rehomed, nil
	}
	if trashed, trashErr := readTrashTx(ctx, tx, workspaceID); trashErr == nil {
		for _, candidate := range trashed.Payload.Assets {
			if candidate.ID == id {
				return candidate, nil
			}
		}
	}
	return domain.StoredAsset{}, domain.ErrAssetNotFound
}

func getAssetTx(ctx context.Context, db sqlite.DBTX, workspaceID, id string) (domain.StoredAsset, error) {
	var value domain.StoredAsset
	err := db.QueryRowContext(ctx, `SELECT id,workspace_id,mime_type,data,blob_sha256,byte_size,created_at FROM workspace_assets WHERE workspace_id=? AND id=?`, workspaceID, id).
		Scan(&value.ID, &value.WorkspaceID, &value.MimeType, &value.Data, &value.BlobSHA256, &value.ByteSize, &value.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return value, domain.ErrAssetNotFound
	}
	return value, err
}

func getAssetByIDTx(ctx context.Context, db sqlite.DBTX, id string) (domain.StoredAsset, error) {
	var value domain.StoredAsset
	err := db.QueryRowContext(ctx, `SELECT id,workspace_id,mime_type,data,blob_sha256,byte_size,created_at FROM workspace_assets WHERE id=? ORDER BY staged ASC, created_at ASC LIMIT 1`, id).
		Scan(&value.ID, &value.WorkspaceID, &value.MimeType, &value.Data, &value.BlobSHA256, &value.ByteSize, &value.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return value, domain.ErrAssetNotFound
	}
	return value, err
}

// noteAssetRef matches a Note's Markdown asset destination across all valid terminators.
const noteAssetRefExpr = `(
  instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/'||?||')') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/'||?||' ') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/'||?||'#') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/'||?||'?') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/'||?||'"') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/'||?||'''') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/'||?||']') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/'||?||char(10)) > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/'||?||char(13)) > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/'||?||char(9)) > 0
)`

func noteAssetRefArgs(assetID string) []any {
	return []any{assetID, assetID, assetID, assetID, assetID, assetID, assetID, assetID, assetID, assetID}
}

func noteReferencesAssetTx(ctx context.Context, db sqlite.DBTX, assetID string) (bool, error) {
	var referenced int
	args := make([]any, 0, 23)
	args = append(args, noteAssetRefArgs(assetID)...)
	args = append(args, noteAssetRefArgs(assetID)...)
	args = append(args, assetID, assetID, assetID)
	err := db.QueryRowContext(ctx,
		`SELECT EXISTS(
			SELECT 1 FROM canvas_notes n WHERE `+noteAssetRefExpr+`
			UNION ALL
			SELECT 1 FROM note_revisions n WHERE `+noteAssetRefExpr+`
			UNION ALL
			SELECT 1 FROM note_highlights nh
			WHERE instr(nh.crop_asset_src || ' ', '/assets/'||?||' ') > 0
			   OR instr(nh.crop_asset_src || ' ', '/assets/'||?||'?') > 0
			   OR instr(nh.crop_asset_src || ' ', '/assets/'||?||'#') > 0
		)`,
		args...,
	).Scan(&referenced)
	return referenced != 0, err
}

// rehomeNoteAssetsFromTrashTx copies assets that live Notes still reference into
// a surviving workspace when a trashed workspace is permanently deleted.
func rehomeNoteAssetsFromTrashTx(ctx context.Context, tx sqlite.DBTX, assets []domain.StoredAsset) error {
	byID := make(map[string]domain.StoredAsset, len(assets))
	for _, stored := range assets {
		if stored.ID != "" && (len(stored.Data) > 0 || stored.BlobSHA256 != "") {
			byID[stored.ID] = stored
		}
	}
	targets := make(map[string]string, len(byID))
	for assetID := range byID {
		rows, err := tx.QueryContext(ctx, `
			SELECT COALESCE(
				(SELECT i.workspace_id
				 FROM canvas_note_instances i
				 INNER JOIN projects p ON p.id = i.workspace_id
				 WHERE i.note_id = n.id
				 ORDER BY i.created_at ASC LIMIT 1),
				''
			)
			FROM canvas_notes n
			WHERE `+noteAssetRefExpr, noteAssetRefArgs(assetID)...)
		if err != nil {
			return err
		}
		referenced := false
		for rows.Next() {
			var targetWS string
			if err := rows.Scan(&targetWS); err != nil {
				_ = rows.Close()
				return err
			}
			referenced = true
			if targets[assetID] == "" {
				targets[assetID] = targetWS
			}
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if !referenced {
			var cropOrRevRef int
			args := append(noteAssetRefArgs(assetID), assetID, assetID, assetID)
			if err := tx.QueryRowContext(ctx,
				`SELECT EXISTS(
					SELECT 1 FROM note_revisions n WHERE `+noteAssetRefExpr+`
					UNION ALL
					SELECT 1 FROM note_highlights nh
					WHERE instr(nh.crop_asset_src || ' ', '/assets/'||?||' ') > 0
					   OR instr(nh.crop_asset_src || ' ', '/assets/'||?||'?') > 0
					   OR instr(nh.crop_asset_src || ' ', '/assets/'||?||'#') > 0
				)`,
				args...,
			).Scan(&cropOrRevRef); err != nil {
				return err
			}
			if cropOrRevRef != 0 {
				referenced = true
			}
		}
		if !referenced {
			delete(targets, assetID)
		}
	}
	if len(targets) == 0 {
		return nil
	}

	var fallbackWorkspaceID string
	_ = tx.QueryRowContext(ctx, `SELECT id FROM projects ORDER BY created_at ASC, id ASC LIMIT 1`).Scan(&fallbackWorkspaceID)

	for assetID, targetWS := range targets {
		if targetWS == "" {
			targetWS = fallbackWorkspaceID
		}
		if targetWS == "" {
			continue
		}
		stored := byID[assetID]
		createdAt := stored.CreatedAt
		if createdAt == "" {
			createdAt = sqlite.NowUTC()
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO workspace_assets(workspace_id,id,mime_type,data,blob_sha256,byte_size,created_at,staged) VALUES (?,?,?,?,?,?,?,0) ON CONFLICT(workspace_id,id) DO NOTHING`,
			targetWS, stored.ID, stored.MimeType, stored.Data, stored.BlobSHA256, stored.ByteSize, createdAt,
		); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) restoreAssetsTx(ctx context.Context, tx sqlite.DBTX, workspaceID string, assets []domain.StoredAsset) error {
	for _, value := range assets {
		normalized, err := domain.NormalizeStoredAsset(domain.StoredAsset{
			ID:          value.ID,
			WorkspaceID: workspaceID,
			MimeType:    value.MimeType,
			Data:        value.Data,
			BlobSHA256:  value.BlobSHA256,
			ByteSize:    value.ByteSize,
			CreatedAt:   value.CreatedAt,
		})
		if err != nil {
			return err
		}
		if normalized.CreatedAt == "" {
			normalized.CreatedAt = sqlite.NowUTC()
		}
		var rowData []byte
		var sha string
		var size int64
		if len(normalized.Data) == 0 && domain.IsValidSHA256Hex(normalized.BlobSHA256) {
			p, err := s.assetBlobPath(normalized.BlobSHA256)
			if err != nil {
				return err
			}
			info, err := os.Stat(p)
			if err != nil {
				return domain.ErrBackupInvalid
			}
			rowData = []byte{}
			sha = normalized.BlobSHA256
			size = info.Size()
		} else {
			var prepErr error
			rowData, sha, size, prepErr = s.prepareAssetRowForStore(normalized)
			if prepErr != nil {
				return prepErr
			}
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO workspace_assets(workspace_id,id,mime_type,data,blob_sha256,byte_size,created_at,staged) VALUES (?,?,?,?,?,?,?,0)`,
			normalized.WorkspaceID, normalized.ID, normalized.MimeType, rowData, sha, size, normalized.CreatedAt,
		); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) openAssetBlobForBackup(asset domain.StoredAsset) (io.ReadCloser, int64, string, error) {
	if len(asset.Data) > 0 {
		sum := sha256.Sum256(asset.Data)
		return io.NopCloser(bytes.NewReader(asset.Data)), int64(len(asset.Data)), hex.EncodeToString(sum[:]), nil
	}
	if !domain.IsValidSHA256Hex(asset.BlobSHA256) {
		return nil, 0, "", domain.ErrAssetNotFound
	}
	p, err := s.assetBlobPath(asset.BlobSHA256)
	if err != nil {
		return nil, 0, "", err
	}
	f, err := os.Open(p)
	if err != nil {
		return nil, 0, "", err
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, 0, "", err
	}
	return f, info.Size(), asset.BlobSHA256, nil
}

func (s *Store) streamRestoreBlobToAssetDir(sha string, r io.Reader, size int64) ([]byte, error) {
	if size <= domain.ExternalizeAssetThresholdBytes {
		return io.ReadAll(io.LimitReader(r, size+1))
	}
	if err := s.ensureAssetDir(); err != nil {
		return nil, err
	}
	target, err := s.assetBlobPath(sha)
	if err != nil {
		return nil, err
	}
	if info, statErr := os.Stat(target); statErr == nil && info.Size() == size {
		_, err = io.Copy(io.Discard, r)
		return nil, err
	}
	var suffix [8]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return nil, err
	}
	tmp := filepath.Join(s.assetDir, ".restore-"+sha[:16]+"-"+hex.EncodeToString(suffix[:])+".tmp")
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return nil, err
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmp)
		}
	}()
	if _, err := io.Copy(f, r); err != nil {
		_ = f.Close()
		return nil, err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return nil, err
	}
	if err := f.Close(); err != nil {
		return nil, err
	}
	if err := os.Rename(tmp, target); err != nil {
		if _, statErr := os.Stat(target); statErr == nil {
			cleanup = false
			_ = os.Remove(tmp)
			return nil, nil
		}
		return nil, err
	}
	cleanup = false
	return nil, nil
}

// GCUnreferencedAssetBlobs removes managed disk blobs that are no longer
// referenced by any live workspace asset row or workspace Trash envelope.
func (s *Store) GCUnreferencedAssetBlobs(ctx context.Context) error {
	if s.assetDir == "" {
		return nil
	}
	if _, err := os.Stat(s.assetDir); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err := s.ensureAssetDir(); err != nil {
		return err
	}
	referenced := map[string]bool{}
	err := s.db.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT DISTINCT blob_sha256 FROM workspace_assets WHERE blob_sha256 != ''`)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var sha string
			if err := rows.Scan(&sha); err != nil {
				return err
			}
			referenced[sha] = true
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
		trashRecords, err := listTrashRecordsTx(ctx, tx)
		if err != nil {
			return err
		}
		for _, rec := range trashRecords {
			for _, a := range rec.Payload.Assets {
				if domain.IsValidSHA256Hex(a.BlobSHA256) {
					referenced[a.BlobSHA256] = true
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	entries, err := os.ReadDir(s.assetDir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || strings.HasPrefix(name, ".") || len(name) != 64 {
			continue
		}
		if !referenced[name] {
			_ = os.Remove(filepath.Join(s.assetDir, name))
		}
	}
	return nil
}
