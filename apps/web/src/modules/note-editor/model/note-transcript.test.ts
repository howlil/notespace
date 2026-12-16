import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  exportTranscript,
  formatTranscriptEditLines,
  parseTranscriptInput,
} from "./note-transcript.ts";

describe("note-transcript", () => {
  it("parses SRT and VTT subtitles", () => {
    const srt = "1\n00:00:01,500 --> 00:00:04,000\nFirst line\n\n2\n00:00:05,000 --> 00:00:07,250\nSecond line\n";
    const parsed = parseTranscriptInput(srt);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].startSeconds, 1.5);
    assert.equal(parsed[0].endSeconds, 4);
    assert.equal(parsed[0].text, "First line");

    const vtt = "WEBVTT\n\n00:01:02.000 --> 00:01:05.000\nVTT cue";
    const parsedVtt = parseTranscriptInput(vtt);
    assert.equal(parsedVtt.length, 1);
    assert.equal(parsedVtt[0].startSeconds, 62);
    assert.equal(parsedVtt[0].text, "VTT cue");
  });

  it("parses [MM:SS] timestamped text and exports srt/vtt/txt/ass", () => {
    const segs = parseTranscriptInput("[00:12] Alpha\n[01:05] Beta");
    assert.equal(segs.length, 2);
    assert.equal(segs[1].startSeconds, 65);
    assert.match(exportTranscript(segs, "srt"), /00:00:12,000 --> 00:00:14,000/);
    assert.match(exportTranscript(segs, "vtt"), /^WEBVTT/);
    assert.equal(exportTranscript(segs, "txt"), "[00:12] Alpha\n[01:05] Beta");
    assert.match(exportTranscript(segs, "ass", "Demo"), /Dialogue: 0,0:00:12\.00,0:00:14\.00/);
  });

  it("preserves endSeconds and millisecond precision across edit -> save round-trips", () => {
    const original = [
      { id: "s1", startSeconds: 1.234, endSeconds: 4.567, text: "Opening phrase" },
      { id: "s2", startSeconds: 59.9999, endSeconds: 65.125, text: "Rollover boundary" },
      { id: "s3", startSeconds: 3661.05, endSeconds: 3665.875, text: "Over one hour" },
    ];
    const formatted = formatTranscriptEditLines(original);
    assert.equal(
      formatted,
      [
        "[00:01.234 --> 00:04.567] Opening phrase",
        "[01:00.000 --> 01:05.125] Rollover boundary",
        "[01:01:01.050 --> 01:01:05.875] Over one hour",
      ].join("\n"),
    );

    const parsed = parseTranscriptInput(formatted);
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0].startSeconds, 1.234);
    assert.equal(parsed[0].endSeconds, 4.567);
    assert.equal(parsed[0].text, "Opening phrase");

    assert.equal(parsed[1].startSeconds, 60);
    assert.equal(parsed[1].endSeconds, 65.125);
    assert.equal(parsed[1].text, "Rollover boundary");

    assert.equal(parsed[2].startSeconds, 3661.05);
    assert.equal(parsed[2].endSeconds, 3665.875);
    assert.equal(parsed[2].text, "Over one hour");
  });

  it("parses mixed legacy [MM:SS] and ranged [MM:SS.mmm --> MM:SS.mmm] transcript lines", () => {
    const mixed = "[00:05] Legacy line\n[00:06.100 --> 00:09.750] Ranged line";
    const parsed = parseTranscriptInput(mixed);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].startSeconds, 5);
    assert.equal(parsed[0].endSeconds, 5);
    assert.equal(parsed[0].text, "Legacy line");
    assert.equal(parsed[1].startSeconds, 6.1);
    assert.equal(parsed[1].endSeconds, 9.75);
    assert.equal(parsed[1].text, "Ranged line");
  });
});
