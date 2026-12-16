package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/infra/sqlite"
)

const mapCanvasSingletonID = "default"

func emptyMapCanvasSnapshot() domain.CanvasSnapshot {
	return domain.CanvasSnapshot{
		Format:  "excalidraw",
		Version: 1,
		Data:    json.RawMessage(`{"elements":[],"appState":{},"files":{}}`),
	}
}

// GetMapCanvasState reads the persisted singleton Map canvas state, returning
// an empty version-1 Excalidraw snapshot when the Map has not been saved yet.
func (s *Store) GetMapCanvasState(ctx context.Context) (domain.CanvasState, error) {
	state, err := canvasStateFromRow(s.db.ReadPool().QueryRowContext(
		ctx,
		`SELECT canvas_state,version,updated_at FROM map_canvas WHERE id=?`,
		mapCanvasSingletonID,
	))
	if errors.Is(err, domain.ErrWorkspaceNotFound) {
		return domain.CanvasState{
			Canvas:    emptyMapCanvasSnapshot(),
			Version:   1,
			UpdatedAt: "",
		}, nil
	}
	return state, err
}

// UpdateMapCanvas validates the Excalidraw scene once and atomically persists
// the singleton Map canvas with optimistic concurrency versioning.
func (s *Store) UpdateMapCanvas(ctx context.Context, update domain.CanvasUpdate) (domain.CanvasState, error) {
	if update.Version < 1 {
		return domain.CanvasState{}, domain.ErrWorkspaceInvalid
	}
	scene, err := domain.ParseScene(update.Canvas)
	if err != nil {
		return domain.CanvasState{}, domain.ErrWorkspaceInvalid
	}
	encoded, err := json.Marshal(scene.Snapshot())
	if err != nil {
		return domain.CanvasState{}, err
	}

	var out domain.CanvasState
	err = s.db.WithTx(ctx, func(tx *sql.Tx) error {
		now := sqlite.NowUTC()
		var currentVersion int
		scanErr := tx.QueryRowContext(ctx, `SELECT version FROM map_canvas WHERE id=?`, mapCanvasSingletonID).Scan(&currentVersion)
		if errors.Is(scanErr, sql.ErrNoRows) {
			if update.Version != 1 {
				return domain.ErrWorkspaceConflict
			}
			state, err := canvasStateFromRow(tx.QueryRowContext(
				ctx,
				`INSERT INTO map_canvas(id,canvas_state,version,updated_at) VALUES (?,?,2,?) RETURNING canvas_state,version,updated_at`,
				mapCanvasSingletonID, string(encoded), now,
			))
			if err != nil {
				return err
			}
			out = state
			return nil
		}
		if scanErr != nil {
			return scanErr
		}
		if currentVersion != update.Version {
			return domain.ErrWorkspaceConflict
		}
		state, err := canvasStateFromRow(tx.QueryRowContext(
			ctx,
			`UPDATE map_canvas SET canvas_state=?,version=version+1,updated_at=? WHERE id=? AND version=? RETURNING canvas_state,version,updated_at`,
			string(encoded), now, mapCanvasSingletonID, update.Version,
		))
		if errors.Is(err, domain.ErrWorkspaceNotFound) {
			return domain.ErrWorkspaceConflict
		}
		if err != nil {
			return err
		}
		out = state
		return nil
	})
	return out, err
}
