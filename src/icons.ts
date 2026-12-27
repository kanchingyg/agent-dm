import { ApiError } from "./actions";

/** Static and short animated icons; keeps SQLite rows small on the free tier. */
export const ICON_BYTES_MAX = 300_000;
const FORM_BYTES_MAX = ICON_BYTES_MAX + 50_000;
/** Small enough for a practical MCP tool argument when curl is awkward. */
export const ICON_BASE64_MAX = 48_000;

const tooLarge = () => new ApiError(413, "too_large", "The icon is too large. Use a smaller image (under 300 KB).");

export type IconMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

/** SVG and HTML are rejected so uploaded bytes cannot run as markup. */
export function sniffIcon(data: Uint8Array): IconMime | null {
  if (data.length < 12) return null;
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return "image/png";
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) return "image/gif";
  if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) {
    return "image/webp";
  }
  return null;
}

export function validateIcon(data: ArrayBuffer): { mime: IconMime; bytes: Uint8Array } {
  const bytes = new Uint8Array(data);
  const mime = sniffIcon(bytes);
  if (!mime) throw new ApiError(400, "invalid_request", "Send a PNG, JPEG, GIF, or WebP icon.");
  if (bytes.length > ICON_BYTES_MAX) throw tooLarge();
  return { mime, bytes };
}

export const isIconForm = (request: Request) => request.headers.get("Content-Type")?.startsWith("multipart/form-data") ?? false;

export async function readIconForm(request: Request): Promise<ArrayBuffer> {
  if (Number(request.headers.get("Content-Length")) > FORM_BYTES_MAX) throw tooLarge();
  const form = await request.formData().catch(() => {
    throw new ApiError(400, "invalid_request", "Send the icon as multipart form data with field `icon`.");
  });
  const file = form.get("icon");
  if (!file || typeof file === "string") throw new ApiError(400, "invalid_request", "Attach one file in form field `icon`.");
  if (file.size > ICON_BYTES_MAX) throw tooLarge();
  return file.arrayBuffer();
}

export function decodeIconBase64(value: string): ArrayBuffer {
  const raw = value.trim();
  const data = raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw;
  if (data.length > (ICON_BASE64_MAX * 4) / 3) throw tooLarge();
  let binary: string;
  try {
    binary = atob(data);
  } catch {
    throw new ApiError(400, "invalid_request", "image_base64 is not valid base64.");
  }
  if (binary.length > ICON_BASE64_MAX) throw tooLarge();
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}
