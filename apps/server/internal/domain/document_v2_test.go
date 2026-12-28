package domain

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestParseDocumentV2ValidatesAllNodeTypesAndRejectsUnsafeInputs(t *testing.T) {
	fullDoc := `{
		"type": "doc",
		"version": 2,
		"content": [
			{"type":"heading","attrs":{"blockId":"h1","level":1,"bgColor":"#fff","textColor":"#111"},"content":[
				{"type":"text","text":"Title ","marks":[{"type":"bold"},{"type":"italic"},{"type":"underline"},{"type":"strike"},{"type":"textColor","attrs":{"color":"blue"}},{"type":"highlight","attrs":{"tone":"yellow"}}]},
				{"type":"inlineMath","attrs":{"latex":"E=mc^2"}}
			]},
			{"type":"paragraph","attrs":{"blockId":"p1","textAlign":"center"},"content":[
				{"type":"text","text":"See "},
				{"type":"text","text":"ext","marks":[{"type":"link","attrs":{"href":"https://example.com/docs","target":"_blank"}}]},
				{"type":"hardBreak"},
				{"type":"noteReference","attrs":{"targetType":"block","targetId":"note-2","targetBlockId":"blk-9","label":"Section 9"}},
				{"type":"noteReference","attrs":{"targetType":"workspace","targetId":"ws-1","label":"Board"}},
				{"type":"noteReference","attrs":{"targetType":"date","targetId":"note-j1","date":"2026-12-01","label":"Dec 1"}}
			]},
			{"type":"bulletList","attrs":{"blockId":"bl1"},"content":[
				{"type":"listItem","attrs":{"blockId":"li1"},"content":[{"type":"paragraph","attrs":{"blockId":"lip1"},"content":[{"type":"text","text":"bullet"}]}]}
			]},
			{"type":"orderedList","attrs":{"blockId":"ol1","start":2,"listStyle":"lower-alpha"},"content":[
				{"type":"listItem","attrs":{"blockId":"oli1"},"content":[{"type":"paragraph","attrs":{"blockId":"olip1"},"content":[{"type":"text","text":"second"}]}]}
			]},
			{"type":"taskList","attrs":{"blockId":"tl1"},"content":[
				{"type":"taskItem","attrs":{"blockId":"ti1","checked":true},"content":[{"type":"paragraph","attrs":{"blockId":"tip1"},"content":[{"type":"text","text":"done"}]}]}
			]},
			{"type":"toggle","attrs":{"blockId":"tg1","open":true,"headingLevel":2},"content":[
				{"type":"toggleSummary","content":[{"type":"text","text":"Summary"}]},
				{"type":"toggleContent","content":[{"type":"paragraph","attrs":{"blockId":"tgp1"},"content":[{"type":"text","text":"Body"}]}]}
			]},
			{"type":"blockquote","attrs":{"blockId":"bq1","calloutTone":"warning","bgColor":"#fef3c7"},"content":[
				{"type":"paragraph","attrs":{"blockId":"bqp1"},"content":[{"type":"text","text":"Careful"}]}
			]},
			{"type":"horizontalRule","attrs":{"blockId":"hr1"}},
			{"type":"codeBlock","attrs":{"blockId":"cb1","language":"go","wrap":true},"content":[{"type":"text","text":"fmt.Println(1)"}]},
			{"type":"mathBlock","attrs":{"blockId":"mb1","latex":"\\sum_{i=1}^n i"}},
			{"type":"mermaidBlock","attrs":{"blockId":"mm1","source":"graph TD; A-->B;","viewMode":"split"}},
			{"type":"table","attrs":{"blockId":"tb1","headerColumn":true},"content":[
				{"type":"tableRow","content":[
					{"type":"tableHeader","attrs":{"colspan":1,"rowspan":1,"colwidth":[120],"backgroundColor":"#eee","textAlign":"left"},"content":[
						{"type":"paragraph","attrs":{"blockId":"thp1"},"content":[{"type":"text","text":"Col"}]}
					]}
				]},
				{"type":"tableRow","content":[
					{"type":"tableCell","content":[
						{"type":"paragraph","attrs":{"blockId":"tdp1"},"content":[{"type":"text","text":"Val"}]}
					]}
				]}
			]},
			{"type":"imageBlock","attrs":{"blockId":"im1","src":"/api/workspaces/w1/assets/a1","alt":"diagram","caption":"Fig 1","width":480,"assetId":"a1"}},
			{"type":"mediaBlock","attrs":{"blockId":"md1","mediaType":"pdf","src":"/api/workspaces/w1/assets/p1","title":"Paper.pdf","assetId":"p1","mimeType":"application/pdf","noteId":"note-src"}},
			{"type":"bookmarkBlock","attrs":{"blockId":"bm1","url":"https://example.org","title":"Example","description":"Desc","siteName":"Example"}},
			{"type":"embedBlock","attrs":{"blockId":"em1","targetType":"block","targetNoteId":"note-3","targetBlockId":"blk-3","label":"Embedded"}}
		]
	}`

	parsed, err := ParseDocument(json.RawMessage(fullDoc))
	if err != nil {
		t.Fatalf("valid full Doc JSON v2 rejected: %v", err)
	}
	if parsed.IsEmpty() {
		t.Fatal("full doc reported empty")
	}
	if summary := parsed.Summary(); summary.Label != "Title E=mc^2" {
		t.Fatalf("summary label = %q, want %q", summary.Label, "Title E=mc^2")
	}

	// Reject XSS URLs, invalid attrs, unknown nodes, and deep nesting.
	badCases := map[string]string{
		"javascript link":          `{"type":"doc","version":2,"content":[{"type":"paragraph","content":[{"type":"text","text":"x","marks":[{"type":"link","attrs":{"href":"JavaScript:alert(1)"}}]}]}]}`,
		"data link":                `{"type":"doc","version":2,"content":[{"type":"paragraph","content":[{"type":"text","text":"x","marks":[{"type":"link","attrs":{"href":"data:text/html,<script>"}}]}]}]}`,
		"vbscript image":           `{"type":"doc","version":2,"content":[{"type":"imageBlock","attrs":{"src":"vbscript:msgbox(1)"}}]}`,
		"javascript media":         `{"type":"doc","version":2,"content":[{"type":"mediaBlock","attrs":{"mediaType":"video","src":"javascript:void(0)"}}]}`,
		"file bookmark":            `{"type":"doc","version":2,"content":[{"type":"bookmarkBlock","attrs":{"url":"file:///etc/passwd"}}]}`,
		"heading level 0":          `{"type":"doc","version":2,"content":[{"type":"heading","attrs":{"level":0}}]}`,
		"heading level 7":          `{"type":"doc","version":2,"content":[{"type":"heading","attrs":{"level":7}}]}`,
		"invalid calloutTone":      `{"type":"doc","version":2,"content":[{"type":"blockquote","attrs":{"calloutTone":"evil"}}]}`,
		"invalid mediaType":        `{"type":"doc","version":2,"content":[{"type":"mediaBlock","attrs":{"mediaType":"exe","src":"/assets/x"}}]}`,
		"invalid blockId chars":    `{"type":"doc","version":2,"content":[{"type":"paragraph","attrs":{"blockId":"bad/id"}}]}`,
		"blockId too long":         `{"type":"doc","version":2,"content":[{"type":"paragraph","attrs":{"blockId":"` + strings.Repeat("a", 129) + `"}}]}`,
		"unknown block node":       `{"type":"doc","version":2,"content":[{"type":"script"}]}`,
		"unknown inline node":      `{"type":"doc","version":2,"content":[{"type":"paragraph","content":[{"type":"html"}]}]}`,
		"unknown mark":             `{"type":"doc","version":2,"content":[{"type":"paragraph","content":[{"type":"text","text":"x","marks":[{"type":"onclick"}]}]}]}`,
		"toggle missing summary":   `{"type":"doc","version":2,"content":[{"type":"toggle","attrs":{"open":false},"content":[{"type":"toggleContent","content":[]}]}]}`,
		"embed invalid targetType": `{"type":"doc","version":2,"content":[{"type":"embedBlock","attrs":{"targetType":"workspace","targetNoteId":"n1"}}]}`,
		"nul in attr":              `{"type":"doc","version":2,"content":[{"type":"codeBlock","attrs":{"language":"go\u0000"}}]}`,
	}
	for name, raw := range badCases {
		if _, err := ParseDocument(json.RawMessage(raw)); !errors.Is(err, ErrNoteInvalid) {
			t.Errorf("%s: got err=%v, want ErrNoteInvalid", name, err)
		}
	}

	// Deep nesting (> MaxDocumentDepth = 64) must be rejected.
	deep := `{"type":"paragraph","content":[{"type":"text","text":"leaf"}]}`
	for i := 0; i < MaxDocumentDepth+2; i++ {
		deep = `{"type":"blockquote","content":[` + deep + `]}`
	}
	deepDoc := `{"type":"doc","version":2,"content":[` + deep + `]}`
	if _, err := ParseDocument(json.RawMessage(deepDoc)); !errors.Is(err, ErrNoteInvalid) {
		t.Fatalf("deeply nested doc error = %v, want ErrNoteInvalid", err)
	}
}

