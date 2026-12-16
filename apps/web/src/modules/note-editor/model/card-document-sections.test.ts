import assert from "node:assert/strict";
import test from "node:test";
import { joinCardDocument, splitCardDocument } from "./card-document-sections.ts";

test("splitCardDocument handles empty documents", () => {
  assert.deepEqual(splitCardDocument(""), {
    headline: "",
    body: "",
    prefix: "# ",
    editableHeadline: true,
    blockIdSuffix: "",
  });
});

test("splitCardDocument splits level-1 Markdown headings cleanly", () => {
  assert.deepEqual(splitCardDocument("# Atomic Note\n\nBody paragraph\nSecond line"), {
    headline: "Atomic Note",
    body: "Body paragraph\nSecond line",
    prefix: "# ",
    editableHeadline: true,
    blockIdSuffix: "",
  });
});

test("splitCardDocument splits plain lead lines and keeps blocks unsplit", () => {
  assert.deepEqual(splitCardDocument("Plain Title\n\nBody copy"), {
    headline: "Plain Title",
    body: "Body copy",
    prefix: "",
    editableHeadline: true,
    blockIdSuffix: "",
  });
  assert.deepEqual(splitCardDocument("## Subheading\nDetails"), {
    headline: "",
    body: "## Subheading\nDetails",
    prefix: "# ",
    editableHeadline: false,
    blockIdSuffix: "",
  });
  assert.deepEqual(splitCardDocument("- checklist item"), {
    headline: "",
    body: "- checklist item",
    prefix: "# ",
    editableHeadline: false,
    blockIdSuffix: "",
  });
});

test("splitCardDocument strips trailing block IDs from H1 and plain headlines", () => {
  assert.deepEqual(splitCardDocument("# Title ^baagfm\n\nBody"), {
    headline: "Title",
    body: "Body",
    prefix: "# ",
    editableHeadline: true,
    blockIdSuffix: " ^baagfm",
  });
  assert.deepEqual(splitCardDocument("My Card ^abc123\n\nRest"), {
    headline: "My Card",
    body: "Rest",
    prefix: "",
    editableHeadline: true,
    blockIdSuffix: " ^abc123",
  });
});

test("joinCardDocument reconstructs canonical Markdown without synthetic empty headings", () => {
  assert.equal(joinCardDocument("", "", "# "), "");
  assert.equal(joinCardDocument("My Card", "", "# "), "# My Card");
  assert.equal(joinCardDocument("My Card", "Hello world", "# "), "# My Card\n\nHello world");
  assert.equal(joinCardDocument("", "Hello world", "# "), "Hello world");
  assert.equal(joinCardDocument("Plain", "Rest", ""), "Plain\n\nRest");
});

test("joinCardDocument preserves trailing block ID suffix without duplicating it", () => {
  assert.equal(
    joinCardDocument("Renamed Title", "Body", "# ", " ^baagfm"),
    "# Renamed Title ^baagfm\n\nBody",
  );
  assert.equal(
    joinCardDocument("Title ^baagfm", "Body", "# ", " ^baagfm"),
    "# Title ^baagfm\n\nBody",
  );
});
