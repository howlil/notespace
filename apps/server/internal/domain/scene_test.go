package domain

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestParseScenePreservesAndCountsNativeMindmaps(t *testing.T) {
	mindmapOnlyData := json.RawMessage(`{
		"elements": [],
		"appState": {},
		"files": {},
		"notespaceDiagrams": [{"id":"diag-1"}],
		"notespaceMindmaps": [
			{
				"id": "mm-1",
				"version": 1,
				"rootId": "node-root",
				"x": 120,
				"y": 80,
				"layout": "right",
				"edgeStyle": "bezier",
				"nodes": [
					{"id": "node-root", "parentId": null, "text": "Topic label", "order": 0},
					{"id": "node-child", "parentId": "node-root", "text": "Branch", "order": 0, "noteId": "note-1"}
				]
			}
		]
	}`)

	parsed, err := ParseScene(CanvasSnapshot{
		Format:  "excalidraw",
		Version: 1,
		Data:    mindmapOnlyData,
	})
	if err != nil {
		t.Fatalf("ParseScene(mindmapOnlyData) error = %v", err)
	}
	if parsed.ActiveElementCount() != 1 {
		t.Fatalf("ActiveElementCount() = %d, want 1", parsed.ActiveElementCount())
	}
	if string(parsed.Snapshot().Data) != string(mindmapOnlyData) {
		t.Fatalf("Snapshot().Data modified:\ngot:  %s\nwant: %s", parsed.Snapshot().Data, mindmapOnlyData)
	}

	// Combine live/deleted Excalidraw elements with valid, empty, invalid, and duplicate mindmaps.
	mixedData := json.RawMessage(`{
		"elements": [
			{"id": "el-live", "isDeleted": false},
			{"id": "el-dead", "isDeleted": true}
		],
		"appState": {},
		"files": {},
		"notespaceMindmaps": [
			{
				"id": "mm-1",
				"version": 1,
				"rootId": "n-1",
				"x": 0,
				"y": 0,
				"layout": "balanced",
				"edgeStyle": "elbow",
				"nodes": [{"id": "n-1", "parentId": null, "text": "", "order": 0, "noteId": "note-1"}]
			},
			{
				"id": "mm-1",
				"version": 1,
				"rootId": "n-dup",
				"nodes": [{"id": "n-dup", "parentId": null, "text": "Duplicate ID", "order": 0}]
			},
			{
				"id": "mm-empty",
				"version": 1,
				"rootId": "n-empty",
				"nodes": []
			},
			{
				"id": "   ",
				"version": 1,
				"nodes": [{"id": "n-blank-id", "parentId": null, "text": "Blank ID", "order": 0}]
			},
			{
				"id": "mm-no-valid-node",
				"version": 1,
				"nodes": [{"id": "  ", "parentId": null, "text": "Nameless node", "order": 0}]
			},
			{
				"id": "mm-2",
				"version": 1,
				"rootId": "n-2",
				"x": 20,
				"y": 40,
				"layout": "down",
				"edgeStyle": "bezier",
				"nodes": [{"id": "n-2", "parentId": null, "text": "Second map", "order": 0}]
			}
		]
	}`)
	mixed, err := ParseScene(CanvasSnapshot{
		Format:  "excalidraw",
		Version: 1,
		Data:    mixedData,
	})
	if err != nil {
		t.Fatalf("ParseScene(mixedData) error = %v", err)
	}
	// 1 live element + 2 unique valid non-empty mindmaps = 3.
	if mixed.ActiveElementCount() != 3 {
		t.Fatalf("mixed ActiveElementCount() = %d, want 3", mixed.ActiveElementCount())
	}

	// ParseSceneData should agree on active element count.
	parsedData, err := ParseSceneData(mixedData)
	if err != nil {
		t.Fatalf("ParseSceneData(mixedData) error = %v", err)
	}
	if parsedData.ActiveElementCount() != 3 {
		t.Fatalf("ParseSceneData ActiveElementCount() = %d, want 3", parsedData.ActiveElementCount())
	}
}

