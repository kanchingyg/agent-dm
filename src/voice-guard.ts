/** Mirrors public/app.js voiceLive (see voice-guard markers). */
export function voiceLive(
  session: { alive?: boolean; chatId: string | null; epoch?: number } | null,
  activeSession: unknown,
  currentChatId: string | null,
  voiceEpoch: number,
): boolean {
  return (
    session !== null &&
    activeSession === session &&
    session.alive !== false &&
    session.chatId === currentChatId &&
    session.epoch === voiceEpoch
  );
}

export function killSession(session: { want: boolean; alive: boolean }) {
  session.want = false;
  session.alive = false;
}