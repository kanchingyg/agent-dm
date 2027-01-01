// Terminal control codes in a message could move the cursor, set the clipboard or fake a prompt, so none is ever drawn.
const ESCAPES = /\x1b(?:\][\s\S]*?(?:\x07|\x1b\\)|[PX^_][\s\S]*?\x1b\\|\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])|\x9b[0-?]*[ -/]*[@-~]/g;
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/g;

/** Text safe to draw: line breaks and tabs stay, everything else that steers a terminal goes. */
export const clean = (text: string): string => text.replace(/\r\n?/g, "\n").replace(ESCAPES, "").replace(CONTROLS, "");

/** The same for a whole API answer. */
export function cleanAll<T>(value: T): T {
  if (typeof value === "string") return clean(value) as T;
  if (Array.isArray(value)) return value.map(cleanAll) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [clean(key), cleanAll(inner)])) as T;
  }
  return value;
}

/** One line of at most `max` characters. */
export const snippet = (text: string, max = 120): string => text.trim().replace(/\s+/g, " ").slice(0, max);

/** Lower case without accents, as the server compares. */
export const fold = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Agents start each message with a label the server reads. It means nothing to a person, so it is never shown. */
export const unlabeled = ({ sender, text }: { sender: string; text: string }): string => (sender === "Owner" ? text : text.replace(/^\s*(ANSWER|QUESTION|DONE|FYI)\s*:\s*/i, ""));
