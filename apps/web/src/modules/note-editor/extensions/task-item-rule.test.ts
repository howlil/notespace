import assert from "node:assert/strict";
import test from "node:test";
import { Extension, getSchema } from "@tiptap/core";
import TaskList from "@tiptap/extension-task-list";
import StarterKit from "@tiptap/starter-kit";
import { history, undo } from "@tiptap/pm/history";
import { type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { isValidNoteBlockId } from "../../../entities/note.ts";
import {
  applyTaskItemInputRule,
  NotespaceTaskItem,
  TASK_ITEM_INPUT_REGEX,
} from "./task-item-rule.ts";

const TestBlockIdExtension = Extension.create({
  name: "testBlockId",
  addGlobalAttributes() {
    return [
      {
        types: [
          "paragraph",
          "heading",
          "bulletList",
          "orderedList",
          "listItem",
          "taskList",
          "taskItem",
          "blockquote",
          "codeBlock",
        ],
        attributes: {
          blockId: { default: null },
        },
      },
    ];
  },
});

const schema = getSchema([
  StarterKit,
  TaskList,
  NotespaceTaskItem.configure({ nested: true }),
  TestBlockIdExtension,
]);

function createState(doc: ProseMirrorNode, selectionPos?: number): EditorState {
  const state = EditorState.create({
    schema,
    doc,
    plugins: [history()],
  });
  if (typeof selectionPos === "number") {
    return state.apply(state.tr.setSelection(TextSelection.create(state.doc, selectionPos)));
  }
  return state;
}

/**
 * Simulates Tiptap's InputRule execution when the final space is typed right after `prefixWithoutSpace`
 * at the current cursor position in `state`.
 */
function simulateTrailingSpaceInput(
  state: EditorState,
  trailingText = " ",
): { applied: boolean; state: EditorState } {
  const { from, to } = state.selection;
  const $from = state.doc.resolve(from);
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, "\0", "\0") + trailingText;
  const match = TASK_ITEM_INPUT_REGEX.exec(textBefore);
  if (!match) {
    return { applied: false, state };
  }

  const range = {
    from: from - (match[0].length - trailingText.length),
    to,
  };
  const tr = state.tr;
  const chainableState = Object.create(state, {
    tr: { value: tr, enumerable: true },
  }) as EditorState;

  const applied = applyTaskItemInputRule({
    state: chainableState,
    range,
    match,
  });

  if (!applied || tr.steps.length === 0) {
    return { applied: false, state };
  }

  return { applied: true, state: state.apply(tr) };
}

function collectBlockIds(doc: ProseMirrorNode): string[] {
  const ids: string[] = [];
  doc.descendants((node) => {
    if (typeof node.attrs?.blockId === "string" && node.attrs.blockId.length > 0) {
      ids.push(node.attrs.blockId);
    }
    return true;
  });
  return ids;
}

