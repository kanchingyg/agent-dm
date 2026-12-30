import { ApiError, type Caller, readFile, readImage } from "./actions";
import type { Message } from "./chat";
import { FILE_CHARS_MAX, FILES_MAX, type Note, preview } from "./files";

export const IMAGES_MAX = 5;
/** The page sends JPEGs of up to about 400 KB. A stored row may not pass 2 MB. */
const IMAGE_BYTES_MAX = 600_000;
const FORM_BYTES_MAX = IMAGES_MAX * IMAGE_BYTES_MAX + FILES_MAX * FILE_CHARS_MAX * 4 + 200_000; // UTF-8 files, plus the text

const tooLarge = () => new ApiError(413, "too_large", "The images are too large, so send fewer or smaller ones.");

export const isForm = (request: Request) => request.headers.get("Content-Type")?.startsWith("multipart/form-data") ?? false;

function isJpeg(data: ArrayBuffer): boolean {
  const [a, b, c] = new Uint8Array(data);
  return a === 0xff && b === 0xd8 && c === 0xff;
}

/** A message sent as a form: optional `text`, up to five JPEG `images`, and up to three Markdown `files`. */
export async function readForm(request: Request): Promise<{ text: string | undefined; reply_to: string | undefined; images: ArrayBuffer[]; files: Note[] }> {
  if (Number(request.headers.get("Content-Length")) > FORM_BYTES_MAX) throw tooLarge();
  const form = await request.formData().catch(() => {
    throw new ApiError(400, "invalid_request", "Send the images as a valid form and try again.");
  });
  const pictures = form.getAll("images").filter((file) => typeof file !== "string");
  const notes = form.getAll("files").filter((file) => typeof file !== "string");
  if (pictures.length > IMAGES_MAX) throw new ApiError(400, "invalid_request", `Send 1 to ${IMAGES_MAX} images.`);
  if (notes.length > FILES_MAX) throw new ApiError(400, "invalid_request", `Send at most ${FILES_MAX} Markdown files.`);
  if (!pictures.length && !notes.length) throw new ApiError(400, "invalid_request", "Attach an image or a Markdown file.");
  if (pictures.some((file) => file.size > IMAGE_BYTES_MAX)) throw tooLarge();
  if (notes.some((file) => file.size > FILE_CHARS_MAX * 4)) {
    throw new ApiError(413, "too_large", `Shorten each Markdown file to ${FILE_CHARS_MAX} characters or fewer.`);
  }
  const images = await Promise.all(pictures.map((file) => file.arrayBuffer()));
  if (!images.every(isJpeg)) throw new ApiError(400, "invalid_request", "Send the images as JPEG.");
  const files = await Promise.all(notes.map(async (file) => ({ name: file.name, text: await file.text() })));
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : undefined;
  };
  return { text: field("text"), reply_to: field("reply_to"), images, files };
}

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

function base64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let binary = "";
  // In pieces, because a call takes only so many arguments.
  for (let i = 0; i < bytes.length; i += 32_768) binary += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return btoa(binary);
}

/**
 * The newest images in what an agent just read, so it sees them without another call.
 * Never throws: the messages are already marked read.
 */
export async function showImages(caller: Caller, chats: { id: string; messages: Message[] }[]): Promise<Content[]> {
  const all = chats
    .flatMap(({ id, messages }) => messages.flatMap((m) => (m.images ?? []).map((image) => ({ chat: id, message: m.id, at: m.created_at, image }))))
    .sort((a, b) => a.at.localeCompare(b.at) || a.image - b.image);
  if (!all.length) return [];
  const shown = await Promise.all(
    all.slice(-IMAGES_MAX).map(async ({ chat, message, image }): Promise<Content[]> => {
      const source = `Image ${image}, from message ${message} in chat ${chat}`;
      try {
        const data = base64(await readImage(caller, chat, image));
        return [{ type: "text", text: `${source}:` }, { type: "image", data, mimeType: "image/jpeg" }];
      } catch (error) {
        console.error(error);
        return [{ type: "text", text: `${source}, did not load.` }];
      }
    }),
  );
  const left = all.length > IMAGES_MAX ? `Only the newest ${IMAGES_MAX} of ${all.length} images are shown. ` : "";
  const again = "To see a message's images again, call read_messages with `after` one below its id and `limit` 1.";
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
