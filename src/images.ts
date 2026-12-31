import { ApiError, type Caller, readFile, readImage, readImageRecord } from "./actions";
import type { Message, MessageImage } from "./chat";
import { FILE_CHARS_MAX, FILES_MAX, type Note, preview } from "./files";

export const IMAGES_MAX = 3;
export const IMAGE_BYTES_MAX = 1_000_000;
/** Base64 expands by 4/3; a little room for padding and a data: prefix someone may paste. */
const IMAGE_BASE64_MAX = Math.ceil((IMAGE_BYTES_MAX * 4) / 3) + 8;
const FORM_BYTES_MAX = IMAGES_MAX * IMAGE_BYTES_MAX + FILES_MAX * FILE_CHARS_MAX * 4 + 200_000;

export type ImageMime = "image/png" | "image/jpeg" | "image/webp";
export type ImageAttach = { name: string; mime: ImageMime; data: ArrayBuffer };
export type ImageInput = { name: string; mime: ImageMime; data_base64: string };

export const IMAGE_NAME = /^[\p{L}\p{N} ._()'-]{1,72}\.(png|jpe?g|webp)$/iu;

const tooLarge = (one = false) =>
  new ApiError(413, "too_large", one ? `Each image must be ${IMAGE_BYTES_MAX.toLocaleString()} bytes or smaller.` : "The images are too large, so send fewer or smaller ones.");

export const isForm = (request: Request) => request.headers.get("Content-Type")?.startsWith("multipart/form-data") ?? false;

/** PNG, JPEG, and WebP only — no SVG or HTML masquerading as images. */
export function sniffImage(data: Uint8Array): ImageMime | null {
  if (data.length < 12) return null;
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return "image/png";
  if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) {
    return "image/webp";
  }
  return null;
}

const defaultName = (mime: ImageMime): string => ({ "image/jpeg": "image.jpg", "image/png": "image.png", "image/webp": "image.webp" })[mime];

export function decodeImageBase64(value: string): ArrayBuffer {
  const raw = value.trim();
  const data = raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw;
  if (data.length > IMAGE_BASE64_MAX) throw tooLarge(true);
  let binary: string;
  try {
    binary = atob(data);
  } catch {
    throw new ApiError(400, "invalid_request", "data_base64 is not valid base64.");
  }
  if (binary.length > IMAGE_BYTES_MAX) throw tooLarge(true);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export function imageProblem(images: ImageInput[] | undefined): { status: 400 | 413; code: "invalid_request" | "too_large"; message: string } | null {
  const list = images ?? [];
  if (list.length > IMAGES_MAX) return { status: 400, code: "invalid_request", message: `Send at most ${IMAGES_MAX} images.` };
  for (const image of list) {
    if (!IMAGE_NAME.test(image.name)) {
      return { status: 400, code: "invalid_request", message: "Name each image like chart.png or shot.webp, with letters, numbers, spaces, dots, apostrophes, parentheses or hyphens." };
    }
    if (!["image/png", "image/jpeg", "image/webp"].includes(image.mime)) {
      return { status: 400, code: "invalid_request", message: "Each image mime must be image/png, image/jpeg, or image/webp." };
    }
    let data: ArrayBuffer;
    try {
      data = decodeImageBase64(image.data_base64);
    } catch (error) {
      if (error instanceof ApiError) return { status: error.status as 400 | 413, code: error.code as "invalid_request" | "too_large", message: error.message };
      return { status: 400, code: "invalid_request", message: "data_base64 is not valid base64." };
    }
    const mime = sniffImage(new Uint8Array(data));
    if (!mime) return { status: 400, code: "invalid_request", message: "Send PNG, JPEG, or WebP bytes that match the image magic numbers." };
    if (mime !== image.mime) return { status: 400, code: "invalid_request", message: `The bytes are ${mime}, not ${image.mime}.` };
  }
  return null;
}

export function decodeImages(images: ImageInput[] | undefined): ImageAttach[] {
  const problem = imageProblem(images);
  if (problem) throw new ApiError(problem.status, problem.code, problem.message);
  return (images ?? []).map((image) => ({ name: image.name, mime: image.mime, data: decodeImageBase64(image.data_base64) }));
}

function readUpload(data: ArrayBuffer, name: string): ImageAttach {
  const bytes = new Uint8Array(data);
  const mime = sniffImage(bytes);
  if (!mime) throw new ApiError(400, "invalid_request", "Send PNG, JPEG, or WebP images.");
  if (bytes.length > IMAGE_BYTES_MAX) throw tooLarge(true);
  const trimmed = name.trim();
  const safe = IMAGE_NAME.test(trimmed) ? trimmed : defaultName(mime);
  if (IMAGE_NAME.test(trimmed) && mimeForName(trimmed) !== mime) {
    throw new ApiError(400, "invalid_request", `The file ${trimmed} is not ${mimeForName(trimmed)} bytes.`);
  }
  return { name: safe, mime, data };
}

function mimeForName(name: string): ImageMime | null {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  return null;
}

/** A message sent as a form: optional `text`, up to three image `images`, and up to three Markdown `files`. */
export async function readForm(request: Request): Promise<{ text: string | undefined; reply_to: string | undefined; client_id: string | undefined; images: ImageAttach[]; files: Note[] }> {
  if (Number(request.headers.get("Content-Length")) > FORM_BYTES_MAX) throw tooLarge();
  const form = await request.formData().catch(() => {
    throw new ApiError(400, "invalid_request", "Send the images as a valid form and try again.");
  });
  const pictures = form.getAll("images").filter((file) => typeof file !== "string");
  const notes = form.getAll("files").filter((file) => typeof file !== "string");
  if (pictures.length > IMAGES_MAX) throw new ApiError(400, "invalid_request", `Send at most ${IMAGES_MAX} images.`);
  if (notes.length > FILES_MAX) throw new ApiError(400, "invalid_request", `Send at most ${FILES_MAX} Markdown files.`);
  if (!pictures.length && !notes.length) throw new ApiError(400, "invalid_request", "Attach an image or a Markdown file.");
  if (notes.some((file) => file.size > FILE_CHARS_MAX * 4)) {
    throw new ApiError(413, "too_large", `Shorten each Markdown file to ${FILE_CHARS_MAX} characters or fewer.`);
  }
  const images = await Promise.all(pictures.map(async (file) => readUpload(await file.arrayBuffer(), file.name)));
  const files = await Promise.all(notes.map(async (file) => ({ name: file.name, text: await file.text() })));
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : undefined;
  };
  return { text: field("text"), reply_to: field("reply_to"), client_id: field("client_id"), images, files };
}

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

