import { InputRule } from "@tiptap/core";
import TaskItem from "@tiptap/extension-task-item";
import { Fragment, type Mark, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState, TextSelection } from "@tiptap/pm/state";
import { canJoin } from "@tiptap/pm/transform";
import { generateBlockId, isValidNoteBlockId } from "../../../entities/note.ts";

/**
 * Matches `[ ] `, `[x] `, `[X] `, `[] `, and single-shot `- [ ] ` / `- [x] ` / `- [X] `
 * at the start of a paragraph.
 */
export const TASK_ITEM_INPUT_REGEX = /^\s*(?:[-+*]\s+)?\[([ xX]?)\]\s$/;

export interface TaskItemInputRuleParams {
  state: EditorState;
  range: { from: number; to: number };
  match: RegExpMatchArray;
  taskListTypeName?: string;
  taskItemTypeName?: string;
}

function readValidBlockId(node: ProseMirrorNode | null | undefined): string | null {
  const raw = node?.attrs?.blockId;
  return typeof raw === "string" && isValidNoteBlockId(raw) ? raw : null;
}

function hasCodeMarkInRange(
  doc: ProseMirrorNode,
  from: number,
  to: number,
  storedMarks: readonly Mark[] | null,
): boolean {
  if (storedMarks?.some((mark) => mark.type.spec.code)) {
    return true;
  }
  const $from = doc.resolve(from);
  if ($from.marks().some((mark) => mark.type.spec.code)) {
    return true;
  }
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (node.isText && node.marks.some((mark) => mark.type.spec.code)) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

/**
 * Applies the task-item conversion directly to `state.tr` in a single undoable transaction.
 *
 * Handles both:
 * - Case A: primary paragraph inside `bulletList > listItem` (typed as `- ` then `[ ] ` / `[x] ` / `[X] `)
 * - Case B: standalone paragraph outside a list item (typed directly as `[ ] ` / `[x] ` / `[X] ` or `- [ ] `)
 */
export function applyTaskItemInputRule({
  state,
  range,
  match,
  taskListTypeName = "taskList",
  taskItemTypeName = "taskItem",
}: TaskItemInputRuleParams): boolean {
  const { schema } = state;
  const taskListType = schema.nodes[taskListTypeName];
  const taskItemType = schema.nodes[taskItemTypeName];
  const paragraphType = schema.nodes.paragraph;
  if (!taskListType || !taskItemType || !paragraphType) {
    return false;
  }

  if (range.from < 0 || range.to < range.from || range.to > state.doc.content.size) {
    return false;
  }

  const $from = state.doc.resolve(range.from);
  const paraDepth = $from.depth;
  const paraNode = $from.parent;

  if (paraDepth < 1 || paraNode.type !== paragraphType || paraNode.type.spec.code) {
    return false;
  }
  if ($from.parentOffset !== 0) {
    return false;
  }
  if (hasCodeMarkInRange(state.doc, range.from, range.to, state.storedMarks)) {
    return false;
  }

  const paraStartContent = $from.start(paraDepth);
  const paraEndContent = $from.end(paraDepth);
  if (range.to > paraEndContent) {
    return false;
  }

  const deleteEndOffset = Math.min(Math.max(0, range.to - paraStartContent), paraNode.content.size);
  const remainingInline = paraNode.content.cut(deleteEndOffset);
  const checked = (match[1] ?? "").toLowerCase() === "x";

  const parentDepth = paraDepth - 1;
  const parentNode = $from.node(parentDepth);
  const indexInParent = $from.index(parentDepth);

  // Do not double-wrap the primary paragraph of an existing taskItem.
  if (parentNode.type === taskItemType && indexInParent === 0) {
    return false;
  }

  const { tr } = state;

  // Case A: primary paragraph inside `bulletList > listItem`
  const isPrimaryInBulletListItem =
    paraDepth >= 2
    && parentNode.type.name === "listItem"
    && indexInParent === 0
    && $from.node(paraDepth - 2).type.name === "bulletList";

  if (isPrimaryInBulletListItem) {
    const itemDepth = paraDepth - 1;
    const listDepth = paraDepth - 2;
    const containerDepth = listDepth - 1;

    const itemNode = $from.node(itemDepth);
    const listNode = $from.node(listDepth);
    const containerNode = $from.node(containerDepth);
    const itemIndex = $from.index(listDepth);
    const listIndexInContainer = $from.index(containerDepth);

    if (!containerNode.canReplaceWith(listIndexInContainer, listIndexInContainer + 1, taskListType)) {
      return false;
    }

    const beforeItems: ProseMirrorNode[] = [];
    const afterItems: ProseMirrorNode[] = [];
    listNode.forEach((child, _offset, idx) => {
      if (idx < itemIndex) beforeItems.push(child);
      else if (idx > itemIndex) afterItems.push(child);
    });

    const existingItemId = readValidBlockId(itemNode);
    const existingParaId = readValidBlockId(paraNode);
    const existingListId = readValidBlockId(listNode);

    const taskItemBlockId = existingItemId ?? existingParaId ?? generateBlockId();
    const newParaBlockId =
      existingParaId && existingParaId !== taskItemBlockId
        ? existingParaId
        : generateBlockId();
    const soleItem = beforeItems.length === 0 && afterItems.length === 0;
    const taskListBlockId =
      soleItem
      && existingListId
      && existingListId !== taskItemBlockId
      && existingListId !== newParaBlockId
        ? existingListId
        : generateBlockId();

    const newPara = paragraphType.create(
      { ...paraNode.attrs, blockId: newParaBlockId },
      remainingInline,
    );
    const extraChildren: ProseMirrorNode[] = [];
    for (let i = 1; i < itemNode.childCount; i += 1) {
      extraChildren.push(itemNode.child(i));
    }

    const taskItemContent = Fragment.from([newPara, ...extraChildren]);
    if (!taskItemType.validContent(taskItemContent)) {
      return false;
    }

    const taskItemNode = taskItemType.create(
      { blockId: taskItemBlockId, checked },
      taskItemContent,
    );
    const taskListNode = taskListType.create(
      { blockId: taskListBlockId },
      [taskItemNode],
    );

    const replacementNodes: ProseMirrorNode[] = [];
    let taskListOffset = 0;

    if (beforeItems.length > 0) {
      const beforeList = listNode.type.create(listNode.attrs, beforeItems);
      replacementNodes.push(beforeList);
      taskListOffset = beforeList.nodeSize;
    }

    replacementNodes.push(taskListNode);

    if (afterItems.length > 0) {
      const afterAttrs =
        beforeItems.length > 0
          ? { ...listNode.attrs, blockId: generateBlockId() }
          : listNode.attrs;
      replacementNodes.push(listNode.type.create(afterAttrs, afterItems));
    }

    const listPos = $from.before(listDepth);
    const listEnd = $from.after(listDepth);
    tr.replaceWith(listPos, listEnd, replacementNodes);

    const taskListPos = listPos + taskListOffset;
    let afterTaskListPos = taskListPos + taskListNode.nodeSize;
    let cursorPos = taskListPos + 3;

    if (beforeItems.length === 0) {
      const nodeBefore = tr.doc.resolve(taskListPos).nodeBefore;
      if (nodeBefore && nodeBefore.type === taskListType && canJoin(tr.doc, taskListPos)) {
        const stepBefore = tr.steps.length;
        tr.join(taskListPos);
        const joinMap = tr.mapping.slice(stepBefore);
        cursorPos = joinMap.map(cursorPos);
        afterTaskListPos = joinMap.map(afterTaskListPos);
      }
    }

    if (afterItems.length === 0) {
      const nodeAfter = tr.doc.resolve(afterTaskListPos).nodeAfter;
      if (nodeAfter && nodeAfter.type === taskListType && canJoin(tr.doc, afterTaskListPos)) {
        const stepBefore = tr.steps.length;
        tr.join(afterTaskListPos);
        cursorPos = tr.mapping.slice(stepBefore).map(cursorPos);
      }
    }

    tr.setSelection(TextSelection.create(tr.doc, cursorPos));
    return true;
  }

  // Case B: standalone paragraph outside a list item (or non-primary paragraph inside a container)
  if (!parentNode.canReplaceWith(indexInParent, indexInParent + 1, taskListType)) {
    return false;
  }

  const existingParaId = readValidBlockId(paraNode);
  const taskItemBlockId = existingParaId ?? generateBlockId();
  const newParaBlockId = generateBlockId();
  const taskListBlockId = generateBlockId();

  const newPara = paragraphType.create(
    { ...paraNode.attrs, blockId: newParaBlockId },
    remainingInline,
  );
  const taskItemNode = taskItemType.create(
    { blockId: taskItemBlockId, checked },
    [newPara],
  );
  const taskListNode = taskListType.create(
    { blockId: taskListBlockId },
    [taskItemNode],
  );

  const paraPos = $from.before(paraDepth);
  const paraEnd = $from.after(paraDepth);
  tr.replaceWith(paraPos, paraEnd, taskListNode);

  const taskListPos = paraPos;
  let afterTaskListPos = taskListPos + taskListNode.nodeSize;
  let cursorPos = taskListPos + 3;

  const nodeBefore = tr.doc.resolve(taskListPos).nodeBefore;
  if (nodeBefore && nodeBefore.type === taskListType && canJoin(tr.doc, taskListPos)) {
    const stepBefore = tr.steps.length;
    tr.join(taskListPos);
    const joinMap = tr.mapping.slice(stepBefore);
    cursorPos = joinMap.map(cursorPos);
    afterTaskListPos = joinMap.map(afterTaskListPos);
  }

  const nodeAfter = tr.doc.resolve(afterTaskListPos).nodeAfter;
  if (nodeAfter && nodeAfter.type === taskListType && canJoin(tr.doc, afterTaskListPos)) {
    const stepBefore = tr.steps.length;
    tr.join(afterTaskListPos);
    cursorPos = tr.mapping.slice(stepBefore).map(cursorPos);
  }

  tr.setSelection(TextSelection.create(tr.doc, cursorPos));
  return true;
}

export const NotespaceTaskItem = TaskItem.extend({
  addInputRules() {
    return [
      new InputRule({
        find: TASK_ITEM_INPUT_REGEX,
        handler: ({ state, range, match }) => {
          const applied = applyTaskItemInputRule({
            state,
            range,
            match,
            taskListTypeName: this.options.taskListTypeName,
            taskItemTypeName: this.name,
          });
          if (!applied) {
            return null;
          }
        },
      }),
    ];
  },
});