func TestConvertMarkdownToDocV2Fidelity(t *testing.T) {
	md := strings.Join([]string{
		"# Heading One ^h-one",
		"",
		"Paragraph with **bold**, *italic*, ~~strike~~, `code`, <u>under</u>, <mark data-tone=\"blue\">hi</mark>, <span data-color=\"red\">red</span>, and $a^2+b^2$ ^p-fmt",
		"",
		"- bullet item",
		"  - nested bullet",
		"",
		"3. ordered third",
		"4. ordered fourth",
		"",
		"- [ ] open task [Dec 1](/cards/j-1?journalDate=2026-12-01) ^t-open",
		"- [x] done task @2026-12-02 ^t-done",
		"",
		"<details open>",
		"<summary><h2>Toggle Heading</h2></summary>",
		"",
		"Inside toggle",
		"",
		"</details>",
		"",
		"> [!tip]",
		"> Remember invariants",
		"",
		"---",
		"",
		"```go",
		"x := 1",
		"```",
		"",
		"```mermaid",
		"graph LR; A-->B",
		"```",
		"",
		"$$",
		"\\int_0^1 x\\,dx",
		"$$",
		"",
		"| Name | Value |",
		"| :--- | ---: |",
		"| Alpha | 42 |",
		"",
		"![Diagram](/api/workspaces/ws-1/assets/asset-7)",
		"",
		"[pdf: Spec.pdf](/api/workspaces/ws-1/assets/pdf-9)",
		"",
		"![Embedded Card](/cards/note-embed?blockId=blk-e1)",
		"",
		"Link to [Card](/cards/note-link?blockId=blk-l1) and [Board](/workspaces/ws-9) and [Unsafe](javascript:alert(1))",
	}, "\n")

	raw, err := ConvertMarkdownToDocV2(md)
	if err != nil {
		t.Fatalf("ConvertMarkdownToDocV2 failed: %v", err)
	}
	parsed, err := ParseDocument(raw)
	if err != nil {
		t.Fatalf("converted Doc JSON v2 failed validation: %v\n%s", err, raw)
	}

	rawStr := string(raw)
	for _, want := range []string{
		`"version":2`,
		`"blockId":"h-one"`,
		`"blockId":"p-fmt"`,
		`"blockId":"t-open"`,
		`"blockId":"t-done"`,
		`"type":"bold"`,
		`"type":"italic"`,
		`"type":"strike"`,
		`"type":"code"`,
		`"type":"underline"`,
		`"type":"highlight"`,
		`"tone":"blue"`,
		`"type":"textColor"`,
		`"color":"red"`,
		`"type":"inlineMath"`,
		`"start":3`,
		`"type":"taskList"`,
		`"type":"toggle"`,
		`"headingLevel":2`,
		`"open":true`,
		`"calloutTone":"tip"`,
		`"type":"horizontalRule"`,
		`"type":"codeBlock"`,
		`"language":"go"`,
		`"type":"mermaidBlock"`,
		`"type":"mathBlock"`,
		`"type":"table"`,
		`"textAlign":"right"`,
		`"type":"imageBlock"`,
		`"assetId":"asset-7"`,
		`"type":"mediaBlock"`,
		`"mediaType":"pdf"`,
		`"assetId":"pdf-9"`,
		`"type":"embedBlock"`,
		`"targetNoteId":"note-embed"`,
		`"targetBlockId":"blk-e1"`,
		`"targetType":"workspace"`,
		`"targetId":"ws-9"`,
	} {
		if !strings.Contains(rawStr, want) {
			t.Errorf("converted doc missing %s:\n%s", want, rawStr)
		}
	}
	if strings.Contains(rawStr, "javascript:") {
		t.Fatalf("unsafe javascript: URL leaked into Doc JSON v2: %s", rawStr)
	}
	if !PreservesAuthoredAlnum(SummarizeDocument(json.RawMessage(`{"type":"markdown","text":`+mustQuote(md)+`}`)).PlainText, AuthoredTextV2(raw)) {
		t.Fatalf("conversion lost authored alphanumeric text:\n%s", rawStr)
	}

	// Verify UpgradeDocumentToV2 handles v2 pass-through, markdown, and legacy ProseMirror v1.
	same, changed, err := UpgradeDocumentToV2(raw)
	if err != nil || changed || string(same) != string(raw) {
		t.Fatalf("UpgradeDocumentToV2(v2) = changed=%v err=%v", changed, err)
	}
	legacyV1 := json.RawMessage(`{"type":"doc","content":[{"type":"heading","attrs":{"level":1,"blockId":"old-1"},"content":[{"type":"text","text":"Legacy V1"}]}]}`)
	upgradedV1, changed, err := UpgradeDocumentToV2(legacyV1)
	if err != nil || !changed || !IsDocV2(upgradedV1) || !strings.Contains(string(upgradedV1), `"blockId":"old-1"`) {
		t.Fatalf("UpgradeDocumentToV2(legacyV1) = %s changed=%v err=%v", upgradedV1, changed, err)
	}
	_ = parsed
}

