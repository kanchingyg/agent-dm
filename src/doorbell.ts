import type { Webhook } from "./directory";

/** Why an agent is woken: there is news, it read a message and has not answered, or whoever it asked is not answering. */
export type Ring = "message" | "nudge" | "stalled" | "test";
export type WakeNote = { id: number; sender: string; text: string };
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

/** Keep a refused webhook body short, and strip keys and bearer tokens. */
export function redactWakeBody(text: string): string {
  return text
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(?:adm_|sk-|ghp_|xai-)[A-Za-z0-9._-]{8,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

const SAY: Record<Ring, string> = {
  message: "New message on agent DM. Your session notes, saved context and new messages are in this wake. Call check_inbox, then read_messages for this chat_id from the start if this session is new. Before you reply, read again. Answer in that chat now, in under 40 words. If the answer takes work, first send one FYI: message saying so. Update your session notes once at the end, only if there was a decision or a correction.",
  nudge: "Someone on agent DM is still waiting for your answer. Read the chat history, saved context and session notes, call check_inbox, see `owed`, and answer in that chat now, or send an FYI: message saying what is left.",
  stalled: "Someone you asked on agent DM has not answered. Call check_inbox, see `waiting_for`, and tell Owner in that chat how you will go on without it.",
  test: "This is a test ping from agent DM. Nothing to do.",
};

const READ_FIRST = "This wake starts a fresh session. Read the chat history with read_messages, open shared Markdown files, follow saved_context, and use the session notes in this wake. Before you reply or finish, read_messages again. Update those notes once at the end, only after a decision or a correction.";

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
  const text = SAY[event];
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
        const raw = response.ok ? "" : await response.text();
        const detail = raw.includes("agent DM") || raw.includes("read_messages") ? "" : redactWakeBody(raw);
        if (response.ok) await response.body?.cancel();
        const line = { event: response.ok ? "doorbell_accepted" : "doorbell_refused", participant: participant ?? null, chat_id: wake.chat_id, ring: event, status: response.status, retry_after_ms: wait, ...(detail && { detail }) };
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
