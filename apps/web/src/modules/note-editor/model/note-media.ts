export type NoteMediaType = "pdf" | "video" | "audio" | "youtube";

export type NoteMediaItem = {
  mediaType: NoteMediaType;
  label: string;
  src: string;
  youtubeId?: string;
  page?: number;
  startSeconds?: number;
  widthPx?: number;
};

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{6,32}$/;
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);

function isSafeMediaHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("//") || /[\r\n\s]/.test(trimmed)) return false;
  if (trimmed.startsWith("/")) return true;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    return (protocol === "http:" || protocol === "https:") && parsed.host.length > 0;
  } catch {
    return false;
  }
}

export function parseYouTubeVideoId(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();

  let candidate: string | null = null;
  if (host === "youtu.be" || host === "www.youtu.be") {
    candidate = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (YOUTUBE_HOSTS.has(host)) {
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments[0] === "watch") {
      candidate = parsed.searchParams.get("v");
    } else if (segments[0] === "shorts" || segments[0] === "embed" || segments[0] === "live") {
      candidate = segments[1] ?? null;
    }
  }
  if (!candidate) return null;
  return YOUTUBE_ID_RE.test(candidate) ? candidate : null;
}

export function parseTimestampSeconds(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?s?$/i.test(trimmed)) {
    const num = Number.parseFloat(trimmed.replace(/s$/i, ""));
    return Number.isFinite(num) && num >= 0 ? Math.floor(num) : null;
  }

  const parts = trimmed.split(":");
  if (parts.length === 2) {
    const [mRaw, sRaw] = parts;
    if (!/^\d+$/.test(mRaw) || !/^\d{1,2}$/.test(sRaw)) return null;
    const mins = Number.parseInt(mRaw, 10);
    const secs = Number.parseInt(sRaw, 10);
    if (secs >= 60) return null;
    return mins * 60 + secs;
  }

  if (parts.length === 3) {
    const [hRaw, mRaw, sRaw] = parts;
    if (!/^\d+$/.test(hRaw) || !/^\d{1,2}$/.test(mRaw) || !/^\d{1,2}$/.test(sRaw)) return null;
    const hours = Number.parseInt(hRaw, 10);
    const mins = Number.parseInt(mRaw, 10);
    const secs = Number.parseInt(sRaw, 10);
    if (mins >= 60 || secs >= 60) return null;
    return hours * 3600 + mins * 60 + secs;
  }

  return null;
}

