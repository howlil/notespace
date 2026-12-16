import { trackDesktopMutation } from "../runtime/durability-barrier.ts";
import type { LocalImageAsset } from "./image-types";

function assetUrl(workspaceId: string, assetId: string) {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(assetId)}`;
}

export function createImageApi(fetcher: typeof fetch = globalThis.fetch) {
  return {
    async uploadRemoteImageAsset(
      workspaceId: string,
      id: string,
      blob: Blob,
    ) {
      return trackDesktopMutation(async () => {
        const response = await fetcher(assetUrl(workspaceId, id), {
          method: "PUT",
          headers: { "Content-Type": blob.type || "application/octet-stream" },
          body: blob,
          signal: AbortSignal.timeout(20_000),
        });

        // A 404 means ownership disappeared while the upload was in flight.
        if (response.status === 404) return false;
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(body?.error || "Could not store image on this Notespace instance.");
        }
        return true;
      });
    },

    async uploadNoteImageAsset(
      noteId: string,
      assetId: string,
      blob: Blob,
    ): Promise<{ src: string }> {
      return trackDesktopMutation(async () => {
        const response = await fetcher(
          `/api/notes/${encodeURIComponent(noteId)}/assets/${encodeURIComponent(assetId)}`,
          {
            method: "PUT",
            headers: { "Content-Type": blob.type || "application/octet-stream" },
            body: blob,
            signal: AbortSignal.timeout(20_000),
          },
        );

        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(body?.error || "Could not store image for this Note.");
        }
        const body = (await response.json()) as { src?: string };
        if (!body?.src) {
          throw new Error("Server did not return an image source path.");
        }
        return { src: body.src };
      });
    },

    async loadRemoteImageAsset(
      workspaceId: string,
      id: string,
    ): Promise<LocalImageAsset | null> {
      const response = await fetcher(assetUrl(workspaceId, id), {
        signal: AbortSignal.timeout(20_000),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Could not load image from this Notespace instance.");

      const blob = await response.blob();
      const createdAtHeader = response.headers.get("X-Notespace-Created-At");
      const createdAt = createdAtHeader ? Date.parse(createdAtHeader) : Date.now();

      return {
        id,
        workspaceId,
        blob,
        mimeType: blob.type || response.headers.get("Content-Type") || "application/octet-stream",
        createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
      };
    },
  };
}

const defaultImageApi = createImageApi();

export const uploadRemoteImageAsset = defaultImageApi.uploadRemoteImageAsset;
export const uploadNoteImageAsset = defaultImageApi.uploadNoteImageAsset;
export const loadRemoteImageAsset = defaultImageApi.loadRemoteImageAsset;