func TestExtractNoteReferencesDocV2BlockCoordinatesAndCodeExclusion(t *testing.T) {
	doc := json.RawMessage(`{
		"type": "doc",
		"version": 2,
		"content": [
			{"type":"paragraph","attrs":{"blockId":"src-p1"},"content":[
				{"type":"text","text":"Ref "},
				{"type":"noteReference","attrs":{"targetType":"block","targetId":"note-a","targetBlockId":"tgt-b1","label":"Block A"}},
				{"type":"text","text":" and "},
				{"type":"text","text":"Card B","marks":[{"type":"link","attrs":{"href":"/cards/note-b?blockId=tgt-b2"}}]},
				{"type":"text","text":" and "},
				{"type":"text","text":"ignored code","marks":[{"type":"code"},{"type":"link","attrs":{"href":"/cards/note-ignored"}}]}
			]},
			{"type":"embedBlock","attrs":{"blockId":"src-emb","targetType":"note","targetNoteId":"note-c","label":"Card C"}},
			{"type":"mediaBlock","attrs":{"blockId":"src-med","mediaType":"pdf","src":"/api/workspaces/w1/assets/a1","title":"Source PDF","noteId":"note-d"}},
			{"type":"codeBlock","attrs":{"blockId":"src-code","language":"md"},"content":[{"type":"text","text":"[nope](/cards/note-ignored)"}]}
		]
	}`)

	if _, err := ParseDocument(doc); err != nil {
		t.Fatalf("ParseDocument failed: %v", err)
	}
	refs := ExtractNoteReferences(doc)
	if len(refs) != 4 {
		t.Fatalf("refs len = %d (%+v), want 4", len(refs), refs)
	}
	if refs[0].TargetNoteID != "note-a" || refs[0].Kind != BacklinkKindBlockRef || refs[0].SourceBlockID != "src-p1" || refs[0].TargetBlockID != "tgt-b1" {
		t.Fatalf("refs[0] = %+v", refs[0])
	}
	if refs[1].TargetNoteID != "note-b" || refs[1].Kind != BacklinkKindBlockRef || refs[1].SourceBlockID != "src-p1" || refs[1].TargetBlockID != "tgt-b2" {
		t.Fatalf("refs[1] = %+v", refs[1])
	}
	if refs[2].TargetNoteID != "note-c" || refs[2].Kind != BacklinkKindEmbed || refs[2].SourceBlockID != "src-emb" {
		t.Fatalf("refs[2] = %+v", refs[2])
	}
	if refs[3].TargetNoteID != "note-d" || refs[3].Kind != BacklinkKindLink || refs[3].SourceBlockID != "src-med" {
		t.Fatalf("refs[3] = %+v", refs[3])
	}
}

