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

/** After dictation ends, keep committed speech in the field (drop unfinalized interim). */
export function finalizeAtCaret(before: string, after: string, committed: string): string {
  return composeAtCaret(before, after, committed, "");
}

/** Append a server transcript chunk after existing composer text. */
export function appendTranscript(existing: string, chunk: string): string {
  const a = existing.trimEnd();
  const b = chunk.trim();
  if (!b) return existing;
  if (!a) return b;
  return a + (/\s$/.test(a) ? "" : " ") + b;
}