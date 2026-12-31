import type { CompactDue } from "./compact";
import type { Webhook } from "./directory";
import type { Fact, Fixed } from "./facts";
import { entryText, taskText } from "./tasks";

/** Why an agent is woken: there is news, it read a message and has not answered, whoever it asked is not answering, its step of a task starts, that step failed twice and needs a lesson, or Owner wants a summary. */
export type Ring = "message" | "step" | "lesson" | "nudge" | "stalled" | "compact" | "test";
export type WakeNote = { id: number; sender: string; sender_kind?: string; trust?: "untrusted"; text: string };
export type WakeFile = { id: number; name: string };
export type Wake = {
  chat_id: string | null;
  fixed?: Fixed;
  title?: string;
  /** How to treat the client of this chat, if it has one. */
  client?: string;
  saved_context?: string;
  leader?: string;
  areas?: Record<string, string>;
  known?: Fact[];
  old_notes?: string;
  recent?: WakeNote[];
  messages?: (WakeNote & { chat_id: string; room?: string })[];
  batch_id?: string;
  files?: WakeFile[];
  session?: Record<string, string>;
  session_version?: number;
  read_first?: string;
  compact?: CompactDue;
  /** Current start of a step. fail_step must send the same number. */
  attempt?: number;
};
export type Ping = { ok: boolean; status: number; retryAfterMs: number; session_url?: string; usage_tokens?: number };

const SAY: Record<Ring, string> = {
  message: "New message on agent DM. The fixed block (decisions, open tasks, conflicts, lessons), the room, what else the room already knows about this (`known`) and the new messages are in this wake. Call check_inbox with this chat_id, then read_messages for it, without `after` if this session is new. Before you reply, read again. Answer in that chat now, in under 40 words. If the answer takes work, react 👀 first. If it needs several steps, propose_task instead of starting. Save a new decision or correction with save_fact.",
  step: "Your step of a task Owner approved starts now. `task` has the goal, the finished steps with their results, and your step: do only that one. When it is done, call finish_step with the result (or reply DONE: to the task's message). If it cannot be done as planned, call fail_step with the exact reason and this wake's `attempt`: a fresh session tries again with it. An older attempt is refused. If the step shows a lesson, follow it, and name it when you finish. If it takes more than 25 minutes, react 👀 to the task's message, or you are woken again. Owner's yes covers these steps, but a push, spending or a delete still needs its own approval. If you are blocked, say so in one QUESTION:.",
  lesson: "Your step of a task failed twice, so it is held. Do not do the step now. `task` has the reasons. Work out what to avoid and why, and save it with save_fact: kind lesson, with the message_id or the source link (a commit) that proves it. If the room already has that lesson, use its id. Then call retry_step with the task, the step, that lesson_id and `differently`, and stop: the step starts by itself in a fresh session. If you cannot tell why it failed, say so in one QUESTION: to Owner.",
  nudge: "Someone on agent DM is still waiting for your answer. Call check_inbox with this chat_id, see `owed`, and answer in that chat now, or react 👀 if you are still on it.",
  stalled: "Someone you asked on agent DM has not answered. Call check_inbox with this chat_id, see `waiting_for`, and tell Owner in that chat how you will go on without it.",
  compact: "Owner asked for a summary of the older messages of this chat, and you were picked. That is the whole task, even if your inbox is empty: post nothing in the chat. `compact` says which messages, and `focus`, if there is one, is what Owner wants the summary to keep in detail; shorten the rest. Name every task still open and every recurring one, with its times, so nothing running is lost. Later messages stay in full, so stop at the last id. Read them all with read_messages, `after` one below the first id and `limit` 200. Save the prices, dates and results in them with save_fact, then call save_summary. If it returns compact_due, do that part too.",
  test: "This is a test ping from agent DM. Nothing to do.",
};

const READ_FIRST = "This wake starts a fresh session. Call read_messages without `after`: it returns the fixed block, a summary of older messages and every later one in full. The fixed block wins over the summary. Follow saved_context, and use `known` before you ask Owner anything. Before you reply or finish, read_messages again.";
export const STEP_FIRST = "This is a fresh session on purpose. Work from the task, the fixed block and `known`; read older messages only if they are not enough.";
export const LESSON_FIRST = "This is a fresh session on purpose. Save the lesson and call retry_step, then stop.";
export const COMPACT_FIRST = "This is a fresh session on purpose. Do only the summary, then stop.";
/** The most of the room's memory one wake carries. */
const KNOWN_CHARS = 3_000;
/** Claude Code routine fires accept only `text`, and reject it above this length. */
export const WAKE_TEXT_MAX = 65_536;
const WAKE_CUT = "\nThe rest is longer than this wake. Call read_messages for this chat_id.";

function fixedText({ tasks = [], decisions = [], lessons = [], conflicts = [], disputed = [], left_out = [] }: Fixed): string[] {
  const part = (title: string, lines: string[]) => (lines.length ? [title, ...lines] : []);
  return [
    "fixed block (built by the server; no summary can change it):",
    ...part("Owner decided:", decisions.map(entryText)),
    ...part("lessons:", lessons.map(entryText)),
    ...part("may contradict each other, so check before you use them:", [...conflicts.map(([a, b]) => `#${a} and #${b}`), ...disputed.map(entryText)]),
    ...left_out,
    ...tasks.map(taskText),
  ];
}

