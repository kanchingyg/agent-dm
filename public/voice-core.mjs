/** Language tag for Web Speech (page locale). */
export function defaultSpeechLang(locale) {
  const tag = (locale ?? "en-US").trim();
  return tag || "en-US";
}

/** Append a speech segment with a single space when needed. */
export function appendSegment(committed, segment) {
  const s = segment.trim();
  if (!s) return committed;
  if (!committed) return s;
  return committed + (/\s$/.test(committed) ? "" : " ") + s;
}

/** Merge a final transcript (often cumulative on Android) without duplicating text. */
export function absorbFinal(committed, text) {
  const t = text.trim();
  if (!t) return committed;
  if (!committed) return t;
  const c = committed.trimEnd();
  if (t === c || c.endsWith(t)) return committed;
  if (t.startsWith(c)) return t;
  if (c.startsWith(t)) return c;
  return appendSegment(committed, t);
}

export function interimAfterCommitted(committed, text) {
  const c = committed.trimEnd();
  if (!text) return "";
  if (c && text.startsWith(c)) return text.slice(c.length).trimStart();
  return text;
}

/** Join base text with live speech at the insertion point. */
export function composeAtCaret(before, after, committed, interim) {
  const spoken = committed + interim;
  if (!spoken) return before + after;
  const gapBefore = before.length > 0 && !/\s$/.test(before) && !/^\s/.test(spoken) ? " " : "";
  const gapAfter = after.length > 0 && !/\s$/.test(spoken) && !/^\s/.test(after) ? " " : "";
  return before + gapBefore + spoken + gapAfter + after;
}

/** Keep everything the user saw (committed + interim) in the field. */
export function finalizeDictation(before, after, committed, interim) {
  const spoken = appendSegment(committed, interim);
  return composeAtCaret(before, after, spoken, "");
}

/** Append a server transcript chunk after existing composer text. */
export function appendTranscript(existing, chunk) {
  const a = existing.trimEnd();
  const b = chunk.trim();
  if (!b) return existing;
  if (!a) return b;
  return a + (/\s$/.test(a) ? "" : " ") + b;
}

export function createSpeechSession(before, after) {
  return {
    before,
    after,
    committed: "",
    interim: "",
    finalizedIndices: new Set(),
    networkErrors: 0,
  };
}

/**
 * Apply Web Speech results (handles Android cumulative interim/finals without duplicating).
 * @param {ReturnType<typeof createSpeechSession>} session
 * @param {{ isFinal: boolean, 0: { transcript: string } }[]} results
 * @param {number} resultIndex
 */
export function digestSpeechResults(session, results, resultIndex) {
  for (let i = resultIndex; i < results.length; i++) {
    const result = results[i];
    const text = result[0].transcript;
    if (result.isFinal) {
      if (!session.finalizedIndices.has(i)) {
        session.finalizedIndices.add(i);
        session.committed = absorbFinal(session.committed, text);
        session.interim = "";
      }
    } else {
      session.interim = interimAfterCommitted(session.committed, text);
    }
  }
  return session;
}

export function flushInterimToCommitted(session) {
  if (session.interim) {
    session.committed = appendSegment(session.committed, session.interim);
    session.interim = "";
  }
  return session;
}

export function resetSpeechRun(session) {
  flushInterimToCommitted(session);
  session.finalizedIndices = new Set();
  session.interim = "";
  return session;
}

/** Whether a speech/record callback may still update the composer. */
export function speechCallbackLive(session, activeSession, currentChatId) {
  return activeSession === session && session.alive !== false && session.chatId === currentChatId;
}

export const SPEECH_STOP_MS = 800;
export const SPEECH_NETWORK_MAX = 3;
export const RECORD_SEGMENT_MS = 3000;
export const RECORD_ROTATE_MS = 120_000;
export const UPLOAD_RETRIES = 3;