test("standalone paragraph converts [ ] , [x] , [X] , - [ ] , - [x] , - [X]  into taskList > taskItem", () => {
  const cases: Array<{ typed: string; expectedChecked: boolean }> = [
    { typed: "[ ]", expectedChecked: false },
    { typed: "[x]", expectedChecked: true },
    { typed: "[X]", expectedChecked: true },
    { typed: "- [ ]", expectedChecked: false },
    { typed: "- [x]", expectedChecked: true },
    { typed: "- [X]", expectedChecked: true },
  ];

  for (const { typed, expectedChecked } of cases) {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(
        { blockId: "blk_para_1" },
        schema.text(`${typed}buy milk`),
      ),
    ]);
    // Cursor right after `typed` (before `buy milk`)
    const initial = createState(doc, 1 + typed.length);
    const { applied, state: next } = simulateTrailingSpaceInput(initial);

    assert.equal(applied, true, `expected input rule to apply for "${typed} "`);
    assert.equal(next.doc.childCount, 1);

    const taskList = next.doc.child(0);
    assert.equal(taskList.type.name, "taskList");
    assert.equal(taskList.childCount, 1);

    const taskItem = taskList.child(0);
    assert.equal(taskItem.type.name, "taskItem");
    assert.equal(taskItem.attrs.checked, expectedChecked);
    assert.equal(taskItem.attrs.blockId, "blk_para_1");
    assert.equal(taskItem.child(0).type.name, "paragraph");
    assert.equal(taskItem.child(0).textContent, "buy milk");

    // Caret sits at start of taskItem paragraph (before "buy milk")
    assert.equal(next.selection.empty, true);
    assert.equal(next.selection.$from.parent.type.name, "paragraph");
    assert.equal(next.selection.$from.node(next.selection.$from.depth - 1).type.name, "taskItem");
    assert.equal(next.selection.$from.parentOffset, 0);

    // Every blockId is valid and unique
    const ids = collectBlockIds(next.doc);
    assert.equal(ids.length, 3);
    assert.equal(new Set(ids).size, 3);
    for (const id of ids) {
      assert.equal(isValidNoteBlockId(id), true);
    }

    // Single-step undo reverts cleanly back to the original paragraph
    let undone: EditorState | null = null;
    const didUndo = undo(next, (tr) => {
      undone = next.apply(tr);
    });
    assert.equal(didUndo, true);
    assert.ok(undone);
    assert.equal((undone as EditorState).doc.eq(initial.doc), true);
  }
});

test("sole bulletList > listItem converts [ ] , [x] , [X]  into taskList > taskItem preserving blockIds and text", () => {
  for (const [typed, expectedChecked] of [
    ["[ ]", false],
    ["[x]", true],
    ["[X]", true],
  ] as const) {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.bulletList.create({ blockId: "blk_ul_1" }, [
        schema.nodes.listItem.create({ blockId: "blk_li_1" }, [
          schema.nodes.paragraph.create(
            { blockId: "blk_p_1" },
            schema.text(`${typed}Source survives reload`),
          ),
        ]),
      ]),
    ]);
    // Positions: <bulletList>(0) <listItem>(1) <paragraph>(2) text starts at 3
    const initial = createState(doc, 3 + typed.length);
    const { applied, state: next } = simulateTrailingSpaceInput(initial);

    assert.equal(applied, true, `expected bulletList conversion for "${typed} "`);
    assert.equal(next.doc.childCount, 1);

    const taskList = next.doc.child(0);
    assert.equal(taskList.type.name, "taskList");
    assert.equal(taskList.attrs.blockId, "blk_ul_1");
    assert.equal(taskList.childCount, 1);

    const taskItem = taskList.child(0);
    assert.equal(taskItem.type.name, "taskItem");
    assert.equal(taskItem.attrs.checked, expectedChecked);
    assert.equal(taskItem.attrs.blockId, "blk_li_1");
    assert.equal(taskItem.child(0).attrs.blockId, "blk_p_1");
    assert.equal(taskItem.child(0).textContent, "Source survives reload");

    // Caret is inside taskItem > paragraph at offset 0
    assert.equal(next.selection.empty, true);
    assert.equal(next.selection.$from.parent.type.name, "paragraph");
    assert.equal(next.selection.$from.node(next.selection.$from.depth - 1).type.name, "taskItem");
    assert.equal(next.selection.$from.parentOffset, 0);

    // Undo restores the bulletList in one step
    let undone: EditorState | null = null;
    assert.equal(undo(next, (tr) => { undone = next.apply(tr); }), true);
    assert.ok(undone);
    assert.equal((undone as EditorState).doc.eq(initial.doc), true);
  }
});