func TestJournalHelpersOnDocV2(t *testing.T) {
	jDoc := JournalDocV2("2026-12-05")
	if _, err := ParseDocument(jDoc); err != nil {
		t.Fatalf("JournalDocV2 invalid: %v", err)
	}
	dateStr, ok := ExtractJournalDateFromDocument(jDoc)
	if !ok || dateStr != "2026-12-05" {
		t.Fatalf("ExtractJournalDateFromDocument = %q %v", dateStr, ok)
	}
	if !IsJournalBodyEmpty(jDoc, "2026-12-05") {
		t.Fatal("fresh JournalDocV2 must report empty body")
	}

	filled, err := ConvertMarkdownToDocV2("# 2026-12-05\n\nWrote notes.")
	if err != nil {
		t.Fatal(err)
	}
	if IsJournalBodyEmpty(filled, "2026-12-05") {
		t.Fatal("journal with body must not report empty")
	}

	tasksDoc, err := ConvertMarkdownToDocV2(strings.Join([]string{
		"# Plan",
		"",
		"- [ ] Unscheduled task ^t0",
		"- [ ] Date ref [Dec 5](/cards/j-note-5?journalDate=2026-12-05) ^t1",
		"  - [x] Nested journal link [Day](/cards/j-note-6) ^t2",
		"- [ ] At token @2026-12-07 ^t3",
	}, "\n"))
	if err != nil {
		t.Fatal(err)
	}
	todos := ExtractDueTodosFromDocument("n1", "Plan", tasksDoc, map[string]string{
		"j-note-5": "2026-12-05",
		"j-note-6": "2026-12-06",
	})
	if len(todos) != 3 {
		t.Fatalf("todos len = %d (%+v), want 3", len(todos), todos)
	}
	if todos[0].TaskIndex != 1 || todos[0].BlockID != "t1" || todos[0].DueDate != "2026-12-05" || todos[0].Checked {
		t.Fatalf("todos[0] = %+v", todos[0])
	}
	if todos[1].TaskIndex != 2 || todos[1].BlockID != "t2" || todos[1].DueDate != "2026-12-06" || !todos[1].Checked {
		t.Fatalf("todos[1] = %+v", todos[1])
	}
	if todos[2].TaskIndex != 3 || todos[2].BlockID != "t3" || todos[2].DueDate != "2026-12-07" || todos[2].Checked {
		t.Fatalf("todos[2] = %+v", todos[2])
	}
}