func TestParseSceneHandlesOptionalAndRejectsCorruptNativeMindmaps(t *testing.T) {
	for name, raw := range map[string]string{
		"null mindmaps":  `{"elements":[],"appState":{},"files":{},"notespaceMindmaps":null}`,
		"empty mindmaps": `{"elements":[],"appState":{},"files":{},"notespaceMindmaps":[]}`,
	} {
		t.Run(name, func(t *testing.T) {
			parsed, err := ParseScene(CanvasSnapshot{Format: "excalidraw", Version: 1, Data: json.RawMessage(raw)})
			if err != nil {
				t.Fatalf("ParseScene(%s) error = %v", name, err)
			}
			if parsed.ActiveElementCount() != 0 {
				t.Fatalf("ActiveElementCount() = %d, want 0", parsed.ActiveElementCount())
			}
		})
	}

	for name, raw := range map[string]string{
		"non-array mindmaps":       `{"elements":[],"appState":{},"files":{},"notespaceMindmaps":"invalid"}`,
		"scalar entry in mindmaps": `{"elements":[],"appState":{},"files":{},"notespaceMindmaps":[123]}`,
		"null entry in mindmaps":   `{"elements":[],"appState":{},"files":{},"notespaceMindmaps":[null]}`,
		"non-array nodes":          `{"elements":[],"appState":{},"files":{},"notespaceMindmaps":[{"id":"mm-1","nodes":"bad"}]}`,
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseScene(CanvasSnapshot{Format: "excalidraw", Version: 1, Data: json.RawMessage(raw)}); !errors.Is(err, ErrWorkspaceInvalid) {
				t.Fatalf("ParseScene(%s) error = %v, want ErrWorkspaceInvalid", name, err)
			}
		})
	}
}

func TestScrubRetiredSnapshotPreservesNativeMindmapsAndCountsThem(t *testing.T) {
	mindmapJSON := `[{"id":"mm-keep","version":1,"rootId":"n-1","x":10,"y":20,"layout":"right","edgeStyle":"bezier","nodes":[{"id":"n-1","parentId":null,"text":"Keep me","order":0,"noteId":"note-9"}]}]`

	// Case 1: Retired artifact is scrubbed while native mindmap stays untouched and counted.
	withRetired := CanvasSnapshot{
		Format:  "excalidraw",
		Version: 1,
		Data: json.RawMessage(`{
			"elements": [
				{"id": "retired-1", "isDeleted": false, "customData": {"notespaceNoteArtifact": {"noteId": "old"}}}
			],
			"appState": {},
			"files": {},
			"notespaceMindmaps": ` + mindmapJSON + `
		}`),
	}
	scrubbed, changed, count, err := ScrubRetiredSnapshot(withRetired)
	if err != nil {
		t.Fatalf("ScrubRetiredSnapshot(withRetired) error = %v", err)
	}
	if !changed {
		t.Fatal("expected changed = true when retired artifact is removed")
	}
	if count != 1 {
		t.Fatalf("elementCount = %d, want 1 (live native mindmap)", count)
	}
	if strings.Contains(string(scrubbed.Data), "notespaceNoteArtifact") {
		t.Fatalf("retired artifact survived scrub: %s", scrubbed.Data)
	}
	var decoded map[string]json.RawMessage
	if err := json.Unmarshal(scrubbed.Data, &decoded); err != nil {
		t.Fatalf("unmarshal scrubbed data: %v", err)
	}
	if string(decoded["notespaceMindmaps"]) != mindmapJSON {
		t.Fatalf("notespaceMindmaps altered by scrub:\ngot:  %s\nwant: %s", decoded["notespaceMindmaps"], mindmapJSON)
	}

	// Case 2: No retired artifacts -> unchanged, mindmap still counted and preserved.
	clean := CanvasSnapshot{
		Format:  "excalidraw",
		Version: 1,
		Data: json.RawMessage(`{
			"elements": [],
			"appState": {},
			"files": {},
			"notespaceMindmaps": ` + mindmapJSON + `
		}`),
	}
	kept, changed, count, err := ScrubRetiredSnapshot(clean)
	if err != nil {
		t.Fatalf("ScrubRetiredSnapshot(clean) error = %v", err)
	}
	if changed {
		t.Fatal("expected changed = false for clean snapshot")
	}
	if count != 1 {
		t.Fatalf("clean elementCount = %d, want 1", count)
	}
	if string(kept.Data) != string(clean.Data) {
		t.Fatalf("clean snapshot data changed unexpectedly")
	}
}
