export type TranscriptSegment = {
  id: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
};

export type TranscriptExportFormat = "srt" | "vtt" | "txt" | "ass";

const BRACKET_RANGE_RE = /^\s*\[((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\]\s+(.*)$/;
const SRT_RANGE_RE = /^\s*((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)/;
const BRACKET_TIME_RE = /^\s*[[(]?((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)[\])]?\s+(.*)$/;

function parseClockSeconds(raw: string): number | null {
  const clean = raw.trim().replace(",", ".");
  const parts = clean.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((p) => Number.parseFloat(p));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const seconds = nums.length === 3
    ? nums[0] * 3600 + nums[1] * 60 + nums[2]
    : nums[0] * 60 + nums[1];
  return Math.round(seconds * 1000) / 1000;
}

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, "0");
}

function formatSubtitleClock(seconds: number, decimalSep: "," | ".", includeHoursAlways: boolean): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const totalMs = Math.round(safe * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const msText = String(totalMs % 1000).padStart(3, "0");
  if (includeHoursAlways || hours > 0) {
    return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)}${decimalSep}${msText}`;
  }
  return `${pad2(mins)}:${pad2(secs)}${decimalSep}${msText}`;
}

function formatAssClock(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const totalCs = Math.round(safe * 100);
  const hours = Math.floor(totalCs / 360_000);
  const mins = Math.floor((totalCs % 360_000) / 6000);
  const secs = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${hours}:${pad2(mins)}:${pad2(secs)}.${pad2(cs)}`;
}

export function formatTranscriptClock(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : 0;
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) return `${hours}:${pad2(mins)}:${pad2(secs)}`;
  return `${pad2(mins)}:${pad2(secs)}`;
}

/**
 * Formats transcript segments for the inline editor preserving both `endSeconds`
 * and millisecond precision (`[MM:SS.mmm --> MM:SS.mmm] text`).
 */
export function formatTranscriptEditLines(segments: readonly TranscriptSegment[]): string {
  return segments
    .map((seg) => {
      const start = formatSubtitleClock(seg.startSeconds, ".", false);
      const end = formatSubtitleClock(Math.max(seg.startSeconds, seg.endSeconds), ".", false);
      const text = seg.text.replace(/\r?\n+/g, " ").trim();
      return `[${start} --> ${end}] ${text}`;
    })
    .join("\n");
}

/** Pure parser for .srt, .vtt, bracket-ranged edit lines, and timestamped/plain .txt transcripts. */
export function parseTranscriptInput(raw: string): TranscriptSegment[] {
  const lines = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const segments: TranscriptSegment[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed || /^WEBVTT/i.test(trimmed)) continue;

    const bracketRangeMatch = BRACKET_RANGE_RE.exec(trimmed);
    if (bracketRangeMatch) {
      const start = parseClockSeconds(bracketRangeMatch[1]);
      const end = parseClockSeconds(bracketRangeMatch[2]);
      const text = bracketRangeMatch[3].trim();
      if (start !== null && text) {
        segments.push({
          id: `seg-${segments.length + 1}`,
          startSeconds: start,
          endSeconds: end !== null && end >= start ? end : start,
          text,
        });
        continue;
      }
    }

    const rangeMatch = SRT_RANGE_RE.exec(trimmed);
    if (rangeMatch) {
      const start = parseClockSeconds(rangeMatch[1]);
      const end = parseClockSeconds(rangeMatch[2]);
      if (start === null) continue;
      const body: string[] = [];
      while (i + 1 < lines.length && lines[i + 1].trim() !== "") {
        i += 1;
        body.push(lines[i].trim());
      }
      const text = body.join(" ").trim();
      if (text) {
        segments.push({
          id: `seg-${segments.length + 1}`,
          startSeconds: start,
          endSeconds: end !== null && end >= start ? end : start,
          text,
        });
      }
      continue;
    }

    if (/^\d+$/.test(trimmed) && i + 1 < lines.length && SRT_RANGE_RE.test(lines[i + 1])) {
      continue;
    }

    const bracketMatch = BRACKET_TIME_RE.exec(trimmed);
    if (bracketMatch) {
      const start = parseClockSeconds(bracketMatch[1]);
      const text = bracketMatch[2].trim();
      if (start !== null && text) {
        segments.push({
          id: `seg-${segments.length + 1}`,
          startSeconds: start,
          endSeconds: start,
          text,
        });
        continue;
      }
    }

    segments.push({
      id: `seg-${segments.length + 1}`,
      startSeconds: 0,
      endSeconds: 0,
      text: trimmed,
    });
  }

  return segments;
}

export function exportTranscript(
  segments: readonly TranscriptSegment[],
  format: TranscriptExportFormat,
  title = "Transcript",
): string {
  if (format === "txt") {
    return segments
      .map((seg) => `[${formatTranscriptClock(seg.startSeconds)}] ${seg.text}`)
      .join("\n");
  }

  if (format === "srt") {
    return segments
      .map((seg, idx) => {
        const end = seg.endSeconds > seg.startSeconds ? seg.endSeconds : seg.startSeconds + 2;
        return `${idx + 1}\n${formatSubtitleClock(seg.startSeconds, ",", true)} --> ${formatSubtitleClock(end, ",", true)}\n${seg.text}`;
      })
      .join("\n\n");
  }

  if (format === "vtt") {
    const cues = segments
      .map((seg) => {
        const end = seg.endSeconds > seg.startSeconds ? seg.endSeconds : seg.startSeconds + 2;
        return `${formatSubtitleClock(seg.startSeconds, ".", true)} --> ${formatSubtitleClock(end, ".", true)}\n${seg.text}`;
      })
      .join("\n\n");
    return `WEBVTT\n\n${cues}`;
  }

  const header = [
    "[Script Info]",
    `Title: ${title}`,
    "ScriptType: v4.00+",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, BackColour, Bold, Italic, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Default,Arial,20,&H00FFFFFF,&H00000000,0,0,2,10,10,10,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ].join("\n");
  const lines = segments.map((seg) => {
    const end = seg.endSeconds > seg.startSeconds ? seg.endSeconds : seg.startSeconds + 2;
    const cleanText = seg.text.replace(/\r?\n/g, "\\N");
    return `Dialogue: 0,${formatAssClock(seg.startSeconds)},${formatAssClock(end)},Default,,0,0,0,,${cleanText}`;
  });
  return `${header}\n${lines.join("\n")}`;
}
