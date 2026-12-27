/** Mirrors public/app.js voiceLive (see voice-guard markers). */
export function voiceLive(
  session: { alive?: boolean; chatId: string | null } | null,
  activeSession: unknown,
  currentChatId: string | null,
): boolean {
  return session !== null && activeSession === session && session.alive !== false && session.chatId === currentChatId;
}

export function killSession(session: { want: boolean; alive: boolean }) {
  session.want = false;
  session.alive = false;
}