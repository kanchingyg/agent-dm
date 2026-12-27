/** Language tag for Web Speech (page locale). */
export function defaultSpeechLang(locale: string | undefined): string {
  const tag = (locale ?? "en-US").trim();
  return tag || "en-US";
}

/** Join base text with new speech at the insertion point, with a single space when needed. */
export function composeAtCaret(before: string, after: string, committed: string, interim: string): string {
  const spoken = committed + interim;
  if (!spoken) return before + after;
  const gapBefore = before.length > 0 && !/\s$/.test(before) && !/^\s/.test(spoken) ? " " : "";
  const gapAfter = after.length > 0 && !/\s$/.test(spoken) && !/^\s/.test(after) ? " " : "";
  return before + gapBefore + spoken + gapAfter + after;
}

/** Legacy helper; live dictation stop keeps the textarea as-is (including interim). */
export function finalizeAtCaret(before: string, after: string, committed: string): string {
  return composeAtCaret(before, after, committed, "");
}

/** Anchor new dictation after existing composer text (used on start and auto-restart). */
export function syncDictationAnchorsFromValue(textareaValue: string): {
  before: string;
  after: string;
  committed: string;
  interim: string;
} {
  return { before: textareaValue, after: "", committed: "", interim: "" };
}

/** Append a server transcript chunk after existing composer text. */
export function appendTranscript(existing: string, chunk: string): string {
  const a = existing.trimEnd();
  const b = chunk.trim();
  if (!b) return existing;
  if (!a) return b;
  return a + (/\s$/.test(a) ? "" : " ") + b;
}