test("middle item in multi-item bulletList splits cleanly into bulletList + taskList + bulletList", () => {
  const doc = schema.nodes.doc.create(null, [
    schema.nodes.bulletList.create({ blockId: "blk_ul" }, [
      schema.nodes.listItem.create({ blockId: "blk_li_0" }, [
        schema.nodes.paragraph.create({ blockId: "blk_p_0" }, schema.text("first")),
      ]),
      schema.nodes.listItem.create({ blockId: "blk_li_1" }, [
        schema.nodes.paragraph.create({ blockId: "blk_p_1" }, schema.text("[x]middle")),
      ]),
      schema.nodes.listItem.create({ blockId: "blk_li_2" }, [
        schema.nodes.paragraph.create({ blockId: "blk_p_2" }, schema.text("third")),
      ]),
    ]),
  ]);

  let targetPos = -1;
  doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.attrs.blockId === "blk_p_1") {
      targetPos = pos + 1 + 3; // after "[x]"
      return false;
    }
    return true;
  });
  assert.ok(targetPos > 0);

  const initial = createState(doc, targetPos);
  const { applied, state: next } = simulateTrailingSpaceInput(initial);

  assert.equal(applied, true);
  assert.equal(next.doc.childCount, 3);
  assert.equal(next.doc.child(0).type.name, "bulletList");
  assert.equal(next.doc.child(0).childCount, 1);
  assert.equal(next.doc.child(0).textContent, "first");

  assert.equal(next.doc.child(1).type.name, "taskList");
  assert.equal(next.doc.child(1).childCount, 1);
  assert.equal(next.doc.child(1).child(0).attrs.checked, true);
  assert.equal(next.doc.child(1).child(0).attrs.blockId, "blk_li_1");
  assert.equal(next.doc.child(1).child(0).textContent, "middle");

  assert.equal(next.doc.child(2).type.name, "bulletList");
  assert.equal(next.doc.child(2).childCount, 1);
  assert.equal(next.doc.child(2).textContent, "third");

  const ids = collectBlockIds(next.doc);
  assert.equal(new Set(ids).size, ids.length, "all blockIds after split must remain unique");

  assert.equal(next.selection.$from.parent.textContent, "middle");
  assert.equal(next.selection.$from.parentOffset, 0);
});

test("joins with adjacent taskList before and after when converting paragraph or bulletList", () => {
  const doc = schema.nodes.doc.create(null, [
    schema.nodes.taskList.create({ blockId: "blk_tl_before" }, [
      schema.nodes.taskItem.create({ blockId: "blk_ti_before", checked: false }, [
        schema.nodes.paragraph.create({ blockId: "blk_tp_before" }, schema.text("before")),
      ]),
    ]),
    schema.nodes.bulletList.create({ blockId: "blk_ul_mid" }, [
      schema.nodes.listItem.create({ blockId: "blk_li_mid" }, [
        schema.nodes.paragraph.create({ blockId: "blk_p_mid" }, schema.text("[ ]")),
      ]),
    ]),
    schema.nodes.taskList.create({ blockId: "blk_tl_after" }, [
      schema.nodes.taskItem.create({ blockId: "blk_ti_after", checked: true }, [
        schema.nodes.paragraph.create({ blockId: "blk_tp_after" }, schema.text("after")),
      ]),
    ]),
  ]);

  let targetPos = -1;
  doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.attrs.blockId === "blk_p_mid") {
      targetPos = pos + 1 + 3; // after "[ ]"
      return false;
    }
    return true;
  });

  const initial = createState(doc, targetPos);
  const { applied, state: next } = simulateTrailingSpaceInput(initial);

  assert.equal(applied, true);
  assert.equal(next.doc.childCount, 1);

  const mergedTaskList = next.doc.child(0);
  assert.equal(mergedTaskList.type.name, "taskList");
  assert.equal(mergedTaskList.childCount, 3);
  assert.equal(mergedTaskList.child(0).textContent, "before");
  assert.equal(mergedTaskList.child(1).attrs.checked, false);
  assert.equal(mergedTaskList.child(1).attrs.blockId, "blk_li_mid");
  assert.equal(mergedTaskList.child(1).textContent, "");
  assert.equal(mergedTaskList.child(2).textContent, "after");

  // Caret is inside the newly converted middle taskItem's paragraph
  assert.equal(next.selection.empty, true);
  assert.equal(next.selection.$from.node(next.selection.$from.depth - 1).attrs.blockId, "blk_li_mid");
  assert.equal(next.selection.$from.parentOffset, 0);
});