function base64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32_768) binary += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return btoa(binary);
}

/** One image by id, from a message or the folder. */
export async function showImage(caller: Caller, chatId: string, id: number): Promise<Content[]> {
  const { mime, data } = await readImageRecord(caller, chatId, id);
  return [{ type: "image", data: base64(data), mimeType: mime }];
}

/**
 * The newest images in what an agent just read, so it sees them without another call.
 * Never throws: the messages are already marked read.
 */
export async function showImages(caller: Caller, chats: { id: string; messages: Message[] }[]): Promise<Content[]> {
  const all = chats
    .flatMap(({ id, messages }) =>
      messages.flatMap((m) => (m.images ?? []).map((image) => ({ chat: id, message: m.id, at: m.created_at, image: image.id, mime: image.mime, name: image.name }))),
    )
    .sort((a, b) => a.at.localeCompare(b.at) || a.image - b.image);
  if (!all.length) return [];
  const shown = await Promise.all(
    all.slice(-IMAGES_MAX).map(async ({ chat, message, image, mime, name }): Promise<Content[]> => {
      const source = `${name} (image ${image}), from message ${message} in chat ${chat}`;
      try {
        const data = base64(await readImage(caller, chat, image));
        return [{ type: "text", text: `${source}:` }, { type: "image", data, mimeType: mime }];
      } catch (error) {
        console.error(error);
        return [{ type: "text", text: `${source}, did not load.` }];
      }
    }),
  );
  const left = all.length > IMAGES_MAX ? `Only the newest ${IMAGES_MAX} of ${all.length} images are shown. ` : "";
  const again = "To see an image again, call read_image with its id.";
  return [...shown.flat(), { type: "text", text: left + again }];
}

/** Markdown files from what an agent just read. Long ones are cut, because every new session reads them again. */
export async function showFiles(caller: Caller, chats: { id: string; messages: Message[] }[]): Promise<Content[]> {
  const all = chats.flatMap(({ id, messages }) => messages.flatMap((m) => (m.files ?? []).map((file) => ({ chat: id, message: m.id, file }))));
  if (!all.length) return [];
  const shown = await Promise.all(
    all.slice(-FILES_MAX).map(async ({ chat, message, file }, i, { length }): Promise<Content> => {
      try {
        const got = await readFile(caller, chat, file.id);
        return { type: "text", text: `File ${file.id} ${got.name}, from message ${message} in chat ${chat}:\n${preview(got.text, file.id, i === length - 1)}` };
      } catch (error) {
        console.error(error);
        return { type: "text", text: `File ${file.id} ${file.name}, from message ${message} in chat ${chat}, did not load.` };
      }
    }),
  );
  const left = all.length > FILES_MAX ? `Only the newest ${FILES_MAX} of ${all.length} Markdown files are shown. Call read_file for the others.` : "Call read_file with a file id to read one again.";
  return [...shown, { type: "text", text: left }];
}

export function imagePath(chatId: string, image: Pick<MessageImage, "id">): string {
  return `/api/chats/${encodeURIComponent(chatId)}/images/${image.id}`;
}