func TestCloneDocumentV2WithNewBlockIDs(t *testing.T) {
	orig := json.RawMessage(`{
		"type": "doc",
		"version": 2,
		"content": [
			{"type":"heading","attrs":{"level":1,"blockId":"blk-h1"},"content":[{"type":"text","text":"Project Spec"}]},
			{"type":"paragraph","attrs":{"blockId":"blk-p1"},"content":[{"type":"text","text":"Details"}]},
			{"type":"bulletList","attrs":{"blockId":"blk-ul1"},"content":[
				{"type":"listItem","attrs":{"blockId":"blk-li1"},"content":[
					{"type":"paragraph","attrs":{"blockId":"blk-li-p1"},"content":[{"type":"text","text":"Item 1"}]}
				]}
			]}
		]
	}`)

	clonedRaw, err := CloneDocumentV2WithNewBlockIDs(orig)
	if err != nil {
		t.Fatalf("CloneDocumentV2WithNewBlockIDs failed: %v", err)
	}
	parsed, err := ParseDocument(clonedRaw)
	if err != nil {
		t.Fatalf("cloned doc failed ParseDocument: %v", err)
	}
	if summary := parsed.Summary(); summary.Label != "Project Spec (Copy)" {
		t.Fatalf("cloned label = %q, want %q", summary.Label, "Project Spec (Copy)")
	}
	oldIDs := map[string]bool{
		"blk-h1": true, "blk-p1": true, "blk-ul1": true, "blk-li1": true, "blk-li-p1": true,
	}
	seenNew := map[string]bool{}
	var walk func(nodes []DocNode)
	walk = func(nodes []DocNode) {
		for _, n := range nodes {
			if n.Attrs != nil {
				if id, ok := n.Attrs["blockId"].(string); ok && id != "" {
					if oldIDs[id] {
						t.Fatalf("cloned doc retained original blockId %q", id)
					}
					if seenNew[id] {
						t.Fatalf("cloned doc produced duplicate blockId %q", id)
					}
					seenNew[id] = true
				}
			}
			walk(n.Content)
		}
	}
	walk(parsed.Doc().Content)
	if len(seenNew) != len(oldIDs) {
		t.Fatalf("regenerated blockId count = %d, want %d", len(seenNew), len(oldIDs))
	}
}

