// Package domain defines Notespace's pure product models, validation rules,
// domain error sentinels, and document/scene parsers with zero SQL or HTTP
// dependencies.
package domain

import (
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain/apperr"
)

const (
	// UncategorizedCategoryID is the compatibility seed category used when a
	// workspace is created without an explicit category.
	UncategorizedCategoryID = "legacy"

	MaxIDLength                  = 128
	MaxAssetIDLength             = 160
	InternalAssetPathPrefix      = "/api/workspaces/"
	InternalWorkspaceRoutePrefix = "/workspaces/"
	InternalCardRoutePrefix      = "/cards/"
	ReusableIconAssetPrefix      = "eraser-icon-"
)

var (
	ErrWorkspaceNotFound    = apperr.NotFound("Workspace not found")
	ErrWorkspaceInvalid     = apperr.Invalid("Invalid title, content, or version")
	ErrWorkspaceConflict    = apperr.Conflict("workspace_conflict", "This workspace changed in another tab. Your edits remain here; reload only after preserving them.")
	ErrWorkspaceHasChildren = apperr.NotEmpty("workspace_has_children", "Move or delete this workspace's sub-workspaces first.")
	ErrWorkspaceCycle       = apperr.Invalid("Cannot move a workspace into itself or one of its sub-workspaces.")

	ErrNoteNotFound = apperr.NotFound("Note or Canvas instance not found")
	ErrNoteInvalid  = apperr.Invalid("Invalid note document, Canvas reference, geometry, or version")
	ErrNoteConflict = apperr.Conflict("note_conflict", "This note or Canvas changed in another session. Your draft remains available for recovery.")
	ErrNoteNotEmpty = apperr.NotEmpty("note_not_empty", "This Note has content and cannot be deleted here.")
	ErrNoteTrashed  = apperr.Conflict("note_trashed", "This Note is in Trash. Restore it to edit or place it.")
	ErrNoteInUse    = apperr.Conflict("note_in_use", "This Note is still placed on a Canvas.")

	ErrTagInvalid  = apperr.Invalid("Invalid tag name or identifier")
	ErrTagNotFound = apperr.NotFound("Tag not found")
	ErrTagConflict = apperr.Conflict("tag_conflict", "Tag already exists or conflicts with another tag.")
	ErrTagCycle    = apperr.Invalid("Cannot set a tag's parent to itself or one of its descendant tags.")

	ErrAssetNotFound = apperr.NotFound("Image asset not found")
	ErrAssetInvalid  = apperr.Invalid("Invalid image asset")
	ErrAssetTooLarge = apperr.Invalid("Asset exceeds maximum allowed size")

	ErrBackupInvalid         = apperr.Invalid("Invalid backup archive")
	ErrKnowledgeInvalid      = apperr.Invalid("Invalid knowledge retrieval request")
	ErrAIInvalid             = apperr.Invalid("Invalid AI request")
	ErrAINotFound            = apperr.NotFound("AI conversation not found")
	ErrAIProviderUnavailable = apperr.Unavailable("Selected local CLI provider is not installed or unavailable")
)

func ValidID(value string, maxLen int) bool {
	return value != "" && len(value) <= maxLen && strings.TrimSpace(value) == value && !strings.ContainsAny(value, "/\\")
}
