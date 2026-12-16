// Package archive provides pure, SQL-free codecs for portable Notespace ZIP
// backups and compressed Trash workspace envelopes.
package archive

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/domain/apperr"
)

const (
	Version          = 11
	SchemaVersion    = 23
	ManifestPath     = "manifest.json"
	MaxManifestBytes = 16 << 20
	// SourceTextsPath holds extracted PDF text outside the manifest so its size never
	// counts against MaxManifestBytes. It is optional: archives without it, and readers
	// that predate it, still restore, and the reader re-extracts text when a PDF opens.
	SourceTextsPath     = "source-texts.json"
	MaxSourceTextsBytes = 512 << 20
)

type Blob struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

type Asset struct {
	ID        string `json:"id"`
	MimeType  string `json:"mimeType"`
	CreatedAt string `json:"createdAt"`
	Blob      string `json:"blob"`
	SHA256    string `json:"sha256"`
	Size      int64  `json:"size"`
}

type WorkspaceEnvelope struct {
	Project       domain.Workspace      `json:"project"`
	Assets        []Asset               `json:"assets"`
	NoteInstances []domain.NoteInstance `json:"noteInstances,omitempty"`
}

type TrashRecord struct {
	ID           string            `json:"id"`
	ParentID     *string           `json:"parentId"`
	Title        string            `json:"title"`
	DeletedAt    string            `json:"deletedAt"`
	TrashGroupID string            `json:"trashGroupId,omitempty"`
	Payload      WorkspaceEnvelope `json:"payload"`
}

type Manifest struct {
	Format             string                     `json:"format"`
	Version            int                        `json:"version"`
	SchemaVersion      int                        `json:"schemaVersion"`
	GeneratedAt        string                     `json:"generatedAt"`
	Notes              []domain.Note              `json:"notes,omitempty"`
	NoteRevisions      []domain.NoteRevision      `json:"noteRevisions,omitempty"`
	Tags               []domain.Tag               `json:"tags,omitempty"`
	NoteTags           []domain.NoteTag           `json:"noteTags,omitempty"`
	NoteHighlights     []domain.NoteHighlight     `json:"noteHighlights,omitempty"`
	NoteTranscripts    []domain.NoteTranscript    `json:"noteTranscripts,omitempty"`
	TagProperties      []domain.TagProperty       `json:"tagProperties,omitempty"`
	CardPropertyValues []domain.CardPropertyValue `json:"cardPropertyValues,omitempty"`
	TagViews           []domain.TagView           `json:"tagViews,omitempty"`
	Workspaces         []WorkspaceEnvelope        `json:"workspaces"`
	Trash              []TrashRecord              `json:"trash"`
	Redirects          []domain.CategoryRedirect  `json:"redirects,omitempty"`
	MapCanvas          *domain.CanvasState        `json:"mapCanvas,omitempty"`
	Blobs              []Blob                     `json:"blobs"`
}

type legacyCategory struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

type legacyWorkspace struct {
	domain.Workspace
	CategoryID string `json:"categoryId"`
}

type legacyWorkspaceEnvelope struct {
	Project       legacyWorkspace       `json:"project"`
	Assets        []Asset               `json:"assets"`
	NoteInstances []domain.NoteInstance `json:"noteInstances,omitempty"`
}

type legacyTrashRecord struct {
	ID         string                  `json:"id"`
	CategoryID string                  `json:"categoryId"`
	Title      string                  `json:"title"`
	DeletedAt  string                  `json:"deletedAt"`
	Payload    legacyWorkspaceEnvelope `json:"payload"`
}

type legacyManifest struct {
	Format        string                    `json:"format"`
	Version       int                       `json:"version"`
	SchemaVersion int                       `json:"schemaVersion"`
	GeneratedAt   string                    `json:"generatedAt"`
	Categories    []legacyCategory          `json:"categories"`
	Notes         []domain.Note             `json:"notes,omitempty"`
	Workspaces    []legacyWorkspaceEnvelope `json:"workspaces"`
	Trash         []legacyTrashRecord       `json:"trash"`
	Blobs         []Blob                    `json:"blobs"`
}

