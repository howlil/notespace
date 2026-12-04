import { request } from "./client";

export const ALLOWED_MEDIA_ACCEPT =
  "application/pdf,video/mp4,video/webm,video/ogg,video/quicktime,audio/mpeg,audio/mp4,audio/ogg,audio/wav,audio/webm,audio/flac,audio/aac";

export async function uploadNoteMediaAsset(
  noteId: string,
  file: File,
): Promise<{ src: string; mimeType: string; assetId: string }> {
  const assetId = crypto.randomUUID();
  const res = await request<{ src: string }>(
    `/api/notes/${encodeURIComponent(noteId)}/assets/${encodeURIComponent(assetId)}`,
    {
      method: "PUT",
      headers: { "Content-Type": file.type },
      body: file,
    },
  );
  return {
    src: res.src,
    mimeType: file.type,
    assetId,
  };
}