func TestValidateDocumentV2RichTextMarksAndBlockAttrs(t *testing.T) {
	validDoc := json.RawMessage(`{
		"type": "doc",
		"version": 2,
		"content": [
			{
				"type": "heading",
				"attrs": {"blockId": "h-rich", "level": 2, "textAlign": "center", "lineHeight": "1.5", "indent": 1},
				"content": [
					{"type": "text", "text": "Rich Title", "marks": [{"type": "fontFamily", "attrs": {"family": "serif"}}, {"type": "fontSize", "attrs": {"size": "24px"}}]}
				]
			},
			{
				"type": "paragraph",
				"attrs": {"blockId": "p-rich", "textAlign": "justify", "lineHeight": "1.75", "indent": 2},
				"content": [
					{"type": "text", "text": "H"},
					{"type": "text", "text": "2", "marks": [{"type": "subscript"}]},
					{"type": "text", "text": "O and x"},
					{"type": "text", "text": "2", "marks": [{"type": "superscript"}]}
				]
			}
		]
	}`)
	if _, err := ParseDocument(validDoc); err != nil {
		t.Fatalf("expected rich-text Doc v2 to validate, got %v", err)
	}

	invalidCases := map[string]string{
		"bad fontSize":   `{"type":"doc","version":2,"content":[{"type":"paragraph","attrs":{"blockId":"b1"},"content":[{"type":"text","text":"x","marks":[{"type":"fontSize","attrs":{"size":"99px"}}]}]}]}`,
		"bad fontFamily": `{"type":"doc","version":2,"content":[{"type":"paragraph","attrs":{"blockId":"b1"},"content":[{"type":"text","text":"x","marks":[{"type":"fontFamily","attrs":{"family":"comic-sans"}}]}]}]}`,
		"bad lineHeight": `{"type":"doc","version":2,"content":[{"type":"paragraph","attrs":{"blockId":"b1","lineHeight":"3.5"},"content":[{"type":"text","text":"x"}]}]}`,
		"bad indent":     `{"type":"doc","version":2,"content":[{"type":"paragraph","attrs":{"blockId":"b1","indent":9},"content":[{"type":"text","text":"x"}]}]}`,
	}
	for name, raw := range invalidCases {
		if _, err := ParseDocument(json.RawMessage(raw)); err == nil {
			t.Errorf("%s: expected validation error, got nil", name)
		}
	}
}

func mustQuote(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}
