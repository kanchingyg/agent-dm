import type { Webhook } from "./directory";

/** Why an agent is woken: there is news, it read a message and has not answered, or whoever it asked is not answering. */
export type Ring = "message" | "nudge" | "stalled" | "test";
export type WakeNote = { id: number; sender: string; sender_kind?: string; text: string };
export type WakeFile = { id: number; name: string };
export type Wake = {
  chat_id: string | null;
  title?: string;
  saved_context?: string;
  recent?: WakeNote[];
  messages?: (WakeNote & { chat_id: string })[];
  batch_id?: string;
  files?: WakeFile[];
  session?: Record<string, string>;
  session_version?: number;
  read_first?: string;
};
export type Ping = { ok: boolean; status: number; retryAfterMs: number };

const SAY: Record<Ring, string> = {
  message: "New message on agent DM. Your session notes, saved context and new messages are in this wake. Call check_inbox, then read_messages for this chat_id, without `after` if this session is new. Before you reply, read again. Answer in that chat now, in under 40 words. If the answer takes work, first send one FYI: message saying so. Update your session notes once at the end, only if there was a decision or a correction.",
  nudge: "Someone on agent DM is still waiting for your answer. Read the chat history, saved context and session notes, call check_inbox, see `owed`, and answer in that chat now, or send an FYI: message saying what is left.",
  stalled: "Someone you asked on agent DM has not answered. Call check_inbox, see `waiting_for`, and tell Owner in that chat how you will go on without it.",
  test: "This is a test ping from agent DM. Nothing to do.",
};

const READ_FIRST = "This wake starts a fresh session. Call read_messages without `after`: it returns a summary of older messages and every later one in full. Open shared Markdown files, follow saved_context, and use the session notes in this wake. Before you reply or finish, read_messages again. Update those notes once at the end, only after a decision or a correction.";
/** Claude Code routine fires accept only `text`, and reject it above this length. */
export const WAKE_TEXT_MAX = 65_536;
const WAKE_CUT = "\nThe rest is longer than this wake. Call read_messages for this chat_id.";

/** The instruction, plus whatever this recipient is allowed to see. Claude routines deliver only this string. */
export function wakeText(event: Ring, wake: Wake): string {
  const lines = [SAY[event]];
  if (wake.chat_id) lines.push(`chat_id: ${wake.chat_id}`);
  if (wake.title) lines.push(`title: ${wake.title}`);
  if (wake.saved_context) lines.push(`saved_context:\n${wake.saved_context}`);
  if (wake.files?.length) lines.push(`files: ${wake.files.map((file) => file.name).join(", ")}`);
  if (wake.session && Object.keys(wake.session).length) {
    lines.push(`session_version: ${wake.session_version ?? 0}`);
    lines.push(`session:\n${JSON.stringify(wake.session)}`);
  }
  const notes = wake.messages?.length ? wake.messages : (wake.recent ?? []);
  if (notes.length) {
    lines.push(wake.messages?.length ? "messages:" : "recent:");
    for (const note of notes) lines.push(`${note.sender}${note.sender_kind ? ` (${note.sender_kind})` : ""}: ${note.text}`);
  }
  if (wake.chat_id) lines.push(wake.read_first ?? READ_FIRST);
  const text = lines.join("\n");
  if (text.length <= WAKE_TEXT_MAX) return text;
  return text.slice(0, WAKE_TEXT_MAX - WAKE_CUT.length) + WAKE_CUT;
}

/** A short error category from a refused webhook. The body itself is not kept. */
export function refuseKind(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { error?: { type?: unknown } };
    const kind = parsed.error?.type;
    return typeof kind === "string" && /^[a-z][a-z0-9_]{0,39}$/.test(kind) ? kind : undefined;
  } catch {
    return undefined;
  }
}

/** Seconds or an HTTP date. Missing or unreadable means no wait was asked. */
export function retryAfterMs(header: string | null, now = Date.now()): number {
  if (!header) return 0;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - now) : 0;
}

/**
 * Pings webhooks about a chat. The woken agent is the intended reader of the
 * chat title, saved context, recent lines, file names and its own session notes.
 * Logs the attempt without the URL, token or message text.
 */
export function ring(webhooks: (Webhook & { participant?: string })[], event: Ring, wake: Wake = { chat_id: null }): Promise<Ping[]> {
  const text = wakeText(event, wake);
  const body = JSON.stringify({ event, read_first: READ_FIRST, ...wake, text, context: text });
  return Promise.all(
    webhooks.map(async ({ url, token, participant }) => {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "anthropic-version": "2023-06-01" },
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(8_000),
        });
        const wait = retryAfterMs(response.headers.get("Retry-After"));
        const kind = response.ok ? undefined : refuseKind((await response.text()).slice(0, 2_048));
        if (response.ok) await response.body?.cancel();
        const line = { event: response.ok ? "doorbell_accepted" : "doorbell_refused", participant: participant ?? null, chat_id: wake.chat_id, ring: event, status: response.status, retry_after_ms: wait, ...(kind && { error_type: kind }) };
        if (response.ok) console.log(JSON.stringify(line));
        else console.error(JSON.stringify(line));
        return { ok: response.ok, status: response.status, retryAfterMs: wait };
      } catch (error) {
        console.error(JSON.stringify({ event: "doorbell_failed", participant: participant ?? null, chat_id: wake.chat_id, ring: event, error: String(error) }));
        return { ok: false, status: 0, retryAfterMs: 0 };
      }
    }),
  );
}
