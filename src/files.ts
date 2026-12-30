export const FILES_MAX = 3;
export const FILE_CHARS_MAX = 80_000;
export const FILE_NAME = /^[\p{L}\p{N} ._()'-]{1,76}\.md$/iu;

/** What an agent gets of a file without asking for it: the newest one in full up to the first limit, any other up to the second. */
const NEWEST_FULL = 8_000;
const PREVIEW = 2_000;
const PREVIEW_END = 500;

/** The start and end of a long file, with how to open all of it. */
export function preview(text: string, fileId: number, newest: boolean): string {
  if (text.length <= (newest ? NEWEST_FULL : PREVIEW)) return text;
  const cut = text.length - PREVIEW;
  return `${text.slice(0, PREVIEW - PREVIEW_END)}\n\n[… ${cut} of ${text.length} characters left out. Call read_file with file_id ${fileId} for the whole file.]\n\n${text.slice(-PREVIEW_END)}`;
}

export type Note = { name: string; text: string };

export function folderProblem(name: string, text: string): { status: 400 | 413; code: "invalid_request" | "too_large"; message: string } | null {
  return noteProblem([{ name, text }]);
}

export function noteProblem(files: Note[] | undefined): { status: 400 | 413; code: "invalid_request" | "too_large"; message: string } | null {
  const notes = files ?? [];
  if (notes.length > FILES_MAX) return { status: 400, code: "invalid_request", message: `Send at most ${FILES_MAX} Markdown files.` };
  for (const file of notes) {
    if (!FILE_NAME.test(file.name)) return { status: 400, code: "invalid_request", message: "Name each Markdown file like report.md, with letters, numbers, spaces, dots, apostrophes, parentheses or hyphens." };
    if (!file.text.trim()) return { status: 400, code: "invalid_request", message: "A Markdown file cannot be empty." };
    if (file.text.length > FILE_CHARS_MAX) return { status: 413, code: "too_large", message: `Shorten each Markdown file to ${FILE_CHARS_MAX} characters or fewer.` };
  }
  return null;
}