// BlobOpener resolves a StoredAsset to a stream, exact byte size, and SHA-256 hex digest
// so large externalized assets can be streamed into a ZIP without buffering into memory.
type BlobOpener func(asset domain.StoredAsset) (io.ReadCloser, int64, string, error)

// BlobSink consumes a verified blob stream during streaming ZIP restore. Returning
// non-nil inlineData keeps the blob in memory; returning (nil, nil) indicates the
// blob was persisted externally under sha256Hex.
type BlobSink func(sha256Hex string, r io.Reader, size int64) (inlineData []byte, err error)

type decodedBlob struct {
	inlineData []byte
	head       []byte
	size       int64
	sha        string
}

func defaultBlobOpener(asset domain.StoredAsset) (io.ReadCloser, int64, string, error) {
	if len(asset.Data) == 0 && domain.IsValidSHA256Hex(asset.BlobSHA256) {
		return nil, 0, "", invalidArchive("externalized asset requires blob opener")
	}
	return io.NopCloser(bytes.NewReader(asset.Data)), int64(len(asset.Data)), archiveHash(asset.Data), nil
}

func Encode(backup domain.LibraryBackup) ([]byte, error) {
	var output bytes.Buffer
	if err := EncodeToWriter(&output, backup, nil); err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}

func EncodeToWriter(w io.Writer, backup domain.LibraryBackup, openBlob BlobOpener) error {
	if openBlob == nil {
		openBlob = defaultBlobOpener
	}
	sources := map[string]domain.StoredAsset{}
	manifest, err := buildManifestStream(backup, sources, openBlob)
	if err != nil {
		return err
	}
	sourceTexts, err := encodeSourceTexts(backup.NoteSourceTexts)
	if err != nil {
		return err
	}
	return writeArchiveStream(w, manifest, sources, openBlob, sourceTexts)
}

// encodeSourceTexts returns nil when there is nothing to write, or when the projection is
// too large to restore: it is derived data, so the backup stays valid without it.
func encodeSourceTexts(items []domain.NoteSourceText) ([]byte, error) {
	if len(items) == 0 {
		return nil, nil
	}
	data, err := json.Marshal(items)
	if err != nil {
		return nil, err
	}
	if len(data) > MaxSourceTextsBytes {
		return nil, nil
	}
	return data, nil
}

func readArchiveSourceTexts(entries map[string]*zip.File) ([]domain.NoteSourceText, error) {
	file := entries[SourceTextsPath]
	if file == nil {
		return nil, nil
	}
	data, err := readArchiveEntry(file, MaxSourceTextsBytes)
	if err != nil {
		return nil, err
	}
	var items []domain.NoteSourceText
	if err := json.Unmarshal(data, &items); err != nil {
		return nil, invalidArchive("invalid source text entry")
	}
	return items, nil
}

func Decode(data []byte) (domain.LibraryBackup, error) {
	return DecodeFromReaderAt(bytes.NewReader(data), int64(len(data)), nil)
}

func DecodeFromReaderAt(ra io.ReaderAt, archiveSize int64, sink BlobSink) (domain.LibraryBackup, error) {
	entries, err := archiveEntriesFromReaderAt(ra, archiveSize)
	if err != nil {
		return domain.LibraryBackup{}, err
	}
	manifest, rawJSON, err := readArchiveManifest(entries)
	if err != nil {
		return domain.LibraryBackup{}, err
	}
	blobs, err := readArchiveBlobsStream(manifest, entries, archiveSize, sink)
	if err != nil {
		return domain.LibraryBackup{}, err
	}
	if manifest.Version < 5 {
		legacyBlobs := make(map[string][]byte, len(blobs))
		for k, v := range blobs {
			if v.inlineData == nil {
				return domain.LibraryBackup{}, invalidArchive("legacy backup requires inline blobs")
			}
			legacyBlobs[k] = v.inlineData
		}
		return buildBackupFromLegacyArchive(rawJSON, legacyBlobs)
	}
	result, err := buildBackupFromDecodedArchive(manifest, blobs)
	if err != nil {
		return domain.LibraryBackup{}, err
	}
	if result.NoteSourceTexts, err = readArchiveSourceTexts(entries); err != nil {
		return domain.LibraryBackup{}, err
	}
	return result, nil
}

