package sqlite

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/howlil/notespace/apps/server/internal/infra/sqlite/migrations"
)

// CreateManualSnapshot creates a verified, independent, consistent SQLite
// recovery copy without modifying or reopening the canonical database for writes.
func CreateManualSnapshot(ctx context.Context, source string) (string, error) {
	absolute, err := filepath.Abs(source)
	if err != nil {
		return "", err
	}
	info, err := os.Lstat(absolute)
	if err != nil {
		return "", fmt.Errorf("open source library: %w", err)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("source library is not a regular SQLite file")
	}
	dir := absolute + ".backups"
	if err := ensureSnapshotDir(dir); err != nil {
		return "", err
	}

	db, err := sql.Open("sqlite", "file:"+EscapeURIPath(filepath.ToSlash(absolute))+"?mode=ro&_pragma=busy_timeout(5000)")
	if err != nil {
		return "", fmt.Errorf("open library read only: %w", err)
	}
	db.SetMaxOpenConns(1)
	if err := migrations.ValidateFull(ctx, db); err != nil {
		_ = db.Close()
		return "", fmt.Errorf("source library failed integrity validation: %w", err)
	}
	output, err := vacuumAndPublishSnapshot(ctx, db, absolute, dir, "manual")
	closeErr := db.Close()
	if err != nil {
		return "", err
	}
	if closeErr != nil {
		return "", fmt.Errorf("close read-only library: %w", closeErr)
	}
	return output, nil
}

func snapshotBeforeMigration(ctx context.Context, db *sql.DB, databasePath string) (string, error) {
	dir := databasePath + ".recovery"
	if err := ensureSnapshotDir(dir); err != nil {
		return "", err
	}
	final, err := vacuumAndPublishSnapshot(ctx, db, databasePath, dir, "pre-migration")
	if err != nil {
		return "", err
	}
	slog.Info("verified pre-migration recovery snapshot created", "path", final)
	return final, nil
}

func ensureSnapshotDir(dir string) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return fmt.Errorf("create snapshot directory: %w", err)
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("snapshot path is not a real directory: %s", dir)
	}
	return nil
}

func vacuumAndPublishSnapshot(ctx context.Context, db *sql.DB, sourceDBPath, dir, prefix string) (string, error) {
	var suffix [8]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return "", fmt.Errorf("create snapshot identifier: %w", err)
	}
	name := fmt.Sprintf("%s-%s-%s.db", prefix, time.Now().UTC().Format("20060102T150405.000000000Z"), hex.EncodeToString(suffix[:]))
	partial := filepath.Join(dir, "."+name+".partial")
	final := filepath.Join(dir, name)
	defer func() { _ = os.Remove(partial) }()

	if _, err := db.ExecContext(ctx, `VACUUM INTO ?`, partial); err != nil {
		return "", fmt.Errorf("create SQLite snapshot: %w", err)
	}
	if err := os.Chmod(partial, 0600); err != nil {
		return "", fmt.Errorf("protect snapshot permissions: %w", err)
	}

	snapshot, err := sql.Open("sqlite", "file:"+EscapeURIPath(filepath.ToSlash(partial))+"?mode=ro&_pragma=foreign_keys(1)")
	if err != nil {
		return "", err
	}
	snapshot.SetMaxOpenConns(1)
	validationErr := migrations.ValidateFull(ctx, snapshot)
	var blobSHAs []string
	var blobQueryErr error
	if validationErr == nil {
		blobSHAs, blobQueryErr = collectSnapshotExternalBlobs(ctx, snapshot)
	}
	closeErr := snapshot.Close()
	if validationErr != nil {
		return "", fmt.Errorf("validate snapshot: %w", validationErr)
	}
	if blobQueryErr != nil {
		return "", fmt.Errorf("inspect snapshot external blobs: %w", blobQueryErr)
	}
	if closeErr != nil {
		return "", fmt.Errorf("close snapshot: %w", closeErr)
	}

	if err := snapshotExternalAssetBlobs(sourceDBPath+".assets", final+".assets", blobSHAs); err != nil {
		return "", fmt.Errorf("copy snapshot media assets: %w", err)
	}

	file, err := os.OpenFile(partial, os.O_RDWR, 0)
	if err != nil {
		return "", err
	}
	syncErr := file.Sync()
	closeErr = file.Close()
	if syncErr != nil {
		return "", fmt.Errorf("sync snapshot: %w", syncErr)
	}
	if closeErr != nil {
		return "", closeErr
	}
	if err := os.Rename(partial, final); err != nil {
		return "", fmt.Errorf("publish snapshot: %w", err)
	}
	if runtime.GOOS != "windows" {
		folder, err := os.Open(dir)
		if err != nil {
			return "", err
		}
		syncErr = folder.Sync()
		closeErr = folder.Close()
		if syncErr != nil {
			return "", fmt.Errorf("sync snapshot directory (snapshot is at %s): %w", final, syncErr)
		}
		if closeErr != nil {
			return "", closeErr
		}
	}
	return final, nil
}

func collectSnapshotExternalBlobs(ctx context.Context, db *sql.DB) ([]string, error) {
	var hasCol int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM pragma_table_info('workspace_assets') WHERE name='blob_sha256'`).Scan(&hasCol); err != nil {
		return nil, err
	}
	if hasCol == 0 {
		return nil, nil
	}
	rows, err := db.QueryContext(ctx, `SELECT DISTINCT blob_sha256 FROM workspace_assets WHERE blob_sha256 != ''`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var sha string
		if err := rows.Scan(&sha); err != nil {
			return nil, err
		}
		if len(sha) == 64 {
			out = append(out, sha)
		}
	}
	return out, rows.Err()
}

func snapshotExternalAssetBlobs(srcDir, dstDir string, shas []string) error {
	if len(shas) == 0 {
		return nil
	}
	if _, err := os.Stat(srcDir); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	partialDir := dstDir + ".partial"
	_ = os.RemoveAll(partialDir)
	if err := os.MkdirAll(partialDir, 0700); err != nil {
		return err
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.RemoveAll(partialDir)
		}
	}()
	for _, sha := range shas {
		srcPath := filepath.Join(srcDir, sha)
		dstPath := filepath.Join(partialDir, sha)
		if _, err := os.Stat(srcPath); errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err := os.Link(srcPath, dstPath); err != nil {
			if copyErr := copySnapshotBlobFile(srcPath, dstPath); copyErr != nil {
				return copyErr
			}
		}
	}
	if err := os.Rename(partialDir, dstDir); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func copySnapshotBlobFile(srcPath, dstPath string) error {
	in, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(dstPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}