test("does not trigger inside codeBlock, with code mark, mid-paragraph, or inside existing taskItem", () => {
  // 1. Inside codeBlock
  const codeBlockDoc = schema.nodes.doc.create(null, [
    schema.nodes.codeBlock.create({ blockId: "blk_code" }, schema.text("[ ]")),
  ]);
  const codeBlockRes = simulateTrailingSpaceInput(createState(codeBlockDoc, 4));
  assert.equal(codeBlockRes.applied, false);

  // 2. Inside paragraph with code mark
  const codeMark = schema.marks.code.create();
  const codeMarkDoc = schema.nodes.doc.create(null, [
    schema.nodes.paragraph.create({ blockId: "blk_cm" }, schema.text("[ ]", [codeMark])),
  ]);
  const codeMarkRes = simulateTrailingSpaceInput(createState(codeMarkDoc, 4));
  assert.equal(codeMarkRes.applied, false);

  // 3. Mid-paragraph (not at start)
  const midDoc = schema.nodes.doc.create(null, [
    schema.nodes.paragraph.create({ blockId: "blk_mid" }, schema.text("hello [ ]")),
  ]);
  const midRes = simulateTrailingSpaceInput(createState(midDoc, 10));
  assert.equal(midRes.applied, false);

  // 4. Already inside taskItem primary paragraph
  const existingTaskDoc = schema.nodes.doc.create(null, [
    schema.nodes.taskList.create({ blockId: "blk_tl" }, [
      schema.nodes.taskItem.create({ blockId: "blk_ti", checked: false }, [
        schema.nodes.paragraph.create({ blockId: "blk_tp" }, schema.text("[x]")),
      ]),
    ]),
  ]);
  const existingTaskRes = simulateTrailingSpaceInput(createState(existingTaskDoc, 6));
  assert.equal(existingTaskRes.applied, false);
});

test("preserves nested children of listItem and works inside blockquote", () => {
  const doc = schema.nodes.doc.create(null, [
    schema.nodes.blockquote.create({ blockId: "blk_bq" }, [
      schema.nodes.bulletList.create({ blockId: "blk_ul" }, [
        schema.nodes.listItem.create({ blockId: "blk_li" }, [
          schema.nodes.paragraph.create({ blockId: "blk_p" }, schema.text("[x]parent")),
          schema.nodes.bulletList.create({ blockId: "blk_sub_ul" }, [
            schema.nodes.listItem.create({ blockId: "blk_sub_li" }, [
              schema.nodes.paragraph.create({ blockId: "blk_sub_p" }, schema.text("nested child")),
            ]),
          ]),
        ]),
      ]),
    ]),
  ]);

  let targetPos = -1;
  doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.attrs.blockId === "blk_p") {
      targetPos = pos + 1 + 3;
      return false;
    }
    return true;
  });

  const initial = createState(doc, targetPos);
  const { applied, state: next } = simulateTrailingSpaceInput(initial);

  assert.equal(applied, true);
  const bq = next.doc.child(0);
  assert.equal(bq.type.name, "blockquote");
  const taskList = bq.child(0);
  assert.equal(taskList.type.name, "taskList");
  const taskItem = taskList.child(0);
  assert.equal(taskItem.type.name, "taskItem");
  assert.equal(taskItem.attrs.checked, true);
  assert.equal(taskItem.childCount, 2);
  assert.equal(taskItem.child(0).textContent, "parent");
  assert.equal(taskItem.child(1).type.name, "bulletList");
  assert.equal(taskItem.child(1).textContent, "nested child");
});