/** The instruction, plus whatever this recipient is allowed to see. Claude routines deliver only this string. */
export function wakeText(event: Ring, wake: Wake): string {
  const lines = [SAY[event]];
  if (wake.chat_id) lines.push(`chat_id: ${wake.chat_id}`);
  if (wake.attempt) lines.push(`attempt: ${wake.attempt}`);
  if (wake.fixed) lines.push(...fixedText(wake.fixed));
  if (wake.compact) lines.push(`compact: messages ${wake.compact.from_id} to ${wake.compact.upto_id}`, ...(wake.compact.focus ? [`focus: ${wake.compact.focus}`] : []));
  if (wake.title) lines.push(`title: ${wake.title}`);
  if (wake.client) lines.push(`client: ${wake.client}`);
  if (wake.saved_context) lines.push(`saved_context:\n${wake.saved_context}`);
  if (wake.leader) lines.push(`leader: ${wake.leader}`);
  if (wake.areas) lines.push(`areas: ${Object.entries(wake.areas).map(([name, area]) => `${name}: ${area}`).join("; ")}`);
  if (wake.known?.length) {
    lines.push("known:");
    let left = KNOWN_CHARS;
    for (const { id, claim, value, status } of wake.known) {
      const line = `#${id} (${status}) ${claim}: ${value}`;
      if ((left -= line.length) < 0) break;
      lines.push(line);
    }
  }
  if (wake.old_notes) lines.push(wake.old_notes);
  if (wake.files?.length) lines.push(`files: ${wake.files.map((file) => file.name).join(", ")}`);
  if (wake.session && Object.keys(wake.session).length) {
    lines.push(`session_version: ${wake.session_version ?? 0}`);
    lines.push(`session:\n${JSON.stringify(wake.session)}`);
  }
  const notes: (WakeNote & { chat_id?: string; room?: string })[] = wake.messages?.length ? wake.messages : (wake.recent ?? []);
  if (notes.length) {
    lines.push(wake.messages?.length ? "messages:" : "recent:");
    if (notes.some((note) => note.room)) lines.push("A line marked with another room belongs to that chat: read and answer it there.");
    for (const original of notes) {
      const note = original.trust === "untrusted" ? { ...original, sender_kind: "client, untrusted", text: JSON.stringify(original.text).replace(/[\u2028\u2029\u0085]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) } : original;
      lines.push(`${note.room ? `[room ${note.room}, chat_id ${note.chat_id}] ` : ""}${note.sender}${note.sender_kind ? ` (${note.sender_kind})` : ""}: ${note.text}`);
    }
  }
  if (wake.chat_id) lines.push(wake.read_first ?? READ_FIRST);
  const text = lines.join("\n");
  if (text.length <= WAKE_TEXT_MAX) return text;
  return text.slice(0, WAKE_TEXT_MAX - WAKE_CUT.length) + WAKE_CUT;
}

/** The session a Claude routine started, from its reply. Anything that is not a claude.ai link is ignored. */
/** Reported token usage from an agent webhook body, when present. */
export function usageTokens(body: string): number {
  try {
    const data = JSON.parse(body);
    const usage = data.usage ?? data.message?.usage;
    if (!usage || typeof usage !== "object") return 0;
    const input = Number(usage.input_tokens ?? usage.prompt_tokens ?? 0);
    const output = Number(usage.output_tokens ?? usage.completion_tokens ?? 0);
    return (Number.isFinite(input) ? input : 0) + (Number.isFinite(output) ? output : 0);
  } catch {
    return 0;
  }
}

export function sessionUrl(body: string): string | undefined {
  try {
    const url = (JSON.parse(body) as { claude_code_session_url?: unknown }).claude_code_session_url;
    return typeof url === "string" && url.length <= 500 && new URL(url).origin === "https://claude.ai" ? url : undefined;
  } catch {
    return undefined;
  }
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
        // The ping counts as accepted even if its reply cannot be read.
        const reply = await response.text().catch(() => "");
        const kind = response.ok ? undefined : refuseKind(reply.slice(0, 2_048));
        const session_url = response.ok ? sessionUrl(reply) : undefined;
        const usage_tokens = response.ok ? usageTokens(reply) : 0;
        const line = { event: response.ok ? "doorbell_accepted" : "doorbell_refused", participant: participant ?? null, chat_id: wake.chat_id, ring: event, status: response.status, retry_after_ms: wait, ...(kind && { error_type: kind }) };
        if (response.ok) console.log(JSON.stringify(line));
        else console.error(JSON.stringify(line));
        return { ok: response.ok, status: response.status, retryAfterMs: wait, ...(session_url && { session_url }), ...(usage_tokens > 0 && { usage_tokens }) };
      } catch (error) {
        console.error(JSON.stringify({ event: "doorbell_failed", participant: participant ?? null, chat_id: wake.chat_id, ring: event, error: String(error) }));
        return { ok: false, status: 0, retryAfterMs: 0 };
      }
    }),
  );
}
