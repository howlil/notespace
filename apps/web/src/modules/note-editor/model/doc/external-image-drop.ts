import {
  emptyNoteDocument,
  generateBlockId,
  type NoteBlockNode,
  type NoteDocument,
  type NoteImageBlockNode,
  type NoteMediaBlockNode,
  type NoteMediaBlockType,
} from "../../../../entities/note.ts";

export type ExtractedExternalImage =
  | { kind: "file"; file: File }
  | { kind: "url"; src: string; alt: string };

export type ExternalFileResourceType = "image" | "pdf" | "video" | "file";

export type ExtractedExternalResource =
  | { kind: "file"; file: File; resourceType: ExternalFileResourceType }
  | { kind: "image-url"; src: string; label: string }
  | { kind: "link"; url: string; label: string };

export type DataTransferLike = {
  types?: ArrayLike<string> | Iterable<string>;
  files?: ArrayLike<File> | Iterable<File>;
  items?: ArrayLike<{ kind?: string; type?: string; getAsFile?: () => File | null }> | Iterable<{ kind?: string; type?: string; getAsFile?: () => File | null }>;
  getData?: (format: string) => string;
};

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico|jfif)$/i;
const VIDEO_FILE_EXT_RE = /\.(mp4|webm|ogg|mov|m4v)$/i;
const PDF_FILE_EXT_RE = /\.pdf$/i;
const IMAGE_FORMAT_QUERY_RE = /^(png|jpe?g|gif|webp|avif|svg|bmp)$/i;
const KNOWN_DIRECT_IMAGE_HOSTS = new Set([
  "images.unsplash.com",
  "pbs.twimg.com",
  "i.imgur.com",
  "i.redd.it",
  "i.pinimg.com",
  "lh3.googleusercontent.com",
  "lh4.googleusercontent.com",
  "lh5.googleusercontent.com",
  "lh6.googleusercontent.com",
  "encrypted-tbn0.gstatic.com",
  "encrypted-tbn1.gstatic.com",
  "encrypted-tbn2.gstatic.com",
  "encrypted-tbn3.gstatic.com",
  "upload.wikimedia.org",
  "media.tenor.com",
  "media.giphy.com",
]);

const DATA_IMAGE_URI_RE = /^data:(image\/(?:png|jpeg|jpg|gif|webp|avif|bmp|svg\+xml));base64,([a-z0-9+/=\s]+)$/i;
const EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
};

function toArray<T>(value: ArrayLike<T> | Iterable<T> | undefined | null): T[] {
  if (!value) return [];
  return Array.from(value);
}

function isInternalNotespaceDrag(types: readonly string[]): boolean {
  return types.some((t) => t.toLowerCase().startsWith("application/x-notespace-"));
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#([0-9]+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
}

export function isSafeExternalImageHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("//") || /[\r\n\s]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    return (protocol === "http:" || protocol === "https:") && parsed.host.length > 0;
  } catch {
    return false;
  }
}

export function looksLikeDirectImageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!isSafeExternalImageHttpUrl(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const pathname = decodeURIComponent(parsed.pathname);
    if (IMAGE_FILE_EXT_RE.test(pathname)) return true;
    const host = parsed.hostname.toLowerCase();
    if (KNOWN_DIRECT_IMAGE_HOSTS.has(host) && pathname.length > 1) return true;
    for (const key of ["format", "fm", "ext", "f"]) {
      const val = parsed.searchParams.get(key);
      if (val && IMAGE_FORMAT_QUERY_RE.test(val.trim())) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function sanitizeFileBaseName(raw: string): string {
  const cleaned = raw
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return cleaned || "dropped-image";
}

export function dataUriToImageFile(dataUri: string, altHint = ""): File | null {
  const match = DATA_IMAGE_URI_RE.exec(dataUri.trim());
  if (!match) return null;
  const rawMime = match[1].toLowerCase();
  const mime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const base64 = match[2].replace(/\s+/g, "");
  // Reject suspiciously tiny 1x1 spacer GIFs (< 64 bytes) often used as lazy-load placeholders
  if (mime === "image/gif" && base64.length < 72) return null;
  try {
    const binary = atob(base64);
    if (binary.length === 0 || binary.length > 20 * 1024 * 1024) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const ext = EXTENSION_BY_MIME[mime] ?? "png";
    const name = `${sanitizeFileBaseName(altHint)}.${ext}`;
    return new File([bytes], name, { type: mime });
  } catch {
    return null;
  }
}

function parseTagAttributes(tagSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(tagSource)) !== null) {
    const name = match[1].toLowerCase();
    const rawValue = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeHtmlEntities(rawValue.trim());
  }
  return attrs;
}

