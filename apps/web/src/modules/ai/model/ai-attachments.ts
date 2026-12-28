import type { AIProviderStatus } from "../../../platform/api/ai-api";

export const MAX_AI_ATTACHMENTS = 2;
export const MAX_AI_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const ALLOWED_RASTER_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

export function providerSupportsImages(
  provider: AIProviderStatus | null,
  selectedModelId: string,
): boolean {
  if (!provider || !provider.available) return false;
  if (selectedModelId && provider.models?.length) {
    const matched = provider.models.find((m) => m.id === selectedModelId);
    if (matched) return Boolean(matched.imageInput || provider.imageInput);
  }
  return Boolean(provider.imageInput);
}

export function validateRasterImageFile(
  mimeType: string,
  sizeBytes: number,
  currentCount: number,
): string | null {
  if (currentCount >= MAX_AI_ATTACHMENTS) {
    return `You can attach at most ${MAX_AI_ATTACHMENTS} images per turn.`;
  }
  const normalized = mimeType.trim().toLowerCase();
  if (!ALLOWED_RASTER_MIMES.has(normalized)) {
    return "Only PNG, JPEG, or WebP images can be attached (SVG is blocked).";
  }
  if (sizeBytes <= 0 || sizeBytes > MAX_AI_ATTACHMENT_BYTES * 2) {
    return "Image file is too large (max 2 MiB encoded PNG).";
  }
  return null;
}

export function estimateBase64Bytes(b64: string): number {
  const trimmed = b64.trim();
  if (!trimmed) return 0;
  let padding = 0;
  if (trimmed.endsWith("==")) padding = 2;
  else if (trimmed.endsWith("=")) padding = 1;
  return Math.floor((trimmed.length * 3) / 4) - padding;
}
