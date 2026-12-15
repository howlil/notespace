/* Tag Database table: cell and row selection, keyboard navigation, clearing and cancelling, on durable values. */
import { after, before, test } from "node:test";
import {
  api, assert, click, clickAt, execute, expectCount, goto, path, press, shiftClickAt, start, stop, typeText, visible, waitFor,
} from "../support/harness.mjs";

before(start);
after(stop);

const GRID = 'table[role="grid"]';
const cellSelector = (rowId, fieldId) => `td[data-cell-row="${rowId}"][data-cell-field="${fieldId}"]`;

/** Books: Dune (Reading, 412), Hyperion (Done, 481), Emma (Reading, no pages). */
async function seededTag() {
  const stamp = Date.now();
  const tag = await api("/api/tags", { method: "POST", body: { name: `Books ${stamp}` } });
  const status = await api(`/api/tags/${tag.id}/properties`, {
    method: "POST",
    body: { name: "Status", kind: "select", options: [{ id: "reading", label: "Reading", color: "blue" }, { id: "done", label: "Done", color: "green" }] },
  });
  const pages = await api(`/api/tags/${tag.id}/properties`, { method: "POST", body: { name: "Pages", kind: "number" } });
  const cards = [];
  for (const [title, state, count] of [["Dune", "reading", 412], ["Hyperion", "done", 481], ["Emma", "reading", null]]) {
    const note = await api("/api/notes", {
      method: "POST",
      body: { kind: "note", document: { type: "doc", version: 2, content: [{ type: "heading", attrs: { blockId: `b-${title}`, level: 1 }, content: [{ type: "text", text: title }] }] } },
    });
    await api(`/api/notes/${note.id}/tags`, { method: "POST", body: { tagId: tag.id } });
    await api(`/api/notes/${note.id}/properties/${status.id}`, { method: "PUT", body: { value: state } });
    if (count !== null) await api(`/api/notes/${note.id}/properties/${pages.id}`, { method: "PUT", body: { value: count } });
    cards.push({ id: note.id, title });
  }
  await goto(`/tags?tagId=${tag.id}`);
  await visible(GRID);
  await expectCount("td[data-cell-field=\"title\"]", 3);
  const order = await execute(() => [...document.querySelectorAll('td[data-cell-field="title"]')].map((cell) => cell.getAttribute("data-cell-row")));
  return { tag, status, pages, rows: order, byTitle: Object.fromEntries(cards.map((card) => [card.title, card.id])) };
}

/** A pointer press on the cell's padding selects it without entering its editor. */
async function selectCell(rowId, fieldId) {
  const rect = await execute((selector) => {
    const { x, y } = document.querySelector(selector).getBoundingClientRect();
    return { x, y };
  }, cellSelector(rowId, fieldId));
  await clickAt(rect.x + 2, rect.y + 2);
}

const selectedCells = () => execute(() => [...document.querySelectorAll('td[aria-selected="true"]')].map((cell) => `${cell.getAttribute("data-cell-row")}:${cell.getAttribute("data-cell-field")}`));
const selectedRows = () => execute(() => [...document.querySelectorAll('tr[aria-selected="true"] td[data-cell-field="title"]')].map((cell) => cell.getAttribute("data-cell-row")));

async function expectSelected(expected, message) {
  let last = [];
  await waitFor(async () => {
    last = await selectedCells();
    return JSON.stringify(last) === JSON.stringify(expected);
  }, message).catch(() => assert.deepEqual(last, expected, message));
}

async function values(tagId) {
  const database = await api(`/api/tags/${tagId}/database`);
  return new Map(database.values.map((value) => [`${value.noteId}:${value.propertyId}`, value.value]));
}

test("cells and ranges are selected and moved from the keyboard", { timeout: 120_000 }, async () => {
  const { status, pages, rows } = await seededTag();
  const [first, second, third] = rows;

  await selectCell(first, status.id);
  await expectSelected([`${first}:${status.id}`], "A press selects one cell");
  await press("ArrowDown");
  await expectSelected([`${second}:${status.id}`], "Arrow moves the selection");
  await press("Shift+ArrowRight");
  await press("Shift+ArrowDown");
  await expectSelected(
    [`${second}:${status.id}`, `${second}:${pages.id}`, `${third}:${status.id}`, `${third}:${pages.id}`],
    "Shift+Arrow extends a rectangle",
  );
  await press("Shift+ArrowUp");
  await expectSelected([`${second}:${status.id}`, `${second}:${pages.id}`], "Shift+Arrow reduces it again");

  await press("Escape");
  await expectSelected([], "Escape leaves the cell range");
  assert.deepEqual(await selectedRows(), [second], "Escape from a cell selects its whole row");
  await press("Escape");
  assert.deepEqual(await selectedRows(), [], "Escape from a row deselects");

  await selectCell(second, "title");
  await press("ArrowRight");
  await press("ArrowRight");
  await press("ArrowRight");
  await expectSelected([`${second}:${pages.id}`], "The selection stops at the last column");
});

test("Enter opens a card from its title cell and Shift+Click selects consecutive rows", { timeout: 120_000 }, async () => {
  const { rows } = await seededTag();
  await click(`tr:has(${cellSelector(rows[0], "title")}) input[type="checkbox"]`);
  // The bulk action bar appears above the table once a row is selected; wait until the layout settles.
  const lastBox = `tr:has(${cellSelector(rows[2], "title")}) input[type="checkbox"]`;
  const position = () => execute((selector) => {
    const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  }, lastBox);
  let box = await position();
  await waitFor(async () => {
    const next = await position();
    const settled = next.x === box.x && next.y === box.y;
    box = next;
    return settled;
  }, "The table layout is stable");
  await shiftClickAt(box.x, box.y);
  assert.deepEqual((await selectedRows()).sort(), [...rows].sort(), "Shift+Click selects the rows in between");

  await press("Escape");
  await selectCell(rows[1], "title");
  await press("Enter");
  await waitFor(async () => (await path()).startsWith(`/cards/${rows[1]}`), "Enter on a title cell opens that card");
});

test("Delete clears only the selected property cells, and Escape abandons an edit", { timeout: 120_000 }, async () => {
  const { tag, status, pages, rows, byTitle } = await seededTag();
  const [first, second] = rows;
  const before = await values(tag.id);

  await selectCell(first, status.id);
  await press("Shift+ArrowDown");
  await press("Shift+ArrowRight");
  await press("Delete");
  await waitFor(async () => {
    const stored = await values(tag.id);
    return !stored.has(`${first}:${status.id}`) && !stored.has(`${second}:${pages.id}`);
  }, "Delete clears the selected values");
  const after = await values(tag.id);
  const cleared = new Set([first, second].flatMap((row) => [status.id, pages.id].map((field) => `${row}:${field}`)));
  for (const [key, value] of before) {
    if (cleared.has(key)) assert.equal(after.has(key), false, `${key} is cleared`);
    else assert.deepEqual(after.get(key), value, `${key} keeps its value`);
  }
  await expectCount("td[data-cell-field=\"title\"]", 3);

  // Typing and pressing Escape keeps the committed value; Emma has no pages.
  const emmaPages = `${cellSelector(byTitle.Emma, pages.id)} input`;
  await execute((selector) => document.querySelector(selector).focus(), emmaPages);
  await typeText("999");
  await press("Escape");
  assert.equal(await execute((selector) => document.querySelector(selector).value, emmaPages), "", "The input shows the committed value again");
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal((await values(tag.id)).has(`${byTitle.Emma}:${pages.id}`), false, "Cancelled text is never saved");
});