function firstUrlFromSrcset(srcset: string): string {
  const firstEntry = srcset.split(",")[0]?.trim() ?? "";
  return firstEntry.split(/\s+/)[0]?.trim() ?? "";
}

function labelFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const segment = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() ?? "");
    const stripped = segment.replace(IMAGE_FILE_EXT_RE, "").replace(/[-_]+/g, " ").trim();
    if (stripped) return stripped.slice(0, 80);
    return parsed.hostname.replace(/^www\./i, "");
  } catch {
    return url.slice(0, 80);
  }
}

function linkLabelFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, "");
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length === 0) return host;
    const last = decodeURIComponent(segments[segments.length - 1] ?? "").trim();
    if (PDF_FILE_EXT_RE.test(last) || VIDEO_FILE_EXT_RE.test(last) || IMAGE_FILE_EXT_RE.test(last)) {
      return last.slice(0, 80);
    }
    const shortPath = segments.slice(-2).map((s) => decodeURIComponent(s)).join("/");
    return `${host}/${shortPath}`.slice(0, 80);
  } catch {
    return url.slice(0, 80);
  }
}

function extractImagesFromHtml(html: string): ExtractedExternalImage[] {
  const results: ExtractedExternalImage[] = [];
  const seenUrls = new Set<string>();
  const imgTagRe = /<img\b([^>]*?)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = imgTagRe.exec(html)) !== null) {
    const attrs = parseTagAttributes(match[1] ?? "");
    const alt = (attrs.alt || attrs.title || "").trim();
    const candidates = [
      attrs["data-src"],
      attrs["data-original"],
      attrs.src,
      attrs.srcset ? firstUrlFromSrcset(attrs.srcset) : "",
    ].filter((value): value is string => Boolean(value && value.trim()));

    // Prefer a real http(s) URL over a tiny spacer data URI, but fall back to a valid data:image URI
    let picked: ExtractedExternalImage | null = null;
    for (const candidate of candidates) {
      if (isSafeExternalImageHttpUrl(candidate)) {
        if (!seenUrls.has(candidate)) {
          seenUrls.add(candidate);
          picked = { kind: "url", src: candidate, alt: alt || labelFromUrl(candidate) };
        }
        break;
      }
    }
    if (!picked) {
      for (const candidate of candidates) {
        if (DATA_IMAGE_URI_RE.test(candidate)) {
          const file = dataUriToImageFile(candidate, alt);
          if (file) {
            picked = { kind: "file", file };
            break;
          }
        }
      }
    }
    if (picked) results.push(picked);
  }
  return results;
}

