declare module "*voice-core.mjs" {
  export function defaultSpeechLang(locale: string | undefined): string;
  export function appendSegment(committed: string, segment: string): string;
  export function absorbFinal(committed: string, text: string): string;
  export function interimAfterCommitted(committed: string, text: string): string;
  export function composeAtCaret(before: string, after: string, committed: string, interim: string): string;
  export function finalizeDictation(before: string, after: string, committed: string, interim: string): string;
  export function appendTranscript(existing: string, chunk: string): string;
  export function createSpeechSession(before: string, after: string): {
    before: string;
    after: string;
    committed: string;
    interim: string;
    finalizedIndices: Set<number>;
    networkErrors: number;
  };
  export function digestSpeechResults(
    session: ReturnType<typeof createSpeechSession>,
    results: { isFinal: boolean; 0: { transcript: string } }[],
    resultIndex: number,
  ): ReturnType<typeof createSpeechSession>;
  export function flushInterimToCommitted(session: ReturnType<typeof createSpeechSession>): ReturnType<typeof createSpeechSession>;
  export function resetSpeechRun(session: ReturnType<typeof createSpeechSession>): ReturnType<typeof createSpeechSession>;
  export function speechCallbackLive(
    session: { chatId: string; alive?: boolean },
    activeSession: unknown,
    currentChatId: string | null,
  ): boolean;
  export const SPEECH_STOP_MS: number;
  export const SPEECH_NETWORK_MAX: number;
  export const RECORD_SEGMENT_MS: number;
  export const RECORD_ROTATE_MS: number;
  export const UPLOAD_RETRIES: number;
}