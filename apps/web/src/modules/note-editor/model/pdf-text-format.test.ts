import assert from "node:assert/strict";
import test from "node:test";
import {
  formatPdfPagesToMarkdown,
  reconstructPdfPageLines,
  type PdfTextItemLike,
} from "./pdf-text-format.ts";

test("reconstructPdfPageLines groups baseline items and preserves word spacing", () => {
  const items: PdfTextItemLike[] = [
    { str: "Hello", x: 50, y: 700, width: 30, height: 12 },
    { str: "World", x: 86, y: 700, width: 32, height: 12 },
    { str: "Second line", x: 50, y: 682, width: 65, height: 12 },
  ];
  const lines = reconstructPdfPageLines(items);
  assert.deepEqual(
    lines.map((l) => l.text),
    ["Hello World", "Second line"],
  );
});

test("formatPdfPagesToMarkdown preserves headings, bullets, paragraphs, and source link", () => {
  const page1: PdfTextItemLike[] = [
    { str: "SUMMARY", x: 40, y: 740, width: 60, height: 12 },
    { str: "Experienced software engineer building web apps.", x: 40, y: 720, width: 260, height: 11 },
    { str: "• Built payment automation.", x: 40, y: 690, width: 160, height: 11 },
    { str: "• Reduced deploy time by 89%.", x: 40, y: 675, width: 180, height: 11 },
  ];

  const result = formatPdfPagesToMarkdown({
    title: "My CV",
    pages: [page1],
    sourceHref: "/api/media/cv.pdf",
    sourceFileName: "My-CV.pdf",
  });

  assert.equal(result.hasText, true);
  assert.ok(result.markdown.startsWith("# My CV\n\n"));
  assert.ok(result.markdown.includes("## SUMMARY"));
  assert.ok(result.markdown.includes("Experienced software engineer building web apps."));
  assert.ok(result.markdown.includes("- Built payment automation.\n- Reduced deploy time by 89%."));
  assert.ok(result.markdown.includes("[Open original PDF: My-CV.pdf](/api/media/cv.pdf)"));
});

test("formatPdfPagesToMarkdown adds page headings for multi-page PDFs and detects empty scanned PDFs", () => {
  const empty = formatPdfPagesToMarkdown({
    title: "Scan",
    pages: [[], [{ str: "   ", x: 0, y: 0, width: 0, height: 12 }]],
  });
  assert.equal(empty.hasText, false);
  assert.equal(empty.markdown, "");

  const multi = formatPdfPagesToMarkdown({
    title: "Paper",
    pages: [
      [{ str: "Intro paragraph.", x: 40, y: 700, width: 100, height: 11 }],
      [{ str: "Conclusion paragraph.", x: 40, y: 700, width: 120, height: 11 }],
    ],
  });
  assert.equal(multi.hasText, true);
  assert.ok(multi.markdown.includes("### Page 1"));
  assert.ok(multi.markdown.includes("### Page 2"));
});
