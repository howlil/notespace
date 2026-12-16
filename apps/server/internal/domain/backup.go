package domain

import (
	"strconv"

	"github.com/howlil/notespace/apps/server/internal/domain/apperr"
)

const (
	LibraryBackupFormat  = "notespace-backup"
	LibraryBackupVersion = 11
)

type WorkspaceEnvelope struct {
	Project       Workspace      `json:"project"`
	Assets        []StoredAsset  `json:"assets"`
	NoteInstances []NoteInstance `json:"noteInstances,omitempty"`
}

type TrashRecord struct {
	ID           string            `json:"id"`
	ParentID     *string           `json:"parentId"`
	Title        string            `json:"title"`
	DeletedAt    string            `json:"deletedAt"`
	TrashGroupID string            `json:"trashGroupId,omitempty"`
	Payload      WorkspaceEnvelope `json:"payload"`
}

type LibraryBackup struct {
	Format             string              `json:"format"`
	Version            int                 `json:"version"`
	GeneratedAt        string              `json:"generatedAt"`
	Notes              []Note              `json:"notes,omitempty"`
	NoteRevisions      []NoteRevision      `json:"noteRevisions,omitempty"`
	Tags               []Tag               `json:"tags,omitempty"`
	NoteTags           []NoteTag           `json:"noteTags,omitempty"`
	NoteHighlights     []NoteHighlight     `json:"noteHighlights,omitempty"`
	NoteTranscripts    []NoteTranscript    `json:"noteTranscripts,omitempty"`
	NoteSourceTexts    []NoteSourceText    `json:"noteSourceTexts,omitempty"`
	TagProperties      []TagProperty       `json:"tagProperties,omitempty"`
	CardPropertyValues []CardPropertyValue `json:"cardPropertyValues,omitempty"`
	TagViews           []TagView           `json:"tagViews,omitempty"`
	Workspaces         []WorkspaceEnvelope `json:"workspaces"`
	Trash              []TrashRecord       `json:"trash"`
	Redirects          []CategoryRedirect  `json:"redirects,omitempty"`
	MapCanvas          *CanvasState        `json:"mapCanvas,omitempty"`
}

func ValidateWorkspaceEnvelope(envelope WorkspaceEnvelope) error {
	if err := ValidateWorkspace(envelope.Project); err != nil {
		return apperr.Wrap(ErrBackupInvalid, err)
	}
	for _, stored := range envelope.Assets {
		externalized := len(stored.Data) == 0 && IsValidSHA256Hex(stored.BlobSHA256) && stored.ByteSize > 0
		if stored.ID == "" || stored.WorkspaceID != envelope.Project.ID || stored.MimeType == "" || (!externalized && len(stored.Data) == 0) {
			return ErrBackupInvalid
		}
		if _, err := NormalizeStoredAsset(stored); err != nil {
			return ErrBackupInvalid
		}
	}
	seenInstances := map[string]bool{}
	seenElements := map[string]bool{}
	for _, instance := range envelope.NoteInstances {
		if seenInstances[instance.ID] || seenElements[instance.ElementID] || instance.WorkspaceID != envelope.Project.ID || ValidateNoteInstance(instance, envelope.Project.ID) != nil {
			return ErrBackupInvalid
		}
		seenInstances[instance.ID] = true
		seenElements[instance.ElementID] = true
	}
	return nil
}

