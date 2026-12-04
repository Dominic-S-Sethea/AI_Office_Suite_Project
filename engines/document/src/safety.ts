export const MAX_DOCUMENT_IMAGE_BYTES = 2 * 1024 * 1024;
const SAFE_RASTER_IMAGE_DATA_URI_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

export function isSafeDocumentHref(raw: string): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) return false;
  if (/^https:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "https:" && parsed.hostname.length > 0;
    } catch {
      return false;
    }
  }
  if (/^mailto:/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "mailto:") return false;
      const recipients = decodeURIComponent(parsed.pathname)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      return (
        recipients.length > 0 &&
        recipients.every((email) => /^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/.test(email))
      );
    } catch {
      return false;
    }
  }
  return false;
}

export function sanitizeDocumentHref(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return isSafeDocumentHref(trimmed) ? trimmed : undefined;
}

export function validateSafeRasterImageDataUri(
  raw: unknown,
  maxBytes = MAX_DOCUMENT_IMAGE_BYTES,
):
  | { ok: true; src: string; mime: "image/png" | "image/jpeg" | "image/webp"; base64: string; byteLength: number }
  | { ok: false; message: string } {
  if (typeof raw !== "string") {
    return { ok: false, message: "Image src must be a string." };
  }
  const trimmed = raw.trim();
  const match = trimmed.match(SAFE_RASTER_IMAGE_DATA_URI_RE);
  if (!match) {
    return {
      ok: false,
      message: "Only PNG, JPEG, and WebP base64 images are allowed (SVG and external URLs are blocked).",
    };
  }
  const subtype = match[1] as "png" | "jpeg" | "webp";
  const base64 = match[2]!;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const byteLength = Math.floor((base64.length * 3) / 4) - padding;
  if (!Number.isFinite(byteLength) || byteLength <= 0 || byteLength > maxBytes) {
    return {
      ok: false,
      message: `Image byte size must be > 0 and <= ${maxBytes} bytes.`,
    };
  }
  return {
    ok: true,
    src: trimmed,
    mime: `image/${subtype}`,
    base64,
    byteLength,
  };
}
