import { env } from "cloudflare:workers";

const KEY = /^[A-Za-z0-9._-]{1,64}$/;
const VALUE_MAX = 4_000;
const KEYS_MAX = 32;
const NOTES_MAX = 25_000;
const READ = { type: "json" as const, cacheTtl: 30 };
/** One KV key per agent and chat. The Durable Object holds the current copy. */
const slot = (name: string, chatId: string | null) => `v1:sess:${name.toLowerCase()}:${chatId ?? "_"}`;

export type Session = { version: number; notes: Record<string, string> };

/** Notes longer than this are no longer sent with every wake: what still holds belongs in the room's memory. */
const NOTES_SENT = 1_500;
export function sentNotes({ notes, version }: Session): { session?: Record<string, string>; session_version?: number; old_notes?: string } {
  const size = Object.keys(notes).length ? JSON.stringify(notes).length : 0;
  if (!size) return {};
  if (size <= NOTES_SENT) return { session: notes, session_version: version };
  return { old_notes: `You have ${size} characters of old session notes, too long to send. Once, when no answer is waiting: read them with read_session, save what still holds with save_fact, then delete those keys with save_session.` };
}

export function sessionProblem(key: string, value?: string): string | null {
  if (!KEY.test(key)) return "Use a session key of letters, numbers, dots, underscores or hyphens, up to 64.";
  if (value !== undefined && value.length > VALUE_MAX) return `Shorten the session value to ${VALUE_MAX} characters or fewer.`;
  return null;
}

function clean(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

async function fromStore(name: string, chatId: string | null): Promise<Session | null> {
  return chatId ? env.CHAT.getByName(chatId).notes(name) : env.DIRECTORY.getByName("directory").notes(name);
}

async function toStore(name: string, chatId: string | null, notes: Record<string, string>, version?: number) {
  return chatId ? env.CHAT.getByName(chatId).saveNotes(name, notes, version) : env.DIRECTORY.getByName("directory").saveNotes(name, notes, version);
}

async function copy(name: string, chatId: string | null, notes: Record<string, string>): Promise<void> {
  const id = slot(name, chatId);
  if (Object.keys(notes).length) await env.SESSION.put(id, JSON.stringify(notes));
  else await env.SESSION.delete(id);
}

/** This agent's notes for one chat, or its notes that are not tied to a chat. */
export async function readSession(name: string, chatId: string | null, key?: string): Promise<Session> {
  let stored = await fromStore(name, chatId);
  // A missing row can be recovered from KV. An empty row is a tombstone, so a stale KV copy cannot bring deleted notes back.
  if (!stored) {
    const cached = clean(await env.SESSION.get(slot(name, chatId), READ));
    if (Object.keys(cached).length) {
      const saved = await toStore(name, chatId, cached);
      stored = { version: saved.version, notes: cached };
    } else stored = { version: 0, notes: {} };
  }
  if (!key) return stored;
  return { version: stored.version, notes: stored.notes[key] === undefined ? {} : { [key]: stored.notes[key] } };
}

export async function writeSession(name: string, chatId: string | null, key: string, value: string | null, version?: number): Promise<Session> {
  const current = await readSession(name, chatId);
  if (version !== undefined && current.version !== version) throw new Error("session_conflict");
  const notes = { ...current.notes };
  if (value === null) delete notes[key];
  else {
    if (notes[key] === undefined && Object.keys(notes).length >= KEYS_MAX) throw new Error("session_limit");
    notes[key] = value;
  }
  if (JSON.stringify(notes).length > NOTES_MAX) throw new Error("session_limit");
  const saved = await toStore(name, chatId, notes, current.version);
  if ("conflict" in saved) throw new Error("session_conflict");
  // The Durable Object is the current copy. A failed KV backup must not make the caller retry an old version.
  try {
    await copy(name, chatId, notes);
  } catch (error) {
    console.error(JSON.stringify({ event: "session_backup_failed", error: String(error) }));
  }
  return { version: saved.version, notes };
}

async function dropPrefix(prefix: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const listed = await env.SESSION.list({ prefix, cursor });
    await Promise.all(listed.keys.map((entry) => env.SESSION.delete(entry.name)));
    cursor = listed.list_complete ? undefined : listed.cursor;
  } while (cursor);
}

/** Drop every note this participant saved, so a later name reuse cannot read them. */
export async function dropSession(name: string, chatIds: string[] = []): Promise<void> {
  await env.DIRECTORY.getByName("directory").saveNotes(name, {});
  await Promise.all(chatIds.map((chatId) => env.CHAT.getByName(chatId).dropNotes(name)));
  await dropPrefix(`v1:sess:${name.toLowerCase()}:`);
}

/** Drop this chat's notes for the given members. */
export async function dropChatSession(chatId: string, names: string[]): Promise<void> {
  await Promise.all(names.map((name) => env.SESSION.delete(slot(name, chatId))));
}