func ValidateLibraryBackup(value LibraryBackup) error {
	if value.Format != LibraryBackupFormat || (value.Version < 2 || value.Version > LibraryBackupVersion) {
		return ErrBackupInvalid
	}
	if value.MapCanvas != nil {
		if value.MapCanvas.Version < 1 {
			return ErrBackupInvalid
		}
		if _, err := ParseScene(value.MapCanvas.Canvas); err != nil {
			return ErrBackupInvalid
		}
	}
	noteIDs := map[string]bool{}
	for _, n := range value.Notes {
		if noteIDs[n.ID] || ValidateNote(n) != nil {
			return ErrBackupInvalid
		}
		noteIDs[n.ID] = true
	}
	seenNoteRevs := map[string]bool{}
	for _, rev := range value.NoteRevisions {
		if !noteIDs[rev.NoteID] || rev.Revision < 1 || rev.CreatedAt == "" {
			return ErrBackupInvalid
		}
		if _, err := ParseDocument(rev.Document); err != nil {
			if _, mdErr := ParseLegacyMarkdownDocument(rev.Document); mdErr != nil {
				return ErrBackupInvalid
			}
		}
		key := rev.NoteID + "\x00" + strconv.Itoa(rev.Revision)
		if seenNoteRevs[key] {
			return ErrBackupInvalid
		}
		seenNoteRevs[key] = true
	}
	tagIDs := map[string]bool{}
	tagKeys := map[string]bool{}
	tagParentByID := map[string]*string{}
	for _, tag := range value.Tags {
		if tagIDs[tag.ID] || tagKeys[tag.NormalizedKey] || ValidateTag(tag) != nil {
			return ErrBackupInvalid
		}
		tagIDs[tag.ID] = true
		tagKeys[tag.NormalizedKey] = true
		tagParentByID[tag.ID] = tag.ParentID
	}
	for id, parentID := range tagParentByID {
		if parentID == nil {
			continue
		}
		if !tagIDs[*parentID] {
			return ErrBackupInvalid
		}
		seen := map[string]bool{id: true}
		cur := parentID
		for cur != nil {
			if seen[*cur] {
				return ErrBackupInvalid
			}
			seen[*cur] = true
			cur = tagParentByID[*cur]
		}
	}
	seenNoteTags := map[string]bool{}
	for _, nt := range value.NoteTags {
		key := nt.NoteID + "\x00" + nt.TagID
		if seenNoteTags[key] || !noteIDs[nt.NoteID] || !tagIDs[nt.TagID] || nt.CreatedAt == "" {
			return ErrBackupInvalid
		}
		seenNoteTags[key] = true
	}
	seenHighlightNotes := map[string]bool{}
	for _, nh := range value.NoteHighlights {
		if nh.ID == "" || !noteIDs[nh.SourceNoteID] || !noteIDs[nh.HighlightNoteID] ||
			seenHighlightNotes[nh.HighlightNoteID] || !ValidNoteHighlightKind(nh.Kind) ||
			!ValidNoteHighlightColor(nh.Color) || nh.CreatedAt == "" {
			return ErrBackupInvalid
		}
		seenHighlightNotes[nh.HighlightNoteID] = true
	}
	seenTranscripts := map[string]bool{}
	for _, nt := range value.NoteTranscripts {
		if !noteIDs[nt.NoteID] || seenTranscripts[nt.NoteID] || !ValidTranscriptStatus(nt.Status) ||
			!ValidTranscriptSourceKind(nt.Source) || nt.UpdatedAt == "" {
			return ErrBackupInvalid
		}
		if _, err := ValidateTranscriptSegments(nt.Segments); err != nil {
			return ErrBackupInvalid
		}
		seenTranscripts[nt.NoteID] = true
	}
	seenSourceTexts := map[string]bool{}
	for _, st := range value.NoteSourceTexts {
		if !noteIDs[st.NoteID] || seenSourceTexts[st.NoteID] || !ValidNoteSourceText(st) {
			return ErrBackupInvalid
		}
		seenSourceTexts[st.NoteID] = true
	}
	propIDs := map[string]bool{}
	for _, prop := range value.TagProperties {
		if !ValidID(prop.ID, MaxIDLength) || propIDs[prop.ID] || !tagIDs[prop.TagID] || !ValidTagPropertyKind(prop.Kind) {
			return ErrBackupInvalid
		}
		if _, err := ValidateTagPropertyName(prop.Name); err != nil {
			return ErrBackupInvalid
		}
		propIDs[prop.ID] = true
	}
	for _, val := range value.CardPropertyValues {
		if !noteIDs[val.NoteID] || !propIDs[val.PropertyID] {
			return ErrBackupInvalid
		}
	}
	seenViews := map[string]bool{}
	for _, v := range value.TagViews {
		if !ValidID(v.ID, MaxIDLength) || seenViews[v.ID] || !tagIDs[v.TagID] || !ValidTagViewKind(v.Kind) {
			return ErrBackupInvalid
		}
		seenViews[v.ID] = true
	}
	workspaceIDs := map[string]bool{}
	parentByID := map[string]*string{}
	for _, envelope := range value.Workspaces {
		if envelope.Project.ID == "" || workspaceIDs[envelope.Project.ID] {
			return ErrBackupInvalid
		}
		workspaceIDs[envelope.Project.ID] = true
		parentByID[envelope.Project.ID] = envelope.Project.ParentID
		if err := ValidateWorkspaceEnvelope(envelope); err != nil {
			return err
		}
		for _, instance := range envelope.NoteInstances {
			if !noteIDs[instance.NoteID] {
				return ErrBackupInvalid
			}
		}
	}
	for id, parentID := range parentByID {
		if parentID == nil {
			continue
		}
		if !workspaceIDs[*parentID] {
			return ErrBackupInvalid
		}
		// Reject cycles in the parent graph.
		seen := map[string]bool{id: true}
		cur := parentID
		for cur != nil {
			if seen[*cur] {
				return ErrBackupInvalid
			}
			seen[*cur] = true
			cur = parentByID[*cur]
		}
	}
	seenRedirects := map[string]bool{}
	for _, redirect := range value.Redirects {
		if redirect.LegacyCategoryID == "" || redirect.WorkspaceID == "" || seenRedirects[redirect.LegacyCategoryID] || !workspaceIDs[redirect.WorkspaceID] {
			return ErrBackupInvalid
		}
		seenRedirects[redirect.LegacyCategoryID] = true
	}
	trashIDs := map[string]bool{}
	for _, record := range value.Trash {
		if record.ID == "" || trashIDs[record.ID] || record.Payload.Project.ID != record.ID || workspaceIDs[record.ID] {
			return ErrBackupInvalid
		}
		trashIDs[record.ID] = true
		if err := ValidateWorkspaceEnvelope(record.Payload); err != nil {
			return err
		}
		for _, instance := range record.Payload.NoteInstances {
			if !noteIDs[instance.NoteID] {
				return ErrBackupInvalid
			}
		}
	}
	return nil
}