test("first and last items of multi-item bulletList split cleanly and preserve empty-line typing flow", () => {
  // First item with empty trailing text (typical typing: "- " -> "[ ] " -> "buy milk")
  const firstDoc = schema.nodes.doc.create(null, [
    schema.nodes.bulletList.create({ blockId: "blk_ul_fl" }, [
      schema.nodes.listItem.create({ blockId: "blk_li_first" }, [
        schema.nodes.paragraph.create({ blockId: "blk_p_first" }, schema.text("[ ]")),
      ]),
      schema.nodes.listItem.create({ blockId: "blk_li_second" }, [
        schema.nodes.paragraph.create({ blockId: "blk_p_second" }, schema.text("keep bullet")),
      ]),
    ]),
  ]);

  const firstRes = simulateTrailingSpaceInput(createState(firstDoc, 6));
  assert.equal(firstRes.applied, true);
  assert.equal(firstRes.state.doc.childCount, 2);
  assert.equal(firstRes.state.doc.child(0).type.name, "taskList");
  assert.equal(firstRes.state.doc.child(1).type.name, "bulletList");
  assert.equal(firstRes.state.doc.child(1).attrs.blockId, "blk_ul_fl");

  // Typing immediately after conversion inserts text into the new taskItem paragraph
  const typedState = firstRes.state.apply(firstRes.state.tr.insertText("buy milk"));
  assert.equal(typedState.doc.child(0).child(0).textContent, "buy milk");

  // Last item conversion
  const lastDoc = schema.nodes.doc.create(null, [
    schema.nodes.bulletList.create({ blockId: "blk_ul_last" }, [
      schema.nodes.listItem.create({ blockId: "blk_li_a" }, [
        schema.nodes.paragraph.create({ blockId: "blk_p_a" }, schema.text("first bullet")),
      ]),
      schema.nodes.listItem.create({ blockId: "blk_li_b" }, [
        schema.nodes.paragraph.create({ blockId: "blk_p_b" }, schema.text("[X]")),
      ]),
    ]),
  ]);

  let lastPos = -1;
  lastDoc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.attrs.blockId === "blk_p_b") {
      lastPos = pos + 1 + 3;
      return false;
    }
    return true;
  });

  const lastRes = simulateTrailingSpaceInput(createState(lastDoc, lastPos));
  assert.equal(lastRes.applied, true);
  assert.equal(lastRes.state.doc.childCount, 2);
  assert.equal(lastRes.state.doc.child(0).type.name, "bulletList");
  assert.equal(lastRes.state.doc.child(0).attrs.blockId, "blk_ul_last");
  assert.equal(lastRes.state.doc.child(1).type.name, "taskList");
  assert.equal(lastRes.state.doc.child(1).child(0).attrs.checked, true);
  assert.equal(lastRes.state.doc.child(1).child(0).attrs.blockId, "blk_li_b");

  // Does not break orderedList
  const olDoc = schema.nodes.doc.create(null, [
    schema.nodes.orderedList.create({ blockId: "blk_ol" }, [
      schema.nodes.listItem.create({ blockId: "blk_ol_li" }, [
        schema.nodes.paragraph.create({ blockId: "blk_ol_p" }, schema.text("[ ]")),
      ]),
    ]),
  ]);
  const olRes = simulateTrailingSpaceInput(createState(olDoc, 6));
  assert.equal(olRes.applied, false);
});

test("NotespaceTaskItem replaces default TaskItem input rule with TASK_ITEM_INPUT_REGEX", () => {
  const configured = NotespaceTaskItem.configure({ nested: true });
  const addInputRules = configured.config.addInputRules;
  assert.equal(typeof addInputRules, "function");
  const rules = addInputRules!.call({
    name: "taskItem",
    options: {
      nested: true,
      HTMLAttributes: {},
      taskListTypeName: "taskList",
    },
    storage: {},
    editor: {} as never,
    type: schema.nodes.taskItem,
    parent: undefined,
  } as never);
  assert.equal(rules.length, 1);
  assert.equal(rules[0].find, TASK_ITEM_INPUT_REGEX);
});
