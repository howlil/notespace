/* Source PDF journey: managed asset -> Source card -> reader highlight (S) -> search -> revision/deletion safety. */
import { after, before, test } from "node:test";
import {
  api, apiResponse, assert, byTestId, drag, execute, goto, poll, press, reload, start, stop, text, visible, waitFor,
} from "../support/harness.mjs";

before(start);
after(stop);

/** Minimal valid text PDF: one Helvetica line per page, 24pt at (72, 700). */
function buildPdf(pageLines) {
  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; };
  const catalog = add("");
  const pages = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  for (const line of pageLines) {
    const stream = `BT /F1 24 Tf 72 700 Td (${line}) Tj ET`;
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
  objects[pages - 1] = `<< /Type /Pages /Kids [${kids.map((id) => `${id} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const block = (blockId, type, extra = {}) => ({ type, attrs: { blockId, ...(extra.attrs ?? {}) }, ...(extra.content ? { content: extra.content } : {}) });
const heading = (title) => block("h1", "heading", { attrs: { level: 1 }, content: [{ type: "text", text: title }] });

async function putPdf(noteId, assetId, pdf) {
  const response = await apiResponse(`/api/notes/${noteId}/assets/${assetId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/pdf" },
    body: pdf,
  });
  assert.equal(response.status, 200, `upload ${assetId}`);
  return (await response.json()).src;
}

/** Creates a Source card whose primary media is a managed PDF asset. */
async function createPdfSource(title, pageLines) {
  const assetId = `pdf-${Math.random().toString(36).slice(2, 10)}`;
  const note = await api("/api/notes", {
    method: "POST",
    body: { kind: "source", document: { type: "doc", version: 2, content: [heading(title)] } },
  });
  const src = await putPdf(note.id, assetId, buildPdf(pageLines));
  const updated = await api(`/api/notes/${note.id}`, {
    method: "PUT",
    body: {
      expectedRevision: note.revision,
      document: {
        type: "doc",
        version: 2,
        content: [heading(title), block("pdf", "mediaBlock", { attrs: { mediaType: "pdf", src, title, assetId, mimeType: "application/pdf" } })],
      },
    },
  });
  return { note: updated, assetId, src };
}

async function pageTextRect(page, needle) {
  return execute((pageNumber, word) => {
    const spans = [...document.querySelectorAll(`[data-pdf-page="${pageNumber}"] .textLayer span`)];
    const span = spans.find((el) => el.textContent?.includes(word));
    if (!span) return null;
    const r = span.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }, page, needle);
}

async function selectFirstLine(page, needle) {
  let rect = null;
  await waitFor(async () => { rect = await pageTextRect(page, needle); return Boolean(rect && rect.right - rect.left > 20); }, `text layer for "${needle}"`, 30_000);
  const y = (rect.top + rect.bottom) / 2;
  await drag({ x: rect.left + 1, y }, { x: rect.right - 1, y });
}

test("critical: a PDF Source card takes an S highlight that pins its source and is searchable by body text", async () => {
  const token = `Quokka${Date.now()}`;
  const { note, assetId } = await createPdfSource("Field guide", ["Alpha introduction", `Appendix ${token} migration`]);

  await goto(`/cards/${note.id}`);
  await selectFirstLine(1, "Alpha");
  await visible("[data-pdf-popover]");
  await press("s");

  await poll(
    () => api(`/api/notes/${note.id}/highlights`),
    (items) => items.length === 1,
    "one highlight saved by the S shortcut",
  );
  const [highlight] = await api(`/api/notes/${note.id}/highlights`);
  assert.equal(highlight.kind, "text");
  assert.match(highlight.quote, /Alpha introduction/);
  assert.equal(highlight.page, 1);
  assert.equal(highlight.sourceAssetId, assetId, "anchor pins the managed asset");
  assert.match(highlight.sourceSha256, /^[0-9a-f]{64}$/, "anchor pins the source revision");
  assert.equal(highlight.sourceRevision, "current");

  // Background extraction stores the page text; search then finds the card by a word only inside the PDF.
  await poll(() => api(`/api/notes/${note.id}/source-text`), (status) => status.indexed && status.current && status.pageCount === 2, "source text indexed", 30_000);
  const hits = await api(`/api/search?q=${encodeURIComponent(token)}`);
  assert.ok(JSON.stringify(hits).includes(note.id), "search finds the Source card by PDF body text");

  // Persistence: the highlight survives reload and stays bound to the same identity.
  await reload();
  await visible(`[data-pdf-highlight-id="${highlight.id}"]`);
});

test("critical: changed source bytes warn on the highlight and leave the stored anchor and old text out of search", async () => {
  const token = `Wombat${Date.now()}`;
  const { note, assetId } = await createPdfSource("Revision guide", [`Alpha ${token} intro`]);
  const before = await api(`/api/notes/${note.id}/highlights`, {
    method: "POST",
    body: { kind: "text", page: 1, quote: "Alpha", rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.03 }], sourceAssetId: assetId },
  });
  assert.equal(before.highlight.sourceRevision, "current");
  await goto(`/cards/${note.id}`);
  await poll(() => api(`/api/notes/${note.id}/source-text`), (status) => status.indexed && status.current, "source text indexed", 30_000);
  assert.ok(JSON.stringify(await api(`/api/search?q=${encodeURIComponent(token)}`)).includes(note.id));

  // Replace the bytes under the same asset id (a new revision).
  await putPdf(note.id, assetId, buildPdf([`Alpha ${token} intro`, "A second page was added"]));
  const [after] = await api(`/api/notes/${note.id}/highlights`);
  assert.equal(after.sourceRevision, "changed");
  assert.equal(after.sourceSha256, before.highlight.sourceSha256, "stored revision is never rewritten");
  assert.deepEqual(after.rects, before.highlight.rects, "stored geometry is never remapped");
  assert.ok(!JSON.stringify(await api(`/api/search?q=${encodeURIComponent(token)}`)).includes(note.id), "stale PDF text leaves search");

  await goto(`/cards/${note.id}?highlightId=${before.highlight.id}&page=1`);
  await visible(byTestId("pdf-anchor-warning"));
});

test("a highlight stays in the library as an unavailable-source card after its Source is permanently deleted", async () => {
  const token = `Marmot${Date.now()}`;
  const { note, assetId } = await createPdfSource("Doomed source", ["Alpha"]);
  const created = await api(`/api/notes/${note.id}/highlights`, {
    method: "POST",
    body: { kind: "text", page: 1, quote: `Kept ${token}`, annotation: "Kept commentary", sourceAssetId: assetId },
  });
  await api(`/api/notes/${note.id}/trash`, { method: "POST" });
  const trashed = await api("/api/highlights");
  assert.equal(trashed.highlights.find((item) => item.id === created.highlight.id)?.sourceState, "trashed");

  assert.equal((await apiResponse(`/api/trash/notes/${note.id}`, { method: "DELETE" })).status, 204, "permanent delete");
  const overview = await api("/api/highlights");
  const orphan = overview.highlights.find((item) => item.highlightNoteId === created.note.id);
  assert.equal(orphan?.sourceState, "missing");

  await goto("/highlights");
  await visible(text("Source unavailable"));
  await visible(text(new RegExp(token)));
});