export function formatTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : 0;
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function extractPageFromUrl(href: string): number | undefined {
  try {
    const parsed = new URL(href, "http://notespace.local");
    const hashMatch = /(?:^|[&#])page=(\d+)/i.exec(parsed.hash);
    if (hashMatch) {
      const page = Number.parseInt(hashMatch[1], 10);
      if (Number.isFinite(page) && page > 0) return page;
    }
    const queryPage = parsed.searchParams.get("page");
    if (queryPage) {
      const page = Number.parseInt(queryPage, 10);
      if (Number.isFinite(page) && page > 0) return page;
    }
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

function extractStartSecondsFromUrl(href: string): number | undefined {
  try {
    const parsed = new URL(href, "http://notespace.local");
    const hashMatch = /(?:^|[&#])t=([^&]+)/i.exec(parsed.hash);
    if (hashMatch) {
      const secs = parseTimestampSeconds(decodeURIComponent(hashMatch[1]));
      if (secs !== null) return secs;
    }
    const queryT = parsed.searchParams.get("t") ?? parsed.searchParams.get("start");
    if (queryT) {
      const secs = parseTimestampSeconds(queryT);
      if (secs !== null) return secs;
    }
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

function extractWidthFromUrl(href: string): number | undefined {
  try {
    const parsed = new URL(href, "http://notespace.local");
    const hashMatch = /(?:^|[&#])w=(\d+)/i.exec(parsed.hash);
    if (hashMatch) {
      const width = Number.parseInt(hashMatch[1], 10);
      if (Number.isFinite(width) && width >= 180 && width <= 1400) return width;
    }
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

export function withMediaWidth(href: string, widthPx: number): string {
  const clamped = Math.max(180, Math.min(1400, Math.round(widthPx)));
  const [base, rawHash = ""] = href.split("#");
  const filtered = rawHash
    .split("&")
    .filter((part) => part && !/^w=\d+$/i.test(part));
  filtered.push(`w=${clamped}`);
  return `${base}#${filtered.join("&")}`;
}

export function parseInlinePdfCardLink(label: string, href: string): { title: string; noteId: string } | null {
  const match = /^pdf-card:\s*(.*)$/i.exec(label.trim());
  if (!match) return null;
  const loc = parseSourceLocationFromHref(href);
  if (!loc?.noteId) return null;
  return {
    title: match[1].trim() || "PDF Document",
    noteId: loc.noteId,
  };
}

export function parseMediaPlaceholder(label: string, href: string): "video" | "audio" | null {
  if (href.trim() !== "") return null;
  const normalized = label.trim().toLowerCase();
  if (normalized === "video-placeholder") return "video";
  if (normalized === "audio-placeholder") return "audio";
  return null;
}

export function parseFileAttachmentLink(label: string, href: string): { title: string; src: string } | null {
  const fileMatch = /^file:\s*(.+)$/i.exec(label.trim());
  const trimmedHref = href.trim();
  if (!fileMatch || !trimmedHref.startsWith("/api/workspaces/")) return null;
  return {
    title: fileMatch[1].trim() || "Attachment",
    src: trimmedHref,
  };
}

export function parseMediaLink(label: string, href: string): NoteMediaItem | null {
  const trimmedHref = href.trim();
  const trimmedLabel = label.trim();
  if (!isSafeMediaHref(trimmedHref)) return null;

  const pdfMatch = /^pdf:\s*(.*)$/i.exec(trimmedLabel);
  if (pdfMatch) {
    const page = extractPageFromUrl(trimmedHref);
    return {
      mediaType: "pdf",
      label: pdfMatch[1].trim() || "PDF Document",
      src: trimmedHref,
      ...(page !== undefined ? { page } : {}),
    };
  }

  const videoMatch = /^video:\s*(.*)$/i.exec(trimmedLabel);
  if (videoMatch) {
    const youtubeId = parseYouTubeVideoId(trimmedHref);
    const startSeconds = extractStartSecondsFromUrl(trimmedHref);
    const widthPx = extractWidthFromUrl(trimmedHref);
    if (youtubeId) {
      return {
        mediaType: "youtube",
        label: videoMatch[1].trim() || "YouTube Video",
        src: trimmedHref,
        youtubeId,
        ...(startSeconds !== undefined ? { startSeconds } : {}),
        ...(widthPx !== undefined ? { widthPx } : {}),
      };
    }
    return {
      mediaType: "video",
      label: videoMatch[1].trim() || "Video",
      src: trimmedHref,
      ...(startSeconds !== undefined ? { startSeconds } : {}),
      ...(widthPx !== undefined ? { widthPx } : {}),
    };
  }

  const audioMatch = /^audio:\s*(.*)$/i.exec(trimmedLabel);
  if (audioMatch) {
    const startSeconds = extractStartSecondsFromUrl(trimmedHref);
    return {
      mediaType: "audio",
      label: audioMatch[1].trim() || "Audio",
      src: trimmedHref,
      ...(startSeconds !== undefined ? { startSeconds } : {}),
    };
  }

  const youtubeId = parseYouTubeVideoId(trimmedHref);
  if (youtubeId && (trimmedLabel === trimmedHref || !trimmedLabel || parseYouTubeVideoId(trimmedLabel) === youtubeId)) {
    const startSeconds = extractStartSecondsFromUrl(trimmedHref);
    return {
      mediaType: "youtube",
      label: "YouTube Video",
      src: trimmedHref,
      youtubeId,
      ...(startSeconds !== undefined ? { startSeconds } : {}),
    };
  }

  return null;
}

const MARKDOWN_LINK_RE = /\[([^\]]+)\]\(([^)\s]+)\)/g;
const BARE_URL_RE = /https?:\/\/[^\s<>)]+/g;

export function extractPrimaryMediaFromMarkdown(text: string): NoteMediaItem | null {
  let fence = "";
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    const opener = /^(`{3,}|~{3,})/.exec(trimmed)?.[1] ?? "";
    if (opener) {
      if (!fence) fence = opener;
      else if (opener[0] === fence[0] && opener.length >= fence.length) fence = "";
      continue;
    }
    if (fence) continue;

    MARKDOWN_LINK_RE.lastIndex = 0;
    let linkMatch: RegExpExecArray | null;
    while ((linkMatch = MARKDOWN_LINK_RE.exec(trimmed)) !== null) {
      const item = parseMediaLink(linkMatch[1], linkMatch[2]);
      if (item) return item;
    }

    BARE_URL_RE.lastIndex = 0;
    let urlMatch: RegExpExecArray | null;
    while ((urlMatch = BARE_URL_RE.exec(trimmed)) !== null) {
      const item = parseMediaLink(urlMatch[0], urlMatch[0]);
      if (item) return item;
    }
  }
  return null;
}

export type SourceLocation = {
  noteId: string;
  page?: number;
  highlightId?: string;
  timestampSeconds?: number;
};

const STANDALONE_PRIMARY_MEDIA_DIRECTIVE_RE = /^\s*\[((?:pdf|video|audio):[^\]]+)\]\(([^)\s]+)\)\s*$/i;

export function stripPrimaryMediaDirectiveFromMarkdown(
  text: string,
): { directiveLine: string | null; notesText: string } {
  const lines = text.split(/\r?\n/);
  let fence = "";
  let directiveIndex = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const opener = /^(`{3,}|~{3,})/.exec(trimmed)?.[1] ?? "";
    if (opener) {
      if (!fence) fence = opener;
      else if (opener[0] === fence[0] && opener.length >= fence.length) fence = "";
      continue;
    }
    if (fence) continue;

    const match = STANDALONE_PRIMARY_MEDIA_DIRECTIVE_RE.exec(raw);
    if (match && parseMediaLink(match[1], match[2])) {
      directiveIndex = i;
      break;
    }
  }

  if (directiveIndex === -1) {
    return { directiveLine: null, notesText: text };
  }

  const directiveLine = lines[directiveIndex].trim();
  const nextIsBlank = directiveIndex + 1 < lines.length && lines[directiveIndex + 1].trim() === "";
  const prevIsBlank = directiveIndex > 0 && lines[directiveIndex - 1].trim() === "";
  const hasContentAfter = directiveIndex + 1 < lines.length;
  const hasNonBlankBefore = lines.slice(0, directiveIndex).some((line) => line.trim() !== "");

  if (nextIsBlank) {
    lines.splice(directiveIndex, 2);
  } else if (prevIsBlank && (!hasContentAfter || !hasNonBlankBefore)) {
    lines.splice(directiveIndex - 1, 2);
  } else {
    lines.splice(directiveIndex, 1);
  }

  return {
    directiveLine,
    notesText: lines.join("\n"),
  };
}

export function restorePrimaryMediaDirectiveInMarkdown(
  directiveLine: string | null,
  editedNotesText: string,
): string {
  const trimmedDirective = directiveLine?.trim() ?? "";
  if (!trimmedDirective) return editedNotesText;
  if (editedNotesText.includes(trimmedDirective)) return editedNotesText;
  if (editedNotesText.trim() === "") {
    return `${trimmedDirective}\n`;
  }
  return `${trimmedDirective}\n\n${editedNotesText.replace(/^(?:\r?\n)+/, "")}`;
}

export function formatSourceMediaMarkdown(options: {
  title: string;
  mediaType: "pdf" | "video" | "audio";
  src: string;
  includeHeading?: boolean;
}): string {
  const title = options.title.trim() || "Untitled Source";
  const src = options.src.trim();
  if (options.includeHeading === false) {
    return `[${options.mediaType}: ${title}](${src})\n`;
  }
  return `# ${title}\n\n[${options.mediaType}: ${title}](${src})\n\n`;
}

export function formatHighlightCardMarkdown(options: {
  quote: string;
  annotation?: string;
  sourceNoteId: string;
  sourceTitle: string;
  page?: number;
  highlightId?: string;
  timestampSeconds?: number;
}): string {
  const highlightText = options.quote
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
  const parts: string[] = highlightText ? [highlightText] : [];

  const annotation = options.annotation?.trim();
  if (annotation) parts.push(annotation);

  const sourceTitle = options.sourceTitle.trim() || "Source";
  const encodedId = encodeURIComponent(options.sourceNoteId);
  const highlightId = options.highlightId?.trim();
  const highlightParam = highlightId ? `highlightId=${encodeURIComponent(highlightId)}` : "";

  if (typeof options.page === "number" && Number.isFinite(options.page) && options.page > 0) {
    const page = Math.floor(options.page);
    const query = highlightParam ? `?page=${page}&${highlightParam}` : `?page=${page}`;
    parts.push(`Source: [${sourceTitle} · p. ${page}](/cards/${encodedId}${query})`);
  } else if (typeof options.timestampSeconds === "number" && Number.isFinite(options.timestampSeconds) && options.timestampSeconds >= 0) {
    const t = Math.floor(options.timestampSeconds);
    const query = highlightParam ? `?t=${t}&${highlightParam}` : `?t=${t}`;
    parts.push(`Source: [${sourceTitle} · ${formatTimestamp(t)}](/cards/${encodedId}${query})`);
  } else {
    const query = highlightParam ? `?${highlightParam}` : "";
    parts.push(`Source: [${sourceTitle}](/cards/${encodedId}${query})`);
  }

  return parts.join("\n\n");
}

export function parseSourceLocationFromHref(href: string): SourceLocation | null {
  const trimmed = href.trim();
  if (!trimmed.startsWith("/")) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed, "http://notespace.local");
  } catch {
    return null;
  }
  if (parsed.origin !== "http://notespace.local") return null;

  let noteId: string | null = null;
  const cardMatch = /^\/cards\/([^/]+)$/i.exec(parsed.pathname);
  if (cardMatch) {
    try {
      noteId = decodeURIComponent(cardMatch[1]);
    } catch {
      return null;
    }
  } else if (/^\/workspaces\/[^/]+$/i.test(parsed.pathname)) {
    noteId = parsed.searchParams.get("noteId");
  }
  if (!noteId) return null;

  const pageRaw = parsed.searchParams.get("page");
  const pageNum = pageRaw ? Number.parseInt(pageRaw, 10) : Number.NaN;
  const page = Number.isFinite(pageNum) && pageNum > 0 ? pageNum : undefined;

  const highlightId = parsed.searchParams.get("highlightId")?.trim() || undefined;

  const tRaw = parsed.searchParams.get("t");
  const tParsed = tRaw ? parseTimestampSeconds(tRaw) : null;
  const timestampSeconds = tParsed !== null ? tParsed : undefined;

  return {
    noteId,
    ...(page !== undefined ? { page } : {}),
    ...(highlightId !== undefined ? { highlightId } : {}),
    ...(timestampSeconds !== undefined ? { timestampSeconds } : {}),
  };
}

export function extractSourceLocationFromMarkdown(text: string): SourceLocation | null {
  let fence = "";
  let fallback: SourceLocation | null = null;

  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    const opener = /^(`{3,}|~{3,})/.exec(trimmed)?.[1] ?? "";
    if (opener) {
      if (!fence) fence = opener;
      else if (opener[0] === fence[0] && opener.length >= fence.length) fence = "";
      continue;
    }
    if (fence) continue;

    MARKDOWN_LINK_RE.lastIndex = 0;
    let linkMatch: RegExpExecArray | null;
    while ((linkMatch = MARKDOWN_LINK_RE.exec(trimmed)) !== null) {
      if (linkMatch.index > 0 && trimmed[linkMatch.index - 1] === "!") continue;
      const parsed = parseSourceLocationFromHref(linkMatch[2]);
      if (!parsed) continue;
      if (
        parsed.page !== undefined
        || parsed.highlightId !== undefined
        || parsed.timestampSeconds !== undefined
      ) {
        return parsed;
      }
      if (!fallback) {
        fallback = parsed;
      }
    }
  }

  return fallback;
}
