import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  appendBlocksToNoteDocument,
  createCompactResourceBlock,
  createExternalImageBlock,
  extractExternalImagesFromDataTransfer,
  extractExternalResourcesFromDataTransfer,
  hasPotentialExternalResourceDrop,
  insertBlocksIntoNoteDocument,
  looksLikeDirectImageUrl,
  type DataTransferLike,
} from "./external-image-drop.ts";

function makeDataTransfer(data: Record<string, string>, extra?: Partial<DataTransferLike>): DataTransferLike {
  return {
    types: Object.keys(data),
    getData: (format) => data[format] ?? "",
    ...extra,
  };
}

describe("external-image-drop", () => {
  it("extracts dragged webpage <img> from text/html with HTML-entity decoding", () => {
    const dt = makeDataTransfer({
      "text/html": '<meta charset="utf-8"><a href="https://example.com/post"><img src="https://cdn.example.com/photo.jpg?w=800&amp;q=80" alt="Mountain lake"></a>',
      "text/uri-list": "https://example.com/post",
    });
    assert.equal(hasPotentialExternalResourceDrop(dt), true);
    const items = extractExternalImagesFromDataTransfer(dt);
    assert.deepEqual(items, [
      {
        kind: "url",
        src: "https://cdn.example.com/photo.jpg?w=800&q=80",
        alt: "Mountain lake",
      },
    ]);
    assert.deepEqual(extractExternalResourcesFromDataTransfer(dt), [
      {
        kind: "image-url",
        src: "https://cdn.example.com/photo.jpg?w=800&q=80",
        label: "Mountain lake",
      },
    ]);
  });

  it("converts base64 data:image/* dragged from search thumbnails into uploadable File objects", () => {
    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const dt = makeDataTransfer({
      "text/html": `<img src="data:image/png;base64,${pngBase64}" alt="Google thumbnail">`,
    });
    const items = extractExternalImagesFromDataTransfer(dt);
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, "file");
    if (items[0].kind === "file") {
      assert.equal(items[0].file.type, "image/png");
      assert.equal(items[0].file.name, "Google-thumbnail.png");
      assert.ok(items[0].file.size > 0);
    }
  });

  it("extracts dragged web links from text/html <a> and text/uri-list", () => {
    const anchorDt = makeDataTransfer({
      "text/html": '<a href="https://heptabase.com/docs/pdf">Heptabase PDF Guide</a>',
      "text/uri-list": "https://heptabase.com/docs/pdf",
    });
    assert.deepEqual(extractExternalResourcesFromDataTransfer(anchorDt), [
      {
        kind: "link",
        url: "https://heptabase.com/docs/pdf",
        label: "Heptabase PDF Guide",
      },
    ]);

    const uriDt = makeDataTransfer({
      "text/uri-list": "https://example.com/papers/raft.pdf",
    });
    assert.deepEqual(extractExternalResourcesFromDataTransfer(uriDt), [
      {
        kind: "link",
        url: "https://example.com/papers/raft.pdf",
        label: "raft.pdf",
      },
    ]);
  });

  it("classifies dropped desktop files (image, pdf, video, other)", () => {
    const pdfFile = new File(["%PDF"], "thesis.pdf", { type: "application/pdf" });
    const imgFile = new File(["img"], "shot.png", { type: "image/png" });
    const dt = makeDataTransfer({}, { types: ["Files"], files: [pdfFile, imgFile] });
    assert.equal(hasPotentialExternalResourceDrop(dt), true);
    const items = extractExternalResourcesFromDataTransfer(dt);
    assert.equal(items.length, 2);
    assert.equal(items[0].kind, "file");
    assert.equal(items[1].kind, "file");
    if (items[0].kind === "file" && items[1].kind === "file") {
      assert.equal(items[0].resourceType, "pdf");
      assert.equal(items[1].resourceType, "image");
    }
  });

  it("extracts direct image URLs from text/uri-list and ignores normal webpage links in image-only extractor", () => {
    assert.equal(looksLikeDirectImageUrl("https://images.unsplash.com/photo-123456"), true);
    assert.equal(looksLikeDirectImageUrl("https://cdn.site.com/pic?format=webp"), true);
    assert.equal(looksLikeDirectImageUrl("https://example.com/article"), false);

    const imgDt = makeDataTransfer({
      "text/uri-list": "# comment\nhttps://example.com/assets/hero-banner.webp\n",
    });
    assert.deepEqual(extractExternalImagesFromDataTransfer(imgDt), [
      { kind: "url", src: "https://example.com/assets/hero-banner.webp", alt: "hero banner" },
    ]);

    const linkDt = makeDataTransfer({
      "text/uri-list": "https://example.com/docs/intro",
      "text/plain": "https://example.com/docs/intro",
    });
    assert.deepEqual(extractExternalImagesFromDataTransfer(linkDt), []);
  });

  it("ignores internal Notespace drags and unsafe javascript: URLs", () => {
    const internalDt = makeDataTransfer({
      "application/x-notespace-diagram-node": "server",
      "text/html": '<img src="https://example.com/a.png">',
    });
    assert.equal(hasPotentialExternalResourceDrop(internalDt), false);
    assert.deepEqual(extractExternalResourcesFromDataTransfer(internalDt), []);

    const unsafeDt = makeDataTransfer({
      "text/html": '<a href="javascript:alert(1)">bad</a>',
    });
    assert.deepEqual(extractExternalResourcesFromDataTransfer(unsafeDt), []);
  });

  it("creates compact 1-line mediaBlock and appends cleanly without empty leading paragraph", () => {
    const row = createCompactResourceBlock(
      { src: "https://example.com/pic.png", title: "pic.png", mimeType: "image/external" },
      () => "blk_row_1",
    );
    assert.equal(row.type, "mediaBlock");
    assert.equal(row.attrs.mediaType, "file");
    assert.equal(row.attrs.mimeType, "image/external");

    const fromEmpty = appendBlocksToNoteDocument(
      { type: "doc", version: 2, content: [{ type: "paragraph", attrs: { blockId: "blk_1" } }] },
      [row],
    );
    assert.equal(fromEmpty.content.length, 1);
    assert.equal(fromEmpty.content[0].type, "mediaBlock");

    const imgBlock = createExternalImageBlock(
      { src: "https://example.com/diagram.png", alt: "Diagram" },
      () => "blk_img_1",
    );
    const fromExisting = appendBlocksToNoteDocument(
      {
        type: "doc",
        version: 2,
        content: [{ type: "heading", attrs: { blockId: "blk_h1", level: 1 }, content: [{ type: "text", text: "Notes" }] }],
      },
      [imgBlock],
    );
    assert.equal(fromExisting.content.length, 2);
    assert.equal(fromExisting.content[0].type, "heading");
    assert.equal(fromExisting.content[1].type, "imageBlock");
  });

  it("inserts dragged blocks before or after any target blockId or fallback index", () => {
    const doc = {
      type: "doc" as const,
      version: 2 as const,
      content: [
        { type: "heading" as const, attrs: { blockId: "blk_1", level: 1 as const }, content: [{ type: "text" as const, text: "Title" }] },
        { type: "paragraph" as const, attrs: { blockId: "blk_2" }, content: [{ type: "text" as const, text: "First" }] },
        { type: "paragraph" as const, attrs: { blockId: "blk_3" }, content: [{ type: "text" as const, text: "Last" }] },
      ],
    };
    const img = createExternalImageBlock(
      { src: "https://example.com/mid.png", alt: "Mid" },
      () => "blk_img",
    );

    const beforeFirst = insertBlocksIntoNoteDocument(doc, [img], { targetBlockId: "blk_1", position: "before" });
    assert.deepEqual(beforeFirst.content.map((b) => b.attrs.blockId), ["blk_img", "blk_1", "blk_2", "blk_3"]);

    const betweenFirstAndSecond = insertBlocksIntoNoteDocument(doc, [img], { targetBlockId: "blk_1", position: "after" });
    assert.deepEqual(betweenFirstAndSecond.content.map((b) => b.attrs.blockId), ["blk_1", "blk_img", "blk_2", "blk_3"]);

    const beforeLast = insertBlocksIntoNoteDocument(doc, [img], { targetBlockId: "blk_3", position: "before" });
    assert.deepEqual(beforeLast.content.map((b) => b.attrs.blockId), ["blk_1", "blk_2", "blk_img", "blk_3"]);

    const viaFallback = insertBlocksIntoNoteDocument(doc, [img], { targetBlockId: "missing", position: "before", fallbackIndex: 1 });
    assert.deepEqual(viaFallback.content.map((b) => b.attrs.blockId), ["blk_1", "blk_img", "blk_2", "blk_3"]);
  });
});