function extractLinksFromHtml(html: string): Array<{ url: string; label: string }> {
  const results: Array<{ url: string; label: string }> = [];
  const seen = new Set<string>();
  const anchorRe = /<a\b([^>]*?)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html)) !== null) {
    const attrs = parseTagAttributes(match[1] ?? "");
    const href = (attrs.href ?? "").trim();
    if (!isSafeExternalImageHttpUrl(href) || seen.has(href)) continue;
    seen.add(href);
    const innerText = decodeHtmlEntities((match[2] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    results.push({
      url: href,
      label: innerText.slice(0, 90) || linkLabelFromUrl(href),
    });
  }
  return results;
}

function classifyDroppedFile(file: File): ExternalFileResourceType {
  const mime = file.type.toLowerCase();
  if (mime.startsWith("image/") || (!mime && IMAGE_FILE_EXT_RE.test(file.name))) return "image";
  if (mime === "application/pdf" || (!mime && PDF_FILE_EXT_RE.test(file.name))) return "pdf";
  if (mime.startsWith("video/") || (!mime && VIDEO_FILE_EXT_RE.test(file.name))) return "video";
  return "file";
}

function extractAllFiles(dataTransfer: DataTransferLike): File[] {
  const files: File[] = [];
  const seen = new Set<string>();
  const add = (file: File | null | undefined) => {
    if (!file) return;
    const key = `${file.name}:${file.size}:${file.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    files.push(file);
  };

  for (const file of toArray(dataTransfer.files)) {
    add(file);
  }
  if (files.length === 0) {
    for (const item of toArray(dataTransfer.items)) {
      if (item.kind === "file") {
        add(item.getAsFile?.());
      }
    }
  }
  return files;
}

function extractImageFiles(dataTransfer: DataTransferLike): File[] {
  return extractAllFiles(dataTransfer).filter((file) => classifyDroppedFile(file) === "image");
}

function safeGetData(dataTransfer: DataTransferLike, format: string): string {
  if (typeof dataTransfer.getData !== "function") return "";
  try {
    return dataTransfer.getData(format) ?? "";
  } catch {
    return "";
  }
}

/**
 * Broad fast synchronous check safe during `dragover` for ANY external resource
 * (computer files: image/PDF/video/other, or internet drags: <img>, links, URLs).
 */
export function hasPotentialExternalResourceDrop(dataTransfer: DataTransferLike | null | undefined): boolean {
  if (!dataTransfer) return false;
  const types = toArray(dataTransfer.types);
  if (isInternalNotespaceDrag(types)) return false;

  if (toArray(dataTransfer.files).length > 0) return true;
  if (toArray(dataTransfer.items).some((item) => item.kind === "file")) return true;
  return types.some((t) => {
    const lower = t.toLowerCase();
    return lower === "files" || lower === "text/html" || lower === "text/uri-list";
  });
}

/**
 * Extracts image files and external image URLs from a drop or paste `DataTransfer`.
 */
export function extractExternalImagesFromDataTransfer(
  dataTransfer: DataTransferLike | null | undefined,
): ExtractedExternalImage[] {
  if (!dataTransfer) return [];
  const types = toArray(dataTransfer.types);
  if (isInternalNotespaceDrag(types)) return [];

  // 1. Real image files (desktop drag or clipboard bitmap)
  const files = extractImageFiles(dataTransfer);
  if (files.length > 0) {
    return files.map((file) => ({ kind: "file", file }));
  }

  // 2. Dragged webpage <img> in text/html
  const html = safeGetData(dataTransfer, "text/html");
  if (html && /<img\b/i.test(html)) {
    const htmlImages = extractImagesFromHtml(html);
    if (htmlImages.length > 0) return htmlImages;
  }

  // 3. Direct image URLs or data:image URIs in text/uri-list or text/plain
  const rawUriCandidates: string[] = [];
  const uriList = safeGetData(dataTransfer, "text/uri-list");
  if (uriList) {
    for (const line of uriList.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith("#")) rawUriCandidates.push(trimmed);
    }
  }
  const plainText = safeGetData(dataTransfer, "text/plain").trim();
  if (plainText && !plainText.includes("\n") && !/\s/.test(plainText)) {
    rawUriCandidates.push(plainText);
  }

  const results: ExtractedExternalImage[] = [];
  const seen = new Set<string>();
  for (const candidate of rawUriCandidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (DATA_IMAGE_URI_RE.test(candidate)) {
      const file = dataUriToImageFile(candidate);
      if (file) results.push({ kind: "file", file });
      continue;
    }
    if (looksLikeDirectImageUrl(candidate)) {
      results.push({ kind: "url", src: candidate, alt: labelFromUrl(candidate) });
    }
  }

  return results;
}

/**
 * Extracts ANY external resource (files from computer, webpage <img>, direct image URLs,
 * or dragged web links) from a drop `DataTransfer` so Note Cards can insert a compact 1-line row.
 */
export function extractExternalResourcesFromDataTransfer(
  dataTransfer: DataTransferLike | null | undefined,
): ExtractedExternalResource[] {
  if (!dataTransfer) return [];
  const types = toArray(dataTransfer.types);
  if (isInternalNotespaceDrag(types)) return [];

  // 1. Files from computer (image, PDF, video, etc.)
  const files = extractAllFiles(dataTransfer);
  if (files.length > 0) {
    return files.map((file) => ({
      kind: "file" as const,
      file,
      resourceType: classifyDroppedFile(file),
    }));
  }

  // 2. Dragged webpage <img> in text/html (takes precedence over wrapper <a> link)
  const html = safeGetData(dataTransfer, "text/html");
  if (html && /<img\b/i.test(html)) {
    const htmlImages = extractImagesFromHtml(html);
    if (htmlImages.length > 0) {
      return htmlImages.map((img) =>
        img.kind === "file"
          ? { kind: "file" as const, file: img.file, resourceType: "image" as const }
          : { kind: "image-url" as const, src: img.src, label: img.alt || labelFromUrl(img.src) },
      );
    }
  }

  // 3. Dragged webpage <a href="..."> in text/html (preserves human-readable link title)
  if (html && /<a\b/i.test(html)) {
    const links = extractLinksFromHtml(html);
    if (links.length > 0) {
      return links.map((link) =>
        looksLikeDirectImageUrl(link.url)
          ? { kind: "image-url" as const, src: link.url, label: link.label }
          : { kind: "link" as const, url: link.url, label: link.label },
      );
    }
  }

  // 4. Direct URLs in text/uri-list or single-line URL in text/plain
  const rawUriCandidates: string[] = [];
  const uriList = safeGetData(dataTransfer, "text/uri-list");
  if (uriList) {
    for (const line of uriList.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith("#")) rawUriCandidates.push(trimmed);
    }
  }
  const plainText = safeGetData(dataTransfer, "text/plain").trim();
  if (plainText && !plainText.includes("\n") && !/\s/.test(plainText) && isSafeExternalImageHttpUrl(plainText)) {
    rawUriCandidates.push(plainText);
  }

  const results: ExtractedExternalResource[] = [];
  const seen = new Set<string>();
  for (const candidate of rawUriCandidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (DATA_IMAGE_URI_RE.test(candidate)) {
      const file = dataUriToImageFile(candidate);
      if (file) results.push({ kind: "file", file, resourceType: "image" });
      continue;
    }
    if (looksLikeDirectImageUrl(candidate)) {
      results.push({ kind: "image-url", src: candidate, label: labelFromUrl(candidate) });
      continue;
    }
    if (isSafeExternalImageHttpUrl(candidate)) {
      results.push({ kind: "link", url: candidate, label: linkLabelFromUrl(candidate) });
    }
  }

  return results;
}

export function createExternalImageBlock(
  input: { src: string; alt?: string; assetId?: string },
  generateId: () => string = generateBlockId,
): NoteImageBlockNode {
  return {
    type: "imageBlock",
    attrs: {
      blockId: generateId(),
      src: input.src.trim(),
      ...(input.alt?.trim() ? { alt: input.alt.trim() } : {}),
      ...(input.assetId?.trim() ? { assetId: input.assetId.trim() } : {}),
    },
  };
}

export function createCompactResourceBlock(
  input: {
    mediaType?: NoteMediaBlockType;
    src: string;
    title: string;
    mimeType?: string;
    assetId?: string;
    noteId?: string;
  },
  generateId: () => string = generateBlockId,
): NoteMediaBlockNode {
  return {
    type: "mediaBlock",
    attrs: {
      blockId: generateId(),
      mediaType: input.mediaType ?? "file",
      src: input.src.trim(),
      title: input.title.trim() || "Resource",
      ...(input.mimeType?.trim() ? { mimeType: input.mimeType.trim() } : {}),
      ...(input.assetId?.trim() ? { assetId: input.assetId.trim() } : {}),
      ...(input.noteId?.trim() ? { noteId: input.noteId.trim() } : {}),
    },
  };
}

function isBlankParagraphBlock(block: NoteBlockNode): boolean {
  if (block.type !== "paragraph") return false;
  if (!block.content || block.content.length === 0) return true;
  return block.content.every((node) => node.type === "text" && node.text.trim() === "");
}

export type NoteDocumentBlockInsertionTarget = {
  targetBlockId?: string | null;
  position?: "before" | "after";
  fallbackIndex?: number;
};

/**
 * Inserts one or more blocks into a NoteDocument at a target block position (before/after)
 * or fallback index, without clobbering existing content. Defaults to appending at the end.
 */
export function insertBlocksIntoNoteDocument(
  current: NoteDocument | undefined,
  blocks: readonly NoteBlockNode[],
  target?: NoteDocumentBlockInsertionTarget | null,
): NoteDocument {
  const doc = current && current.type === "doc" && Array.isArray(current.content)
    ? current
    : emptyNoteDocument();
  if (blocks.length === 0) return doc;
  const existing = doc.content;
  if (existing.length === 1 && isBlankParagraphBlock(existing[0])) {
    return {
      type: "doc",
      version: 2,
      content: [...blocks],
    };
  }
  let insertAt = existing.length;
  if (target) {
    const targetId = target.targetBlockId?.trim();
    const matchedIdx = targetId
      ? existing.findIndex((block) => block.attrs?.blockId === targetId)
      : -1;
    if (matchedIdx >= 0) {
      insertAt = target.position === "before" ? matchedIdx : matchedIdx + 1;
    } else if (typeof target.fallbackIndex === "number" && Number.isFinite(target.fallbackIndex)) {
      insertAt = Math.max(0, Math.min(existing.length, Math.trunc(target.fallbackIndex)));
    }
  }
  const nextContent = [...existing];
  nextContent.splice(insertAt, 0, ...blocks);
  return {
    type: "doc",
    version: 2,
    content: nextContent,
  };
}

/**
 * Appends one or more blocks to a NoteDocument without clobbering existing content.
 */
export function appendBlocksToNoteDocument(
  current: NoteDocument | undefined,
  blocks: readonly NoteBlockNode[],
): NoteDocument {
  return insertBlocksIntoNoteDocument(current, blocks);
}