func archiveHash(data []byte) string {
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

func invalidArchive(message string) error {
	return apperr.Wrap(domain.ErrBackupInvalid, errors.New(message))
}

func archiveEnvelopeStream(value domain.WorkspaceEnvelope, sources map[string]domain.StoredAsset, catalog map[string]Blob, openBlob BlobOpener) (WorkspaceEnvelope, error) {
	assets := make([]Asset, 0, len(value.Assets))
	for _, stored := range value.Assets {
		var hash string
		var size int64
		if len(stored.Data) > 0 {
			hash = archiveHash(stored.Data)
			size = int64(len(stored.Data))
		} else if domain.IsValidSHA256Hex(stored.BlobSHA256) && stored.ByteSize > 0 {
			hash = stored.BlobSHA256
			size = stored.ByteSize
		} else {
			rc, sz, h, err := openBlob(stored)
			if err != nil {
				return WorkspaceEnvelope{}, err
			}
			_ = rc.Close()
			hash = h
			size = sz
		}
		path := "blobs/" + hash
		if _, exists := sources[path]; !exists {
			sources[path] = stored
			catalog[path] = Blob{Path: path, SHA256: hash, Size: size}
		}
		assets = append(assets, Asset{
			ID: stored.ID, MimeType: stored.MimeType, CreatedAt: stored.CreatedAt,
			Blob: path, SHA256: hash, Size: size,
		})
	}
	return WorkspaceEnvelope{Project: value.Project, Assets: assets, NoteInstances: value.NoteInstances}, nil
}

func buildManifestStream(backup domain.LibraryBackup, sources map[string]domain.StoredAsset, openBlob BlobOpener) (Manifest, error) {
	catalog := map[string]Blob{}
	manifest := Manifest{
		Format:             domain.LibraryBackupFormat,
		Version:            Version,
		SchemaVersion:      SchemaVersion,
		GeneratedAt:        backup.GeneratedAt,
		Notes:              backup.Notes,
		NoteRevisions:      backup.NoteRevisions,
		Tags:               backup.Tags,
		NoteTags:           backup.NoteTags,
		NoteHighlights:     backup.NoteHighlights,
		NoteTranscripts:    backup.NoteTranscripts,
		TagProperties:      backup.TagProperties,
		CardPropertyValues: backup.CardPropertyValues,
		TagViews:           backup.TagViews,
		Workspaces:         make([]WorkspaceEnvelope, 0, len(backup.Workspaces)),
		Trash:              make([]TrashRecord, 0, len(backup.Trash)),
		Redirects:          backup.Redirects,
		MapCanvas:          backup.MapCanvas,
	}
	for _, ws := range backup.Workspaces {
		env, err := archiveEnvelopeStream(ws, sources, catalog, openBlob)
		if err != nil {
			return Manifest{}, err
		}
		manifest.Workspaces = append(manifest.Workspaces, env)
	}
	for _, record := range backup.Trash {
		env, err := archiveEnvelopeStream(record.Payload, sources, catalog, openBlob)
		if err != nil {
			return Manifest{}, err
		}
		manifest.Trash = append(manifest.Trash, TrashRecord{
			ID: record.ID, ParentID: record.ParentID, Title: record.Title, DeletedAt: record.DeletedAt,
			TrashGroupID: record.TrashGroupID,
			Payload:      env,
		})
	}
	for _, entry := range catalog {
		manifest.Blobs = append(manifest.Blobs, entry)
	}
	sort.Slice(manifest.Blobs, func(i, j int) bool { return manifest.Blobs[i].Path < manifest.Blobs[j].Path })
	return manifest, nil
}

func writeArchive(manifest Manifest, blobs map[string][]byte) ([]byte, error) {
	manifestJSON, err := json.Marshal(manifest)
	if err != nil {
		return nil, err
	}
	var output bytes.Buffer
	writer := zip.NewWriter(&output)
	manifestWriter, err := writer.Create(ManifestPath)
	if err != nil {
		return nil, err
	}
	if _, err := manifestWriter.Write(manifestJSON); err != nil {
		return nil, err
	}
	for _, entry := range manifest.Blobs {
		header := &zip.FileHeader{Name: entry.Path, Method: zip.Store}
		blobWriter, err := writer.CreateHeader(header)
		if err != nil {
			return nil, err
		}
		if _, err := blobWriter.Write(blobs[entry.Path]); err != nil {
			return nil, err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}

func writeArchiveStream(w io.Writer, manifest Manifest, sources map[string]domain.StoredAsset, openBlob BlobOpener, sourceTexts []byte) error {
	manifestJSON, err := json.Marshal(manifest)
	if err != nil {
		return err
	}
	writer := zip.NewWriter(w)
	manifestWriter, err := writer.Create(ManifestPath)
	if err != nil {
		return err
	}
	if _, err := manifestWriter.Write(manifestJSON); err != nil {
		return err
	}
	for _, entry := range manifest.Blobs {
		header := &zip.FileHeader{Name: entry.Path, Method: zip.Store}
		blobWriter, err := writer.CreateHeader(header)
		if err != nil {
			return err
		}
		rc, size, _, err := openBlob(sources[entry.Path])
		if err != nil {
			return err
		}
		hasher := sha256.New()
		written, copyErr := io.Copy(io.MultiWriter(blobWriter, hasher), rc)
		closeErr := rc.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
		if written != entry.Size || written != size || hex.EncodeToString(hasher.Sum(nil)) != entry.SHA256 {
			return invalidArchive("blob stream changed during backup")
		}
	}
	if len(sourceTexts) > 0 {
		textWriter, err := writer.CreateHeader(&zip.FileHeader{Name: SourceTextsPath, Method: zip.Deflate})
		if err != nil {
			return err
		}
		if _, err := textWriter.Write(sourceTexts); err != nil {
			return err
		}
	}
	return writer.Close()
}

func archiveEntriesFromReaderAt(ra io.ReaderAt, archiveSize int64) (map[string]*zip.File, error) {
	if archiveSize < 0 {
		return nil, invalidArchive("invalid ZIP backup")
	}
	reader, err := zip.NewReader(ra, archiveSize)
	if err != nil {
		return nil, invalidArchive("invalid ZIP backup")
	}
	entries := map[string]*zip.File{}
	for _, file := range reader.File {
		if file.Name == "" || strings.Contains(file.Name, "\\") || strings.HasPrefix(file.Name, "/") || strings.Contains(file.Name, "../") {
			return nil, invalidArchive("unsafe backup entry")
		}
		if _, exists := entries[file.Name]; exists {
			return nil, invalidArchive("duplicate backup entry")
		}
		entries[file.Name] = file
	}
	return entries, nil
}

func readArchiveEntry(file *zip.File, limit uint64) ([]byte, error) {
	if file.UncompressedSize64 > limit {
		return nil, invalidArchive("backup entry exceeds size limit")
	}
	reader, err := file.Open()
	if err != nil {
		return nil, err
	}
	defer func() { _ = reader.Close() }()
	data, err := io.ReadAll(io.LimitReader(reader, int64(limit)+1))
	if err != nil {
		return nil, err
	}
	if uint64(len(data)) > limit {
		return nil, invalidArchive("backup entry exceeds size limit")
	}
	return data, nil
}

func readArchiveManifest(entries map[string]*zip.File) (Manifest, []byte, error) {
	manifestFile := entries[ManifestPath]
	if manifestFile == nil {
		return Manifest{}, nil, invalidArchive("backup manifest missing")
	}
	manifestJSON, err := readArchiveEntry(manifestFile, MaxManifestBytes)
	if err != nil {
		return Manifest{}, nil, err
	}
	var manifest Manifest
	if err := json.Unmarshal(manifestJSON, &manifest); err != nil {
		return Manifest{}, nil, invalidArchive("invalid backup manifest")
	}
	if manifest.Format != domain.LibraryBackupFormat || (manifest.Version < 2 || manifest.Version > Version) || manifest.SchemaVersion > SchemaVersion {
		return Manifest{}, nil, invalidArchive("unsupported backup format")
	}
	return manifest, manifestJSON, nil
}

type headCaptureReader struct {
	r    io.Reader
	head []byte
}

func (h *headCaptureReader) Read(p []byte) (int, error) {
	n, err := h.r.Read(p)
	if n > 0 && len(h.head) < 512 {
		need := 512 - len(h.head)
		if need > n {
			need = n
		}
		h.head = append(h.head, p[:need]...)
	}
	return n, err
}

func readArchiveBlobsStream(manifest Manifest, entries map[string]*zip.File, archiveSize int64, sink BlobSink) (map[string]decodedBlob, error) {
	blobData := map[string]decodedBlob{}
	seenBlobs := map[string]bool{}
	var expanded uint64
	for _, blob := range manifest.Blobs {
		if blob.Path != "blobs/"+blob.SHA256 || len(blob.SHA256) != 64 || blob.Size < 0 || seenBlobs[blob.Path] {
			return nil, invalidArchive("invalid blob manifest")
		}
		file := entries[blob.Path]
		if file == nil || file.Method != zip.Store || file.UncompressedSize64 != uint64(blob.Size) {
			return nil, invalidArchive("blob entry mismatch")
		}
		expanded += file.UncompressedSize64
		if expanded > uint64(archiveSize) {
			return nil, invalidArchive("backup expands beyond round-trip bound")
		}
		if sink == nil || manifest.Version < 5 {
			body, err := readArchiveEntry(file, file.UncompressedSize64)
			if err != nil {
				return nil, err
			}
			if archiveHash(body) != blob.SHA256 {
				return nil, invalidArchive("blob checksum mismatch")
			}
			head := body
			if len(head) > 512 {
				head = head[:512]
			}
			seenBlobs[blob.Path] = true
			blobData[blob.Path] = decodedBlob{
				inlineData: body,
				head:       head,
				size:       blob.Size,
				sha:        blob.SHA256,
			}
			continue
		}

		reader, err := file.Open()
		if err != nil {
			return nil, err
		}
		limited := io.LimitReader(reader, blob.Size+1)
		hasher := sha256.New()
		headCapture := &headCaptureReader{r: io.TeeReader(limited, hasher)}
		var countingBytes int64
		counter := &countingReader{r: headCapture, n: &countingBytes}
		inline, sinkErr := sink(blob.SHA256, counter, blob.Size)
		// Drain any unread bytes if sink didn't consume EOF (only up to 1 extra byte)
		if sinkErr == nil {
			_, _ = io.Copy(io.Discard, counter)
		}
		closeErr := reader.Close()
		if sinkErr != nil {
			return nil, sinkErr
		}
		if closeErr != nil {
			return nil, closeErr
		}
		if countingBytes != blob.Size {
			return nil, invalidArchive("blob entry size mismatch")
		}
		if hex.EncodeToString(hasher.Sum(nil)) != blob.SHA256 {
			return nil, invalidArchive("blob checksum mismatch")
		}
		seenBlobs[blob.Path] = true
		blobData[blob.Path] = decodedBlob{
			inlineData: inline,
			head:       headCapture.head,
			size:       blob.Size,
			sha:        blob.SHA256,
		}
	}
	return blobData, nil
}

type countingReader struct {
	r io.Reader
	n *int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	*c.n += int64(n)
	return n, err
}

func restoreArchiveAssets(refs []Asset, workspaceID string, blobData map[string][]byte) ([]domain.StoredAsset, error) {
	assets := make([]domain.StoredAsset, 0, len(refs))
	seen := map[string]bool{}
	for _, ref := range refs {
		if ref.ID == "" || ref.MimeType == "" || seen[ref.ID] || ref.Size < 0 || ref.Blob != "blobs/"+ref.SHA256 || len(ref.SHA256) != 64 {
			return nil, invalidArchive("invalid asset manifest")
		}
		data, ok := blobData[ref.Blob]
		if !ok || int64(len(data)) != ref.Size || archiveHash(data) != ref.SHA256 {
			return nil, invalidArchive("asset checksum mismatch")
		}
		seen[ref.ID] = true
		assets = append(assets, domain.StoredAsset{
			ID: ref.ID, WorkspaceID: workspaceID, MimeType: ref.MimeType, Data: data, ByteSize: ref.Size, CreatedAt: ref.CreatedAt,
		})
	}
	return assets, nil
}

func restoreArchiveAssetsDecoded(refs []Asset, workspaceID string, blobData map[string]decodedBlob) ([]domain.StoredAsset, error) {
	assets := make([]domain.StoredAsset, 0, len(refs))
	seen := map[string]bool{}
	for _, ref := range refs {
		if ref.ID == "" || ref.MimeType == "" || seen[ref.ID] || ref.Size <= 0 || ref.Blob != "blobs/"+ref.SHA256 || len(ref.SHA256) != 64 {
			return nil, invalidArchive("invalid asset manifest")
		}
		blob, ok := blobData[ref.Blob]
		if !ok || blob.size != ref.Size || blob.sha != ref.SHA256 {
			return nil, invalidArchive("asset checksum mismatch")
		}
		if _, err := domain.ValidateAssetHeader(ref.ID, workspaceID, ref.MimeType, blob.head, ref.Size); err != nil {
			return nil, invalidArchive("invalid asset payload")
		}
		seen[ref.ID] = true
		stored := domain.StoredAsset{
			ID:          ref.ID,
			WorkspaceID: workspaceID,
			MimeType:    ref.MimeType,
			ByteSize:    ref.Size,
			CreatedAt:   ref.CreatedAt,
		}
		if blob.inlineData != nil {
			stored.Data = blob.inlineData
		} else {
			stored.BlobSHA256 = ref.SHA256
		}
		assets = append(assets, stored)
	}
	return assets, nil
}

func restoreArchiveEnvelopeDecoded(value WorkspaceEnvelope, blobData map[string]decodedBlob) (domain.WorkspaceEnvelope, error) {
	assets, err := restoreArchiveAssetsDecoded(value.Assets, value.Project.ID, blobData)
	if err != nil {
		return domain.WorkspaceEnvelope{}, err
	}
	return domain.WorkspaceEnvelope{Project: value.Project, Assets: assets, NoteInstances: value.NoteInstances}, nil
}

func normalizeArchiveNotes(notes []domain.Note) []domain.Note {
	if len(notes) == 0 {
		return notes
	}
	out := make([]domain.Note, len(notes))
	copy(out, notes)
	for i := range out {
		out[i].Kind = domain.NormalizeNoteKind(out[i].Kind)
	}
	return out
}

func normalizeArchiveTagProperties(props []domain.TagProperty) []domain.TagProperty {
	if len(props) == 0 {
		return props
	}
	out := make([]domain.TagProperty, len(props))
	copy(out, props)
	for i := range out {
		if len(out[i].Config) == 0 {
			out[i].Config = json.RawMessage("{}")
		}
	}
	return out
}

func normalizeArchiveTagViews(views []domain.TagView) []domain.TagView {
	if len(views) == 0 {
		return views
	}
	out := make([]domain.TagView, len(views))
	copy(out, views)
	for i := range out {
		if out[i].HiddenColumns == nil {
			out[i].HiddenColumns = []string{}
		}
		if out[i].CardOrder == nil {
			out[i].CardOrder = map[string][]string{}
		}
		if len(out[i].DisplayConfig) == 0 {
			out[i].DisplayConfig = json.RawMessage("{}")
		}
	}
	return out
}

func buildBackupFromDecodedArchive(manifest Manifest, blobData map[string]decodedBlob) (domain.LibraryBackup, error) {
	result := domain.LibraryBackup{
		Format:             domain.LibraryBackupFormat,
		Version:            manifest.Version,
		GeneratedAt:        manifest.GeneratedAt,
		Notes:              normalizeArchiveNotes(manifest.Notes),
		NoteRevisions:      manifest.NoteRevisions,
		Tags:               manifest.Tags,
		NoteTags:           manifest.NoteTags,
		NoteHighlights:     manifest.NoteHighlights,
		NoteTranscripts:    manifest.NoteTranscripts,
		TagProperties:      normalizeArchiveTagProperties(manifest.TagProperties),
		CardPropertyValues: manifest.CardPropertyValues,
		TagViews:           normalizeArchiveTagViews(manifest.TagViews),
		Workspaces:         make([]domain.WorkspaceEnvelope, 0, len(manifest.Workspaces)),
		Trash:              make([]domain.TrashRecord, 0, len(manifest.Trash)),
		Redirects:          manifest.Redirects,
		MapCanvas:          manifest.MapCanvas,
	}
	for _, ws := range manifest.Workspaces {
		envelope, err := restoreArchiveEnvelopeDecoded(ws, blobData)
		if err != nil {
			return domain.LibraryBackup{}, err
		}
		result.Workspaces = append(result.Workspaces, envelope)
	}
	for _, record := range manifest.Trash {
		envelope, err := restoreArchiveEnvelopeDecoded(record.Payload, blobData)
		if err != nil {
			return domain.LibraryBackup{}, err
		}
		result.Trash = append(result.Trash, domain.TrashRecord{
			ID: record.ID, ParentID: record.ParentID, Title: record.Title, DeletedAt: record.DeletedAt,
			TrashGroupID: record.TrashGroupID, Payload: envelope,
		})
	}
	return result, nil
}

func buildBackupFromLegacyArchive(rawJSON []byte, blobData map[string][]byte) (domain.LibraryBackup, error) {
	var manifest legacyManifest
	if err := json.Unmarshal(rawJSON, &manifest); err != nil {
		return domain.LibraryBackup{}, invalidArchive("invalid legacy backup manifest")
	}
	if len(manifest.Categories) == 0 {
		return domain.LibraryBackup{}, invalidArchive("legacy backup missing categories")
	}
	categoryIDs := map[string]bool{}
	for _, cat := range manifest.Categories {
		if cat.ID == "" || cat.Title == "" || categoryIDs[cat.ID] {
			return domain.LibraryBackup{}, invalidArchive("invalid legacy category")
		}
		categoryIDs[cat.ID] = true
	}
	if !categoryIDs[domain.UncategorizedCategoryID] {
		return domain.LibraryBackup{}, invalidArchive("legacy backup missing default category")
	}

	occupied := map[string]bool{}
	for _, ws := range manifest.Workspaces {
		occupied[ws.Project.ID] = true
	}
	for _, tr := range manifest.Trash {
		occupied[tr.ID] = true
	}

	redirects := make([]domain.CategoryRedirect, 0, len(manifest.Categories))
	redirectMap := map[string]string{}
	convertedRoots := make([]domain.WorkspaceEnvelope, 0, len(manifest.Categories))
	emptyCanvas := domain.CanvasSnapshot{
		Format:  "excalidraw",
		Version: 1,
		Data:    json.RawMessage(`{"elements":[],"appState":{},"files":{}}`),
	}

	for idx, cat := range manifest.Categories {
		if cat.ID == domain.UncategorizedCategoryID {
			continue
		}
		targetID := cat.ID
		if occupied[targetID] {
			prefix := cat.ID
			if len(prefix) > 80 {
				prefix = prefix[:80]
			}
			for n := 0; ; n++ {
				suffix := ""
				if n > 0 {
					suffix = fmt.Sprintf("-%d", n)
				}
				candidate := fmt.Sprintf("cat-%d%s-%s", idx+1, suffix, prefix)
				if !occupied[candidate] && !categoryIDs[candidate] {
					targetID = candidate
					break
				}
			}
		}
		occupied[targetID] = true
		redirectMap[cat.ID] = targetID
		redirects = append(redirects, domain.CategoryRedirect{
			LegacyCategoryID: cat.ID,
			WorkspaceID:      targetID,
		})
		convertedRoots = append(convertedRoots, domain.WorkspaceEnvelope{
			Project: domain.Workspace{
				WorkspaceSummary: domain.WorkspaceSummary{
					ID:        targetID,
					ParentID:  nil,
					Title:     cat.Title,
					CreatedAt: cat.CreatedAt,
					UpdatedAt: cat.UpdatedAt,
					Version:   1,
				},
				Canvas:        emptyCanvas,
				CanvasVersion: 1,
			},
			Assets: []domain.StoredAsset{},
		})
	}

	result := domain.LibraryBackup{
		Format:      domain.LibraryBackupFormat,
		Version:     Version,
		GeneratedAt: manifest.GeneratedAt,
		Notes:       normalizeArchiveNotes(manifest.Notes),
		Workspaces:  make([]domain.WorkspaceEnvelope, 0, len(convertedRoots)+len(manifest.Workspaces)),
		Trash:       make([]domain.TrashRecord, 0, len(manifest.Trash)),
		Redirects:   redirects,
	}
	result.Workspaces = append(result.Workspaces, convertedRoots...)

	resolveLegacyParent := func(catID string) (*string, bool) {
		if catID == domain.UncategorizedCategoryID {
			return nil, true
		}
		mapped, ok := redirectMap[catID]
		if !ok {
			return nil, false
		}
		return &mapped, true
	}

	for _, ws := range manifest.Workspaces {
		if !categoryIDs[ws.Project.CategoryID] {
			return domain.LibraryBackup{}, invalidArchive("workspace references unknown legacy category")
		}
		parentID, _ := resolveLegacyParent(ws.Project.CategoryID)
		project := ws.Project.Workspace
		project.ParentID = parentID
		if manifest.Version == 2 {
			var err error
			project.Canvas, _, _, err = domain.ScrubRetiredSnapshot(project.Canvas)
			if err != nil {
				return domain.LibraryBackup{}, invalidArchive("invalid canvas snapshot")
			}
		}
		assets, err := restoreArchiveAssets(ws.Assets, project.ID, blobData)
		if err != nil {
			return domain.LibraryBackup{}, err
		}
		result.Workspaces = append(result.Workspaces, domain.WorkspaceEnvelope{
			Project:       project,
			Assets:        assets,
			NoteInstances: ws.NoteInstances,
		})
	}

	for _, record := range manifest.Trash {
		parentID, _ := resolveLegacyParent(record.CategoryID)
		project := record.Payload.Project.Workspace
		project.ParentID = parentID
		if manifest.Version == 2 {
			var err error
			project.Canvas, _, _, err = domain.ScrubRetiredSnapshot(project.Canvas)
			if err != nil {
				return domain.LibraryBackup{}, invalidArchive("invalid canvas snapshot")
			}
		}
		assets, err := restoreArchiveAssets(record.Payload.Assets, project.ID, blobData)
		if err != nil {
			return domain.LibraryBackup{}, err
		}
		result.Trash = append(result.Trash, domain.TrashRecord{
			ID:        record.ID,
			ParentID:  parentID,
			Title:     record.Title,
			DeletedAt: record.DeletedAt,
			Payload: domain.WorkspaceEnvelope{
				Project:       project,
				Assets:        assets,
				NoteInstances: record.Payload.NoteInstances,
			},
		})
	}

	return result, nil
}
