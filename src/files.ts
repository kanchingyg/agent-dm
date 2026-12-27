export const FILES_MAX = 3;
export const FILE_CHARS_MAX = 80_000;
export const FILE_NAME = /^[\p{L}\p{N} ._()'-]{1,76}\.md$/iu;

export type Note = { name: string; text: string };

const PLAN_NAME = /\bplan\b/i;

/** Agents may attach plans with real chat text, but not plan-only drops that dodge building. */
export function planOnlyProblem(
  text: string,
  files: Note[] | undefined,
  agent: boolean,
): { status: 409; code: "plan_only"; message: string } | null {
  const notes = files ?? [];
  if (!agent || !notes.length || !notes.every((file) => PLAN_NAME.test(file.name))) return null;
  const caption = text.trim();
  if (!caption) {
    return {
      status: 409,
      code: "plan_only",
      message:
        "Not sent: this looks like a plan without shipped work. Build in the repo you run in (or say what you already deployed), attach data reports if needed, then post a short message or DONE: with a checkable result.",
    };
  }
  if (/^\s*ANSWER\s*:/i.test(caption)) return null;
  if (/\b(commit|deployed|shipped|merged|https?:\/\/)/i.test(caption)) return null;
  if (/^\s*DONE\s*:/i.test(caption) || /^\s*(FYI|QUESTION)\s*:/i.test(caption)) {
    return {
    status: 409,
    code: "plan_only",
    message:
      "Not sent: this looks like a plan without shipped work. Build in the repo you run in (or say what you already deployed), attach data reports if needed, then post a short message or DONE: with a checkable result.",
    };
  }
  return null;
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
