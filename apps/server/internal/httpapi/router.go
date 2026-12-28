// Package httpapi composes Notespace's HTTP route table and public middleware
// facade over transport, middleware, and capability handler subpackages.
package httpapi

import (
	"net/http"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/httpapi/handler"
	"github.com/howlil/notespace/apps/server/internal/httpapi/middleware"
	"github.com/howlil/notespace/apps/server/internal/httpapi/transport"
	"github.com/howlil/notespace/apps/server/internal/infra/store"
)

type Dependencies struct {
	Library     *store.Store
	Icons       domain.IconSource
	Transcripts domain.TranscriptSource
	AI          domain.AIProvider
}

type PoolStats = middleware.PoolStats

func New(deps Dependencies) http.Handler {
	if deps.Library == nil {
		panic("httpapi: library store is required")
	}
	if deps.Icons == nil {
		panic("httpapi: icon source is required")
	}

	h := handler.New(handler.Dependencies{
		Library:     deps.Library,
		Icons:       deps.Icons,
		Transcripts: deps.Transcripts,
		AI:          deps.AI,
	})
	mux := http.NewServeMux()

	// Health & icons
	mux.HandleFunc("GET /api/health", h.Health)
	mux.HandleFunc("GET /api/icons/eraser/{slug}", h.ServeEraserIcon)

	// Workspaces, Canvas & Workspace Trash
	mux.HandleFunc("GET /api/workspaces", h.ListWorkspaces)
	mux.HandleFunc("POST /api/workspaces", h.CreateWorkspace)
	mux.HandleFunc("GET /api/workspaces/{id}", h.GetWorkspace)
	mux.HandleFunc("PATCH /api/workspaces/{id}/title", h.RenameWorkspace)
	mux.HandleFunc("PATCH /api/workspaces/{id}/parent", h.MoveWorkspaceParent)
	mux.HandleFunc("POST /api/workspaces/{id}/reparent-children", h.ReparentWorkspaceChildren)
	mux.HandleFunc("DELETE /api/workspaces/{id}", h.DeleteWorkspace)
	mux.HandleFunc("GET /api/workspaces/{id}/canvas", h.GetCanvas)
	mux.HandleFunc("PATCH /api/workspaces/{id}/canvas", h.UpdateCanvas)
	mux.HandleFunc("GET /api/map/canvas", h.GetMapCanvas)
	mux.HandleFunc("PATCH /api/map/canvas", h.UpdateMapCanvas)
	mux.HandleFunc("GET /api/trash", h.ListTrash)
	mux.HandleFunc("POST /api/trash/{id}", h.RestoreTrash)
	mux.HandleFunc("DELETE /api/trash/{id}", h.DeleteTrash)
	mux.HandleFunc("GET /api/legacy/categories/{id}", h.ResolveLegacyCategory)

	// Assets
	mux.HandleFunc("GET /api/workspaces/{id}/assets/{assetId}", h.GetAsset)
	mux.HandleFunc("PUT /api/workspaces/{id}/assets/{assetId}", h.PutAsset)
	mux.HandleFunc("PUT /api/notes/{id}/assets/{assetId}", h.PutNoteAsset)

	// Notes, Placements & Note Trash
	mux.HandleFunc("POST /api/workspaces/{id}/note-instances", h.CreateNoteInstance)
	mux.HandleFunc("DELETE /api/workspaces/{id}/note-instances/{instanceId}", h.DeleteNoteInstance)
	mux.HandleFunc("GET /api/notes", h.ListNotes)
	mux.HandleFunc("POST /api/notes", h.CreateNote)
	mux.HandleFunc("POST /api/notes/batch", h.BatchGetNotes)
	mux.HandleFunc("GET /api/notes/{id}", h.GetNote)
	mux.HandleFunc("GET /api/notes/{id}/info", h.GetNoteInfo)
	mux.HandleFunc("GET /api/notes/{id}/highlights", h.ListNoteHighlights)
	mux.HandleFunc("POST /api/notes/{id}/highlights", h.CreateNoteHighlight)
	mux.HandleFunc("PATCH /api/notes/{id}/highlights/{highlightId}", h.UpdateNoteHighlight)
	mux.HandleFunc("DELETE /api/notes/{id}/highlights/{highlightId}", h.DeleteNoteHighlight)
	mux.HandleFunc("GET /api/highlights", h.ListHighlightsOverview)
	mux.HandleFunc("GET /api/journal", h.GetJournalOverview)
	mux.HandleFunc("POST /api/journal/batch", h.BatchEnsureJournalNotes)
	mux.HandleFunc("POST /api/journal/{date}", h.EnsureJournalNote)
	mux.HandleFunc("GET /api/media/metadata", h.GetMediaMetadata)
	mux.HandleFunc("GET /api/notes/{id}/transcript", h.GetNoteTranscript)
	mux.HandleFunc("PUT /api/notes/{id}/transcript", h.PutNoteTranscript)
	mux.HandleFunc("GET /api/notes/{id}/source-text", h.GetNoteSourceText)
	mux.HandleFunc("PUT /api/notes/{id}/source-text", h.PutNoteSourceText)
	mux.HandleFunc("POST /api/notes/{id}/transcript/generate", h.GenerateNoteTranscript)
	mux.HandleFunc("GET /api/notes/{id}/revisions", h.ListNoteRevisions)
	mux.HandleFunc("POST /api/notes/{id}/revisions/{revisionId}/restore", h.RestoreNoteRevision)
	mux.HandleFunc("PUT /api/notes/{id}", h.UpdateNote)
	mux.HandleFunc("DELETE /api/notes/{id}", h.DeleteEmptyNote)
	mux.HandleFunc("POST /api/notes/{id}/duplicate", h.DuplicateNote)
	mux.HandleFunc("POST /api/notes/{id}/trash", h.TrashNote)
	mux.HandleFunc("POST /api/notes/batch-trash", h.BatchTrashNotes)
	mux.HandleFunc("GET /api/trash/notes", h.ListTrashedNotes)
	mux.HandleFunc("POST /api/trash/notes/{id}", h.RestoreTrashedNote)
	mux.HandleFunc("DELETE /api/trash/notes/{id}", h.DeleteTrashedNote)

	// Tags & Note Tags
	mux.HandleFunc("GET /api/tags", h.ListTags)
	mux.HandleFunc("POST /api/tags", h.CreateTag)
	mux.HandleFunc("PATCH /api/tags/{id}", h.UpdateTag)
	mux.HandleFunc("DELETE /api/tags/{id}", h.DeleteTag)
	mux.HandleFunc("GET /api/tags/{id}/database", h.GetTagDatabase)
	mux.HandleFunc("GET /api/tags/{id}/cards", h.GetTagDatabase)
	mux.HandleFunc("POST /api/tags/{id}/properties", h.CreateTagProperty)
	mux.HandleFunc("PATCH /api/tags/{id}/properties/{propId}", h.UpdateTagProperty)
	mux.HandleFunc("DELETE /api/tags/{id}/properties/{propId}", h.DeleteTagProperty)
	mux.HandleFunc("POST /api/tags/{id}/batch-property-values", h.BatchPutCardPropertyValues)
	mux.HandleFunc("POST /api/tags/{id}/views", h.CreateTagView)
	mux.HandleFunc("PATCH /api/tags/{id}/views/{viewId}", h.UpdateTagView)
	mux.HandleFunc("DELETE /api/tags/{id}/views/{viewId}", h.DeleteTagView)
	mux.HandleFunc("GET /api/tag-properties", h.ListTagProperties)
	mux.HandleFunc("GET /api/notes/{id}/properties", h.GetNoteProperties)
	mux.HandleFunc("PUT /api/notes/{id}/properties/{propId}", h.PutCardPropertyValue)
	mux.HandleFunc("GET /api/workspaces/{id}/note-properties", h.ListWorkspaceCardProperties)
	mux.HandleFunc("POST /api/notes/{id}/tags", h.AssignNoteTag)
	mux.HandleFunc("DELETE /api/notes/{id}/tags/{tagId}", h.RemoveNoteTag)
	mux.HandleFunc("POST /api/notes/batch-tags", h.BatchUpdateNoteTags)

	// Portable Backup
	mux.HandleFunc("GET /api/backup", h.ExportBackup)
	mux.HandleFunc("POST /api/backup/restore", h.RestoreBackup)

	// Global Search & Knowledge Retrieval
	mux.HandleFunc("GET /api/search", h.Search)
	mux.HandleFunc("POST /api/knowledge/retrieve", h.RetrieveKnowledge)

	// Grounded AI Assistant (local multi-provider CLI)
	mux.HandleFunc("GET /api/ai/providers", h.ListAIProviders)
	mux.HandleFunc("POST /api/ai/providers/{id}/probe", h.ProbeAIProvider)
	mux.HandleFunc("POST /api/ai/providers/{id}/warm", h.WarmAIProvider)
	mux.HandleFunc("GET /api/ai/providers/{id}/limits", h.GetAIProviderLimits)
	mux.HandleFunc("GET /api/ai/conversations", h.ListAIConversations)
	mux.HandleFunc("POST /api/ai/conversations", h.CreateAIConversation)
	mux.HandleFunc("GET /api/ai/conversations/{id}", h.GetAIConversation)
	mux.HandleFunc("DELETE /api/ai/conversations/{id}", h.DeleteAIConversation)
	mux.HandleFunc("POST /api/ai/conversations/{id}/fork", h.ForkAIConversation)
	mux.HandleFunc("POST /api/ai/conversations/{id}/ask", h.AskAIConversation)
	mux.HandleFunc("GET /api/ai/memories", h.ListAIMemories)
	mux.HandleFunc("POST /api/ai/memories", h.CreateAIMemory)
	mux.HandleFunc("PATCH /api/ai/memories/{id}", h.UpdateAIMemory)
	mux.HandleFunc("DELETE /api/ai/memories/{id}", h.DeleteAIMemory)
	mux.HandleFunc("POST /api/ai/memories/consolidate", h.ConsolidateAIMemories)
	mux.HandleFunc("POST /api/ai/memories/proposals/approve", h.ApproveProceduralProposal)
	mux.HandleFunc("GET /api/ai/diagnostics", h.GetAIDiagnostics)

	// Stateful Agentic Learning System (FSRS-5/6 + graph-aware prerequisites)
	mux.HandleFunc("GET /api/learning/items", h.ListLearningItems)
	mux.HandleFunc("POST /api/learning/items", h.CreateLearningItem)
	mux.HandleFunc("PATCH /api/learning/items/{id}", h.UpdateLearningItem)
	mux.HandleFunc("DELETE /api/learning/items/{id}", h.DeleteLearningItem)
	mux.HandleFunc("POST /api/learning/items/{id}/review", h.SubmitLearningReview)
	mux.HandleFunc("GET /api/learning/items/{id}/logs", h.ListLearningReviewLogs)

	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		transport.SendJSON(w, http.StatusNotFound, map[string]string{"error": "Not found"})
	})

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		mux.ServeHTTP(w, r)
	})
}

func WithSameOriginMutations(base http.Handler) http.Handler {
	return middleware.SameOriginMutations(base)
}

func WithRequestObservability(next http.Handler, poolStats func() PoolStats) http.Handler {
	return middleware.RequestObservability(next, poolStats)
}
