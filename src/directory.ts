import { DurableObject } from "cloudflare:workers";
import type { CompactDue } from "./compact";
import { COMPACT_FIRST, LESSON_FIRST, type Ping, ring, type Ring, STEP_FIRST, type Wake } from "./doorbell";
import { type Fact, type Fixed, inFixed, KNOWN, recall } from "./facts";
import { readSession, sentNotes } from "./session";
import { type Applied, currentStep, entryText, type Evidence, FAILURES_SHOWN, LESSON_MS, lessonHow, type Step, STEP_FAILS, STEP_MS, STEP_RINGS, type Task, type TaskPlan } from "./tasks";
import { mentioned } from "./mentions";
import { clientNote } from "./rules";
import { type AgentLoad, decayedTokens, pickTurnAgent, READ_DEADLINE_MAX_MS, readDeadlineMs } from "./turn";
import { newVapid, push } from "./push";

export type Kind = "human" | "agent";
export type ApprovalRule = { id: number; enabled: boolean; chat_id: string; kind: "push"; repo: string; branch: string };
export type Participant = { name: string; kind: Kind };
/** A key that is not a full participant: one chat only (session, guest), or only recording transcripts. */
export type Seat = { role: "session" | "guest" | "recorder"; chat_id: string; weight?: Weight | null; expires_at?: number | null };
/** What a client's message does. ask: one agent answers it. note: it is kept, and agents read it the next time they are here. Only a client's seat has one. */
export type Weight = "ask" | "note";
export type Client = { chat_id: string; weight: Weight; expires_at: string | null; last_used_at: string | null };
export type Entry = { session: string; tool: string; place: string; role: "you" | "agent"; text: string; at: number };
export const RECORDER = "Recorder";
/** shortcut: transcripts share the one Directory object, move them to their own past this many. */
const MAX_ENTRIES = 5_000;
export type Chat = {
  id: string;
  title: string;
  created_by: string;
  created_at: string;
  last_message_id: number;
  last_message_at: string | null;
  participants: string[];
  archived: boolean;
  pinned: boolean;
  context: string;
  /** What Owner made each agent responsible for here, by name. */
  areas: Record<string, string>;
  /** The agent that wakes when a person names nobody. Empty means everyone does. */
  leader: string;
};

type ChatRow = {
  id: string;
  title: string;
  created_by: string;
  created_at: number;
  last_message_id: number;
  last_message_at: number | null;
  participants: string;
  archived: number;
  pinned: number;
  context: string;
  areas: string;
  leader: string;
};

export type Webhook = { url: string; token: string };
export type Doorbell = Webhook & { participant: string };
export type Person = Participant & { label: string | null; wakes: boolean; pinged: boolean; seat?: Seat["role"]; client?: Client; silent?: boolean; wake_failed?: boolean; wake_retry_at?: string; wake_gap_min?: number; next_wake_at?: string; icon_at?: string };
/** Last webhook attempt for one participant. Status is the HTTP code, or 0 if the request failed. */
export type LastRing = { status: number; at: string; retry_at: string | null };
export type PushSub = { endpoint: string; p256dh: string | null; auth: string | null };

/** Rapid messages share one wake. The wait restarts on each new message, and never exceeds the cap. */
export const BATCH_MS = 2_000;
const BATCH_MAX_MS = 4_000;
/** After a webhook 429, wakes stay this far apart until clean wakes halve the gap away. */
const GAP_FLOOR_MS = 5 * 60_000;
const GAP_CAP_MS = 120 * 60_000;
const GAP_QUIET_MS = 6 * 3_600_000;
/** A ping is confirmed by the participant reading. Unconfirmed, it rings again this often, this many times in all. */
export const RETRY_MS = 3 * 60_000;
const MAX_TRIES = 3;
/** Read but not answered for this long: nudged, this many times, then called stalled. */
export const NUDGE_MS = 5 * 60_000;
const MAX_NUDGES = 2;
/** An agent that said it is on it is left alone this long: for Claude every nudge starts another session. */
const WORKING_MS = 30 * 60_000;
/** The last time an ask was read or nudged is older than its limit. ?1 is now. */
const QUIET = `max(read_at, nudged_at) <= ?1 - CASE working WHEN 1 THEN ${WORKING_MS} ELSE ${NUDGE_MS} END`;
/** A plan nobody answered is no longer shown to agents after this, when its card expires. */
const PROPOSED_MS = 24 * 3_600_000;
/** Every ring for an unread message has failed by now. */
const UNREAD_MS = (MAX_TRIES + 1) * RETRY_MS;
const ALARM_MS = 60_000;
/** Turns whose agent has not read the message yet. */
const OPEN_TURNS = `FROM turn_handoff h
  JOIN wake_queue q ON q.chat_id = h.chat_id AND q.message_id = h.message_id AND q.participant = h.participant
  WHERE EXISTS (SELECT 1 FROM asks a WHERE a.chat_id = h.chat_id AND a.message_id = h.message_id AND a.target = h.participant AND a.read_at IS NULL)`;
const ASK_KEPT_MS = 7 * 24 * 3_600_000;
/**
 * An answer someone is waiting for. waiting: not read yet. read: read, nothing said.
 * working: it said so with an FYI: message or a reaction. stalled: pinged enough, no answer.
 */
export type Ask = { chat_id: string; message_id: number; asker: string; target: string; state: "waiting" | "read" | "working" | "stalled"; since: string; session_url?: string };
type AskRow = Omit<Ask, "state" | "since" | "session_url"> & { session_url: string | null; at: number; read_at: number | null; working: number; stalled: number };
const toAsk = ({ at, read_at, working, stalled, session_url, ...row }: AskRow): Ask => ({
  ...row,
  ...(session_url && { session_url }),
  state: stalled ? "stalled" : working ? "working" : read_at !== null ? "read" : "waiting",
  since: new Date(read_at ?? at).toISOString(),
});
/** A message as Directory needs it. `replied` is whose message it replies to. */
export type Sent = { chatId: string; messageId: number; at: number; sender: string; guest: boolean; fromPerson: boolean; text: string; replied: string | null; replyTo: number | null; quiet?: boolean; mission?: boolean; client?: boolean };
export type Rules = { readOnly: boolean; extra: string };

export const CHATS_PER_HOUR = 5;

type TaskRow = Omit<Task, "steps"> & { chat_id: string; created_at: number };
type StepRow = Pick<Step, "n" | "title" | "done_when" | "who" | "status"> & { result: string | null; session_url: string | null; lesson: number | null; differently: string | null; attempt: number; evidence: string | null };

const SELECT_CHAT = `SELECT c.*,
  (SELECT json_group_array(participant) FROM members WHERE chat_id = c.id) AS participants,
  EXISTS(SELECT 1 FROM archived WHERE chat_id = c.id) AS archived,
  EXISTS(SELECT 1 FROM pinned WHERE chat_id = c.id) AS pinned,
  (SELECT json_group_object(participant, area) FROM areas WHERE chat_id = c.id) AS areas
  FROM chats c`;

const SELECT_ASK = "SELECT chat_id, message_id, asker, target, at, read_at, working, stalled, session_url FROM asks";

const toChat = (row: ChatRow): Chat => ({
  ...row,
  created_at: new Date(row.created_at).toISOString(),
  last_message_at: row.last_message_at === null ? null : new Date(row.last_message_at).toISOString(),
  participants: JSON.parse(row.participants),
  archived: row.archived === 1,
  pinned: row.pinned === 1,
  areas: JSON.parse(row.areas),
  context: row.context ?? "",
});

/** Single instance: participants, key hashes, chats and membership. */
export class Directory extends DurableObject<Env> {
  private sql: SqlStorage;
  private lastRing = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS participants(name TEXT PRIMARY KEY COLLATE NOCASE, kind TEXT NOT NULL CHECK(kind IN ('human','agent')), key_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, title TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, last_message_id INTEGER NOT NULL DEFAULT 0, last_message_at INTEGER, context TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS members(chat_id TEXT NOT NULL, participant TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY(chat_id, participant)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS webhooks(participant TEXT PRIMARY KEY COLLATE NOCASE, url TEXT NOT NULL, token TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS profiles(participant TEXT PRIMARY KEY COLLATE NOCASE, label TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS waking(participant TEXT PRIMARY KEY COLLATE NOCASE, chat_id TEXT NOT NULL, at INTEGER NOT NULL, tries INTEGER NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS wake_queue(participant TEXT NOT NULL COLLATE NOCASE, chat_id TEXT NOT NULL, message_id INTEGER NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(participant, chat_id, message_id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS wake_batch(participant TEXT PRIMARY KEY COLLATE NOCASE, due_at INTEGER NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, sent_at INTEGER NOT NULL DEFAULT 0, batch_id TEXT NOT NULL DEFAULT '') WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS wake_limit(participant TEXT PRIMARY KEY COLLATE NOCASE, retry_at INTEGER NOT NULL, strikes INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS last_ring(participant TEXT PRIMARY KEY COLLATE NOCASE, status INTEGER NOT NULL, at INTEGER NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS asks(chat_id TEXT NOT NULL, message_id INTEGER NOT NULL, target TEXT NOT NULL COLLATE NOCASE, asker TEXT NOT NULL COLLATE NOCASE, at INTEGER NOT NULL,
        read_at INTEGER, working INTEGER NOT NULL DEFAULT 0, nudges INTEGER NOT NULL DEFAULT 0, nudged_at INTEGER NOT NULL DEFAULT 0, stalled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(chat_id, message_id, target)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS push(endpoint TEXT PRIMARY KEY, p256dh TEXT, auth TEXT) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS seats(participant TEXT PRIMARY KEY COLLATE NOCASE, chat_id TEXT NOT NULL, role TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS entries(id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, tool TEXT NOT NULL, place TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS entries_session ON entries(session, id);
      CREATE TABLE IF NOT EXISTS archived(chat_id TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS pinned(chat_id TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS areas(chat_id TEXT NOT NULL, participant TEXT NOT NULL COLLATE NOCASE, area TEXT NOT NULL, PRIMARY KEY(chat_id, participant)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, message_id INTEGER NOT NULL, by TEXT NOT NULL COLLATE NOCASE, goal TEXT NOT NULL, done_when TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'proposed', created_at INTEGER NOT NULL, UNIQUE(chat_id, message_id));
      CREATE TABLE IF NOT EXISTS steps(task_id INTEGER NOT NULL, n INTEGER NOT NULL, title TEXT NOT NULL, done_when TEXT NOT NULL, who TEXT NOT NULL COLLATE NOCASE, status TEXT NOT NULL DEFAULT 'todo', result TEXT, session_url TEXT, ring_at INTEGER NOT NULL DEFAULT 0, rings INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(task_id, n)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS failures(id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, n INTEGER NOT NULL, by TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL, lesson INTEGER);
      CREATE INDEX IF NOT EXISTS failures_step ON failures(task_id, n);
      CREATE TABLE IF NOT EXISTS missions(chat_id TEXT NOT NULL, message_id INTEGER NOT NULL, from_chat TEXT NOT NULL, from_message INTEGER NOT NULL, PRIMARY KEY(chat_id, message_id), UNIQUE(from_chat, from_message)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS approval_rules(id INTEGER PRIMARY KEY AUTOINCREMENT, enabled INTEGER NOT NULL, chat_id TEXT NOT NULL, kind TEXT NOT NULL, repo TEXT NOT NULL, branch TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notes(participant TEXT PRIMARY KEY COLLATE NOCASE, version INTEGER NOT NULL, data TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS icons(participant TEXT PRIMARY KEY COLLATE NOCASE, mime TEXT NOT NULL, data BLOB NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID;
    `);
    this.migrateRecorder();
    const chatCols = this.sql.exec<{ name: string }>("PRAGMA table_info(chats)").toArray();
    if (!chatCols.some((c) => c.name === "context")) this.sql.exec("ALTER TABLE chats ADD COLUMN context TEXT NOT NULL DEFAULT ''");
    if (!chatCols.some((c) => c.name === "leader")) this.sql.exec("ALTER TABLE chats ADD COLUMN leader TEXT NOT NULL DEFAULT ''");
    const askCols = this.sql.exec<{ name: string }>("PRAGMA table_info(asks)").toArray();
    if (!askCols.some((c) => c.name === "told")) this.sql.exec("ALTER TABLE asks ADD COLUMN told INTEGER NOT NULL DEFAULT 0");
    if (!askCols.some((c) => c.name === "told_at")) this.sql.exec("ALTER TABLE asks ADD COLUMN told_at INTEGER NOT NULL DEFAULT 0");
    if (!askCols.some((c) => c.name === "shared")) this.sql.exec("ALTER TABLE asks ADD COLUMN shared INTEGER NOT NULL DEFAULT 0");
    if (!askCols.some((c) => c.name === "passed_to")) this.sql.exec("ALTER TABLE asks ADD COLUMN passed_to TEXT COLLATE NOCASE");
    if (!askCols.some((c) => c.name === "session_url")) this.sql.exec("ALTER TABLE asks ADD COLUMN session_url TEXT");
    const stepCols = this.sql.exec<{ name: string }>("PRAGMA table_info(steps)").toArray();
    if (!stepCols.some((c) => c.name === "lesson")) this.sql.exec("ALTER TABLE steps ADD COLUMN lesson INTEGER");
    if (!stepCols.some((c) => c.name === "differently")) this.sql.exec("ALTER TABLE steps ADD COLUMN differently TEXT");
    if (!stepCols.some((c) => c.name === "evidence")) this.sql.exec("ALTER TABLE steps ADD COLUMN evidence TEXT");
    if (!stepCols.some((c) => c.name === "attempt")) {
      this.sql.exec("ALTER TABLE steps ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0");
      // In-flight steps need a number agents can send once they are woken again.
      this.sql.exec("UPDATE steps SET attempt = 1 WHERE status IN ('doing', 'held') AND attempt = 0");
    }
    const wakeCols = this.sql.exec<{ name: string }>("PRAGMA table_info(waking)").toArray();
    if (!wakeCols.some((c) => c.name === "retry_at")) this.sql.exec("ALTER TABLE waking ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0");
    const batchCols = this.sql.exec<{ name: string }>("PRAGMA table_info(wake_batch)").toArray();
    if (!batchCols.some((c) => c.name === "batch_id")) this.sql.exec("ALTER TABLE wake_batch ADD COLUMN batch_id TEXT NOT NULL DEFAULT ''");
    const limitCols = this.sql.exec<{ name: string }>("PRAGMA table_info(wake_limit)").toArray();
    if (!limitCols.some((c) => c.name === "strikes")) this.sql.exec("ALTER TABLE wake_limit ADD COLUMN strikes INTEGER NOT NULL DEFAULT 0");
    const pushCols = this.sql.exec<{ name: string }>("PRAGMA table_info(push)").toArray();
    if (!pushCols.some((c) => c.name === "p256dh")) this.sql.exec("ALTER TABLE push ADD COLUMN p256dh TEXT");
    if (!pushCols.some((c) => c.name === "auth")) this.sql.exec("ALTER TABLE push ADD COLUMN auth TEXT");
    const partCols = this.sql.exec<{ name: string }>("PRAGMA table_info(participants)").toArray();
    if (!partCols.some((c) => c.name === "last_wake_at")) this.sql.exec("ALTER TABLE participants ADD COLUMN last_wake_at INTEGER NOT NULL DEFAULT 0");
    if (!partCols.some((c) => c.name === "gap_ms")) this.sql.exec("ALTER TABLE participants ADD COLUMN gap_ms INTEGER NOT NULL DEFAULT 0");
    if (!partCols.some((c) => c.name === "last_429_at")) this.sql.exec("ALTER TABLE participants ADD COLUMN last_429_at INTEGER NOT NULL DEFAULT 0");
    if (!partCols.some((c) => c.name === "wake_read_ms")) this.sql.exec("ALTER TABLE participants ADD COLUMN wake_read_ms INTEGER NOT NULL DEFAULT 0");
    if (!partCols.some((c) => c.name === "usage_tokens")) this.sql.exec("ALTER TABLE participants ADD COLUMN usage_tokens INTEGER NOT NULL DEFAULT 0");
    if (!partCols.some((c) => c.name === "usage_at")) this.sql.exec("ALTER TABLE participants ADD COLUMN usage_at INTEGER NOT NULL DEFAULT 0");
    if (partCols.some((c) => c.name === "wake_gap_min")) this.sql.exec("ALTER TABLE participants DROP COLUMN wake_gap_min");
    const seatCols = this.sql.exec<{ name: string }>("PRAGMA table_info(seats)").toArray();
    if (!seatCols.some((c) => c.name === "weight")) this.sql.exec("ALTER TABLE seats ADD COLUMN weight TEXT");
    for (const name of ["expires_at", "last_used_at"]) if (!seatCols.some((c) => c.name === name)) this.sql.exec(`ALTER TABLE seats ADD COLUMN ${name} INTEGER`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS turn_handoff(
      chat_id TEXT NOT NULL,
      message_id INTEGER NOT NULL,
      participant TEXT NOT NULL COLLATE NOCASE,
      candidates TEXT NOT NULL,
      idx INTEGER NOT NULL DEFAULT 0,
      deadline_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(chat_id, message_id)
    ) WITHOUT ROWID`);
    if (!this.setting("approval_rules_seeded")) {
      this.sql.exec(
        "INSERT INTO approval_rules(enabled, chat_id, kind, repo, branch) VALUES (1, ?, 'push', ?, 'main')",
        "b8d30437-a2c4-4cdc-8c6b-115cfb466bb0",
        "kanchingyg/agent-dm",
      );
      this.set("approval_rules_seeded", "1");
    }
  }

  /** Recorder used to be a participant. Keep its key and the saved sessions, and drop the person. */
  private migrateRecorder() {
    const row = this.sql.exec<{ key_hash: string }>("SELECT key_hash FROM participants WHERE name = ?", RECORDER).toArray()[0];
    if (!row) return;
    this.sql.exec("INSERT OR REPLACE INTO settings VALUES ('recorder_hash', ?)", row.key_hash);
    for (const table of ["seats", "members", "webhooks", "profiles", "waking", "wake_queue", "wake_batch"]) {
      this.sql.exec(`DELETE FROM ${table} WHERE participant = ?`, RECORDER);
    }
    this.sql.exec("DELETE FROM asks WHERE ? IN (target, asker)", RECORDER);
    this.sql.exec("DELETE FROM participants WHERE name = ?", RECORDER);
  }

  private find(name: string): Participant | null {
    return this.sql.exec<Participant>("SELECT name, kind FROM participants WHERE name = ?", name).toArray()[0] ?? null;
  }

  chat(id: string): Chat | null {
    const row = this.sql.exec<ChatRow>(`${SELECT_CHAT} WHERE c.id = ?`, id).toArray()[0];
    return row ? toChat(row) : null;
  }

  private seat(name: string): Seat | null {
    return this.sql.exec<Seat>("SELECT role, chat_id, weight, expires_at FROM seats WHERE participant = ?", name).toArray()[0] ?? null;
  }

  authenticate(keyHash: string): (Participant & { seat: Seat | null }) | null {
    const found = this.sql.exec<Participant>("SELECT name, kind FROM participants WHERE key_hash = ?", keyHash).toArray()[0];
    if (found) {
      const seat = this.seat(found.name);
      // Once a minute is enough for "last seen", and saves a write on every poll.
      if (seat?.weight) this.sql.exec("UPDATE seats SET last_used_at = ?1 WHERE participant = ?2 AND COALESCE(last_used_at, 0) < ?1 - 60000 AND COALESCE(expires_at, ?1 + 1) > ?1", Date.now(), found.name);
      return { ...found, seat };
    }
    const recorder = this.sql.exec<{ value: string }>("SELECT value FROM settings WHERE name = 'recorder_hash'").toArray()[0];
    return recorder?.value === keyHash ? { name: RECORDER, kind: "agent", seat: { role: "recorder", chat_id: "" } } : null;
  }

  listParticipants(): Person[] {
    this.refreshGaps();
    return this.sql
      .exec<
        Participant & { label: string | null; wakes: number; pinged: number; silent: number; wake_failed: number; retry_at: number | null; gap_ms: number; last_wake_at: number; due_at: number | null; held: number; seat: Seat["role"] | null; seat_chat: string | null; weight: Weight | null; expires_at: number | null; last_used_at: number | null; icon_at: number | null }
      >(
        `SELECT p.name, p.kind, pr.label, w.participant IS NOT NULL AS wakes, q.participant IS NOT NULL AS pinged, s.role AS seat, s.chat_id AS seat_chat, s.weight, s.expires_at, s.last_used_at,
           COALESCE(b.tries >= ${MAX_TRIES} AND b.sent_at > 0 AND b.sent_at < ${Date.now() - RETRY_MS}, 0) AS silent,
           COALESCE(b.failed, 0) AS wake_failed, l.retry_at, p.gap_ms, p.last_wake_at, b.due_at,
           EXISTS(SELECT 1 FROM wake_queue h WHERE h.participant = p.name AND h.delivered = 0) AS held, i.updated_at AS icon_at
         FROM participants p
         LEFT JOIN profiles pr ON pr.participant = p.name LEFT JOIN webhooks w ON w.participant = p.name
         LEFT JOIN wake_batch b ON b.participant = p.name
         LEFT JOIN wake_limit l ON l.participant = p.name
         LEFT JOIN icons i ON i.participant = p.name
         LEFT JOIN (SELECT DISTINCT participant FROM wake_queue) q ON q.participant = p.name
         LEFT JOIN seats s ON s.participant = p.name ORDER BY p.name`,
      )
      .toArray()
      .map(({ seat, seat_chat, weight, expires_at, last_used_at, silent, wake_failed, retry_at, gap_ms, last_wake_at, due_at, held, icon_at, ...row }) => ({
        ...row,
        wakes: row.wakes === 1,
        pinged: row.pinged === 1,
        ...(seat && { seat }),
        ...(weight && seat_chat && { client: { chat_id: seat_chat, weight, expires_at: expires_at ? new Date(expires_at).toISOString() : null, last_used_at: last_used_at ? new Date(last_used_at).toISOString() : null } }),
        ...(silent === 1 && { silent: true }),
        ...(wake_failed === 1 && { wake_failed: true }),
        ...(retry_at && retry_at > Date.now() && { wake_retry_at: new Date(retry_at).toISOString() }),
        ...(gap_ms > 0 && { wake_gap_min: Math.ceil(gap_ms / 60_000) }),
        ...(gap_ms > 0 && held === 1 && due_at && due_at > Date.now() && due_at + 1_000 >= last_wake_at + gap_ms && !(retry_at && retry_at > Date.now()) && { next_wake_at: new Date(due_at).toISOString() }),
        ...(icon_at && { icon_at: new Date(icon_at).toISOString() }),
      }))
      .filter((p) => p.seat !== "recorder");
  }

  iconTimes(names: string[]): Record<string, string> {
    if (!names.length) return {};
    const placeholders = names.map(() => "?").join(", ");
    const out: Record<string, string> = {};
    for (const row of this.sql.exec<{ participant: string; updated_at: number }>(
      `SELECT participant, updated_at FROM icons WHERE participant IN (${placeholders})`,
      ...names,
    ).toArray()) {
      out[row.participant] = new Date(row.updated_at).toISOString();
    }
    return out;
  }

  setIcon(name: string, mime: string, data: ArrayBuffer): string {
    const at = Date.now();
    this.sql.exec("INSERT OR REPLACE INTO icons VALUES (?, ?, ?, ?)", name, mime, data, at);
    return new Date(at).toISOString();
  }

  icon(name: string): { mime: string; data: ArrayBuffer; updated_at: number } | null {
    const row = this.sql.exec<{ mime: string; data: ArrayBuffer; updated_at: number }>("SELECT mime, data, updated_at FROM icons WHERE participant = ?", name).toArray()[0];
    return row ?? null;
  }

  /** A new key that works in this chat only. */
  invite(chatId: string, name: string, role: "session" | "guest", keyHash: string): "ok" | "no_chat" | "name_taken" | "has_history" {
    const chat = this.chat(chatId);
    if (!chat) return "no_chat";
    // A guest must not inherit what was said before they were invited.
    if (role === "guest" && chat.last_message_id > 0) return "has_history";
    if (name.toLowerCase() === RECORDER.toLowerCase() || !this.createParticipant(name, "agent", keyHash)) return "name_taken";
    this.sql.exec("INSERT INTO seats(participant, chat_id, role) VALUES (?, ?, ?)", name, chatId, role);
    this.sql.exec("INSERT INTO members VALUES (?, ?)", chatId, name);
    return "ok";
  }

  /** A person with a key and no account, in a new chat of their own. The first agent answers them, so they talk to one and not to a rotation. */
  addClient(name: string, title: string, agents: string[], weight: Weight, expiresAt: number | null, keyHash: string): { chat: Chat } | { error: "name_taken" } | { unknown: string[] } {
    if (name.toLowerCase() === RECORDER.toLowerCase() || this.find(name)) return { error: "name_taken" };
    const unknown = agents.filter((agent) => this.find(agent)?.kind !== "agent");
    if (unknown.length) return { unknown };
    const opened = this.openChat(title, "Owner", false, false, agents);
    if (!("chat" in opened)) return { unknown: "unknown" in opened ? opened.unknown : [] };
    const { id } = opened.chat;
    this.createParticipant(name, "human", keyHash);
    this.sql.exec("INSERT INTO seats(participant, chat_id, role, weight, expires_at) VALUES (?, ?, 'guest', ?, ?)", name, id, weight, expiresAt);
    this.sql.exec("INSERT INTO members VALUES (?, ?)", id, name);
    this.setLeader(id, agents[0]!);
    return { chat: this.chat(id)! };
  }

  /** Changes how much a client's messages count, or when its key ends. Undefined leaves it as it is. */
  setClient(name: string, weight?: Weight, expiresAt?: number | null): boolean {
    if (!this.seat(name)?.weight) return false;
    if (weight) this.sql.exec("UPDATE seats SET weight = ? WHERE participant = ?", weight, name);
    if (expiresAt !== undefined) this.sql.exec("UPDATE seats SET expires_at = ? WHERE participant = ?", expiresAt, name);
    return true;
  }

  /** The clients of a chat, by name. */
  clientsOf(chatId: string): string[] {
    return this.sql.exec<{ participant: string }>("SELECT participant FROM seats WHERE chat_id = ? AND weight IS NOT NULL ORDER BY participant", chatId).toArray().map((s) => s.participant);
  }

  /** Creates the write-only transcript key, or replaces it. Not a participant. */
  setRecorder(keyHash: string): boolean {
    this.migrateRecorder();
    this.sql.exec("INSERT OR REPLACE INTO settings VALUES ('recorder_hash', ?)", keyHash);
    return true;
  }

  /** Revokes an invited session or the recorder. Its messages stay. */
  removeSeat(name: string): boolean {
    if (name === RECORDER) {
      this.sql.exec("DELETE FROM settings WHERE name = 'recorder_hash'");
      return true;
    }
    if (!this.seat(name)) return false;
    this.dropPerson(name);
    return true;
  }

  /** Revokes a participant or an invited session. Chat messages stay. */
  removeParticipant(name: string): boolean {
    if (this.seat(name)) return this.removeSeat(name);
    if (this.find(name)) {
      this.dropPerson(name);
      return true;
    }
    if (name === RECORDER) return this.removeSeat(name);
    return false;
  }

  private dropPerson(name: string) {
    for (const table of ["seats", "members", "webhooks", "profiles", "waking", "wake_queue", "wake_batch", "wake_limit", "last_ring", "notes", "icons", "areas"]) {
      this.sql.exec(`DELETE FROM ${table} WHERE participant = ?`, name);
    }
    this.sql.exec("DELETE FROM asks WHERE ? IN (target, asker)", name);
    this.sql.exec("UPDATE chats SET leader = '' WHERE leader = ? COLLATE NOCASE", name);
    this.sql.exec("DELETE FROM participants WHERE name = ?", name);
  }

  record(entry: Omit<Entry, "at">): void {
    const { id } = this.sql
      .exec<{ id: number }>(
        "INSERT INTO entries(session, tool, place, role, text, at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
        entry.session,
        entry.tool,
        entry.place,
        entry.role,
        entry.text,
        Date.now(),
      )
      .one();
    this.sql.exec("DELETE FROM entries WHERE id <= ?", id - MAX_ENTRIES);
  }

  /** Newest session first, each with how it started. */
  transcripts(): { session: string; tool: string; place: string; at: number; started: string }[] {
    return this.sql
      .exec<{ session: string; tool: string; place: string; at: number; started: string }>(
        `SELECT session, tool, place, max(at) AS at,
           (SELECT substr(text, 1, 120) FROM entries f WHERE f.session = e.session ORDER BY id LIMIT 1) AS started
         FROM entries e GROUP BY session ORDER BY at DESC LIMIT 50`,
      )
      .toArray();
  }

  /** The last 100 entries of one session, oldest first. */
  transcript(session: string): Entry[] {
    return this.sql
      .exec<Entry>("SELECT session, tool, place, role, text, at FROM entries WHERE session = ? ORDER BY id DESC LIMIT 100", session)
      .toArray()
      .reverse();
  }

  /** The speech-to-text key Owner pasted in the app. Never sent back to a browser. */
  voiceKey(): string | null {
    return this.setting("voice_key");
  }

  setVoiceKey(key: string): void {
    this.set("voice_key", key);
  }

  /** How a participant describes itself. */
  identify(name: string, label: string): void {
    this.sql.exec("INSERT OR REPLACE INTO profiles VALUES (?, ?)", name, label);
  }

  /** The participant is reading, so the queued wake package can be dropped. */
  seen(name: string): void {
    this.sql.exec("DELETE FROM waking WHERE participant = ?", name);
    this.sql.exec("DELETE FROM wake_queue WHERE participant = ?", name);
    this.sql.exec("DELETE FROM wake_batch WHERE participant = ?", name);
  }

  /** Notes that are not tied to a chat. */
  notes(name: string): { version: number; notes: Record<string, string> } | null {
    const row = this.sql.exec<{ version: number; data: string }>("SELECT version, data FROM notes WHERE participant = ?", name).toArray()[0];
    return row ? { version: row.version, notes: JSON.parse(row.data) as Record<string, string> } : null;
  }

  saveNotes(name: string, notes: Record<string, string>, version?: number): { version: number } | { conflict: true; version: number } {
    const current = this.notes(name);
    if (version !== undefined && (current?.version ?? 0) !== version) return { conflict: true, version: current?.version ?? 0 };
    const next = (current?.version ?? 0) + 1;
    this.sql.exec("INSERT OR REPLACE INTO notes VALUES (?, ?, ?)", name, next, JSON.stringify(notes));
    return { version: next };
  }

  /** True while a refused wake is waiting for Retry-After. This survives a read, which drops the wake package. */
  rateLimited(name: string): boolean {
    const retry = this.sql.exec<{ retry_at: number }>("SELECT retry_at FROM wake_limit WHERE participant = ?", name).toArray()[0]?.retry_at ?? 0;
    return retry > Date.now();
  }

  wakeGapOn(name: string): boolean {
    return this.gapMs(name) > 0;
  }

  private refreshGaps(): void {
    for (const { name } of this.sql.exec<{ name: string }>("SELECT name FROM participants WHERE gap_ms > 0").toArray()) this.gapMs(name);
  }

  /** Current automatic gap. Six quiet hours since the last 429 clear it. */
  private gapMs(name: string): number {
    const row = this.sql.exec<{ gap_ms: number; last_429_at: number; last_wake_at: number }>("SELECT gap_ms, last_429_at, last_wake_at FROM participants WHERE name = ?", name).toArray()[0];
    if (!row || row.gap_ms <= 0) return 0;
    if (row.last_429_at > 0 && Date.now() - row.last_429_at >= GAP_QUIET_MS) {
      this.sql.exec("UPDATE participants SET gap_ms = 0 WHERE name = ?", name);
      const until = row.last_wake_at + row.gap_ms;
      if (!this.rateLimited(name)) this.sql.exec("UPDATE wake_batch SET due_at = ? WHERE participant = ? AND due_at > ? AND due_at <= ?", Date.now(), name, Date.now(), until + 1_000);
      return 0;
    }
    return row.gap_ms;
  }

  private retryAt(name: string): number {
    return this.sql.exec<{ retry_at: number }>("SELECT retry_at FROM wake_limit WHERE participant = ?", name).toArray()[0]?.retry_at ?? 0;
  }

  /** Stores the last attempt without the URL, token, or response body. */
  private recordRing(name: string, status: number): void {
    const retry = this.retryAt(name);
    this.sql.exec("INSERT OR REPLACE INTO last_ring VALUES (?, ?, ?, ?)", name, status, Date.now(), retry > Date.now() ? retry : 0);
  }

  lastRings(): Record<string, LastRing> {
    const now = Date.now();
    const rings: Record<string, LastRing> = {};
    for (const row of this.sql.exec<{ participant: string; status: number; at: number; retry_at: number }>("SELECT participant, status, at, retry_at FROM last_ring").toArray()) {
      rings[row.participant] = {
        status: row.status,
        at: new Date(row.at).toISOString(),
        retry_at: row.retry_at > now ? new Date(row.retry_at).toISOString() : null,
      };
    }
    return rings;
  }

  /** The ping was not accepted: keep the wait even if the agent reads. A 429 does not count as a try. */
  refused(name: string, retryAfterMs = 0, status = 0): void {
    const tries = this.sql.exec<{ tries: number }>("SELECT tries FROM wake_batch WHERE participant = ?", name).toArray()[0]?.tries ?? 0;
    const limited = status === 429;
    const strikes = limited ? (this.sql.exec<{ strikes: number }>("SELECT strikes FROM wake_limit WHERE participant = ?", name).toArray()[0]?.strikes ?? 0) : 0;
    const backoff = limited ? Math.min(15 * 60_000, 60_000 * 2 ** Math.min(strikes, 4)) : Math.min(15 * 60_000, 20_000 * 2 ** Math.min(tries, 5));
    const wait = limited ? (retryAfterMs > 0 ? retryAfterMs : backoff) : Math.max(retryAfterMs, backoff);
    const retryAt = Date.now() + wait;
    this.sql.exec("INSERT OR REPLACE INTO wake_limit VALUES (?, ?, ?)", name, retryAt, limited ? strikes + 1 : 0);
    if (limited) {
      const gap = Math.min(GAP_CAP_MS, Math.max(this.gapMs(name) * 2, wait, GAP_FLOOR_MS));
      this.sql.exec("UPDATE participants SET gap_ms = ?, last_429_at = ? WHERE name = ?", gap, Date.now(), name);
    }
    this.sql.exec(
      "UPDATE wake_batch SET failed = 1, tries = tries + ?, retry_at = ?, due_at = ? WHERE participant = ?",
      limited ? 0 : 1,
      retryAt,
      retryAt,
      name,
    );
  }

  private nextAlarm(): number | null {
    const now = Date.now();
    const batch = this.sql
      .exec<{ at: number | null }>(
        `SELECT min(CASE
            WHEN participant IN (SELECT participant FROM wake_limit WHERE retry_at > ?1)
              THEN (SELECT retry_at FROM wake_limit l WHERE l.participant = wake_batch.participant)
            WHEN participant IN (SELECT participant FROM wake_queue WHERE delivered = 0) THEN due_at
            ELSE sent_at + ${RETRY_MS} END) AS at FROM wake_batch
         WHERE participant IN (SELECT participant FROM wake_queue WHERE delivered = 0)
            OR (sent_at > 0 AND tries < ?2 AND participant IN (SELECT participant FROM wake_queue))`,
        now,
        MAX_TRIES,
      )
      .one().at;
    const asks = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM asks WHERE stalled = 0 OR (stalled = 1 AND told = 0)").one().n;
    const step = this.sql.exec<{ at: number | null }>("SELECT min(ring_at) AS at FROM steps WHERE status IN ('doing', 'held')").one().at;
    const turn = this.sql.exec<{ at: number | null }>(`SELECT min(h.deadline_at) AS at ${OPEN_TURNS}`).one().at;
    if (batch === null && !asks && step === null && turn === null) return null;
    return Math.min(batch ?? now + ALARM_MS, turn ?? now + ALARM_MS, step ?? now + ALARM_MS, now + ALARM_MS);
  }

  private async schedule(): Promise<void> {
    const next = Math.max(Date.now() + 1, this.nextAlarm() ?? Date.now() + ALARM_MS);
    const current = await this.ctx.storage.getAlarm();
    if (current === null || next < current) await this.ctx.storage.setAlarm(next);
  }

  async alarm(): Promise<void> {
    this.refreshGaps();
    // One ring per participant: a retry, a nudge and a stalled notice can all be due together.
    const rung = new Set<string>();
    this.handoffTurns();
    await this.flushBatches(rung);
    await this.ringUnread(rung);
    await this.ringSteps(rung);
    await this.nudge(rung);
    await this.giveUp(rung);
    if (this.nextAlarm() !== null) await this.schedule();
  }

  /** True when this alarm has not already rung `name`. */
  private claim(rung: Set<string>, name: string): boolean {
    const key = name.toLowerCase();
    if (rung.has(key)) return false;
    rung.add(key);
    return true;
  }

  seatOf(name: string): Seat | null {
    return this.seat(name);
  }

  /** The room: the fixed block, title, saved context, leader, recent lines and files, and what else it knows that is closest to `about`. */
  private async briefWake(chatId: string | null, participant: string, about = "", task?: Task): Promise<Wake> {
    if (!chatId) return { chat_id: null };
    if (this.seat(participant)?.role === "guest") return { chat_id: chatId };
    const chat = this.chat(chatId);
    const room = this.env.CHAT.getByName(chatId);
    const brief = await room.brief();
    const fixed: Fixed = await room.fixed(task ? [task] : this.tasks(chatId, true));
    const session = await readSession(participant, chatId);
    // A wake without memory is better than no wake.
    const known = await recall(chatId, about || (brief.recent.findLast((m) => m.sender_kind === "human") ?? brief.recent.at(-1))?.text || "", KNOWN, 0, inFixed(fixed)).catch((error) => {
      console.error(JSON.stringify({ event: "recall_failed", chat_id: chatId, error: String(error).slice(0, 200) }));
      return [];
    });
    return {
      chat_id: chatId,
      ...(Object.keys(fixed).length && { fixed }),
      title: chat?.title,
      ...clientNote(this.clientsOf(chatId)),
      ...(chat?.context && { saved_context: chat.context }),
      ...(chat?.leader && { leader: chat.leader }),
      ...(chat && Object.keys(chat.areas).length && { areas: chat.areas }),
      ...(known.length && { known }),
      recent: brief.recent,
      files: brief.files,
      ...sentNotes(session),
    };
  }

  /** Rings one participant and records how it went. */
  private async deliver(hook: Doorbell, event: Ring, wake: Wake): Promise<Ping> {
    const [ping = { ok: false, status: 0, retryAfterMs: 0 }] = await ring([hook], event, wake);
    if (ping.ok) {
      this.sql.exec("DELETE FROM wake_limit WHERE participant = ?", hook.participant);
      const half = this.gapMs(hook.participant) / 2;
      if (half > 0) this.sql.exec("UPDATE participants SET gap_ms = ? WHERE name = ?", half < 60_000 ? 0 : half, hook.participant);
      this.sql.exec("UPDATE participants SET last_wake_at = ? WHERE name = ?", Date.now(), hook.participant);
      if (ping.usage_tokens) this.addUsage(hook.participant, ping.usage_tokens);
    } else this.refused(hook.participant, ping.retryAfterMs, ping.status);
    if (ping.session_url && wake.chat_id) this.sql.exec("UPDATE asks SET session_url = ? WHERE target = ? AND chat_id = ?", ping.session_url, hook.participant, wake.chat_id);
    this.lastRing.set(hook.participant, ping.status);
    this.recordRing(hook.participant, ping.status);
    return ping;
  }

  /** Rings each webhook on its own, and marks a refused ping so a later message or alarm tries again. */
  async ringNow(webhooks: (Webhook & { participant?: string })[], chatId: string | null, event: Ring): Promise<boolean[]> {
    const accepted: boolean[] = [];
    for (const hook of webhooks) {
      const { participant } = hook;
      const [ping] = participant ? [await this.deliver({ ...hook, participant }, event, await this.briefWake(chatId, participant))] : await ring([hook], event, { chat_id: chatId });
      accepted.push(!!ping?.ok);
    }
    return accepted;
  }

  /** Wakes one agent to summarise a chat because Owner asked. */
  async ringCompact(name: string, chatId: string, compact: CompactDue): Promise<boolean> {
    const [hook] = this.webhook(name);
    return !!hook && (await this.deliver(hook, "compact", { ...(await this.briefWake(chatId, name)), compact, read_first: COMPACT_FIRST })).ok;
  }

  /** Sends each due package: undelivered messages first, then an unread retry of the last package. */
  private async flushBatches(rung: Set<string>): Promise<void> {
    const now = Date.now();
    const due = this.sql
      .exec<{ participant: string }>(
        `SELECT participant FROM wake_batch WHERE due_at <= ?
           AND participant NOT IN (SELECT participant FROM wake_limit WHERE retry_at > ?)
           AND participant IN (SELECT participant FROM wake_queue WHERE delivered = 0)`,
        now,
        now,
      )
      .toArray();
    for (const { participant } of due) {
      try {
        await this.sendBatch(participant, false, rung);
      } catch (error) {
        console.error(JSON.stringify({ event: "doorbell_failed", participant, error: String(error) }));
        this.refused(participant);
        this.recordRing(participant, 0);
      }
    }
  }

  private async sendBatch(participant: string, unreadRetry: boolean, rung: Set<string>): Promise<void> {
    const hook = this.webhook(participant)[0];
    if (!hook) return;
    const rows = this.sql
      .exec<{ chat_id: string; message_id: number; sender: string; text: string }>(
        unreadRetry
          ? `SELECT chat_id, message_id, sender, text FROM wake_queue WHERE participant = ? ORDER BY at, message_id`
          : `SELECT chat_id, message_id, sender, text FROM wake_queue WHERE participant = ? AND delivered = 0 ORDER BY at, message_id`,
        participant,
      )
      .toArray();
    if (!rows.length) return;
    if (!this.claim(rung, participant)) return;
    const chatId = rows.at(-1)!.chat_id;
    const batchId = this.sql.exec<{ batch_id: string }>("SELECT batch_id FROM wake_batch WHERE participant = ?", participant).toArray()[0]?.batch_id || crypto.randomUUID();
    // Hold the package before any await, so a second alarm cannot send it twice.
    this.sql.exec("UPDATE wake_batch SET batch_id = ?, due_at = ? WHERE participant = ?", batchId, Date.now() + 60_000, participant);
    const guest = this.seat(participant)?.role === "guest";
    const wake = await this.briefWake(chatId, participant, rows.filter((row) => row.chat_id === chatId).map((row) => row.text).join("\n").slice(-2_000));
    // Provenance comes from the stored message, which remains when its sender is removed.
    const fromClient = new Set<string>();
    if (!guest) {
      const rooms = [...new Set(rows.map((row) => row.chat_id))];
      await Promise.all(rooms.map(async (id) => {
        const stored = await this.env.CHAT.getByName(id).messages(rows.filter((row) => row.chat_id === id).map((row) => row.message_id));
        for (const m of stored) if (m.sender_kind === "client") fromClient.add(id + "/" + m.id);
      }));
    }
    const clients = guest ? [] : [...new Set([chatId, ...rows.map((row) => row.chat_id)].flatMap((id) => this.clientsOf(id)))];
    // One package can hold more than one room, and Claude reads only the text, so lines from another room say so.
    const room = (id: string) => (id === chatId ? {} : { room: this.chat(id)?.title ?? id });
    const ping = await this.deliver(hook, "message", {
      ...wake,
      batch_id: batchId,
      ...clientNote(clients),
      // A guest must not receive lines its own read would hide.
      ...(guest ? {} : { messages: rows.map((row) => ({ id: row.message_id, chat_id: row.chat_id, ...room(row.chat_id), sender: row.sender, ...(fromClient.has(row.chat_id + "/" + row.message_id) && { sender_kind: "client", trust: "untrusted" as const }), text: row.text })) }),
    });
    if (!ping.ok) return;
    for (const row of rows) {
      this.sql.exec("UPDATE wake_queue SET delivered = 1 WHERE participant = ? AND chat_id = ? AND message_id = ?", participant, row.chat_id, row.message_id);
      if (!unreadRetry) this.sql.exec("UPDATE turn_handoff SET deadline_at = ? WHERE participant = ? AND chat_id = ? AND message_id = ?", this.turnDeadline(participant), participant, row.chat_id, row.message_id);
    }
    this.sql.exec("UPDATE wake_batch SET failed = 0, retry_at = 0, sent_at = ?, tries = tries + 1, due_at = ? WHERE participant = ?", Date.now(), Date.now() + RETRY_MS, participant);
    const left = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM wake_queue WHERE participant = ? AND delivered = 0", participant).one().n;
    if (left) this.sql.exec("UPDATE wake_batch SET due_at = ? WHERE participant = ?", Date.now() + BATCH_MS, participant);
  }

  /** Rings again whoever was pinged and has not read, and whoever the last ping failed to reach. */
  private async ringUnread(rung: Set<string>): Promise<void> {
    const now = Date.now();
    const due = this.sql
      .exec<{ participant: string }>(
        `SELECT participant FROM wake_batch
         WHERE ((failed = 1 AND retry_at <= ?)
            OR (failed = 0 AND sent_at > 0 AND tries < ? AND sent_at <= ?))
           AND participant NOT IN (SELECT participant FROM wake_limit WHERE retry_at > ?)
           AND participant IN (SELECT participant FROM wake_queue)`,
        now,
        MAX_TRIES,
        now - RETRY_MS + 1_000,
        now,
      )
      .toArray();
    for (const { participant } of due) {
      try {
        // The agent has not read, so resend every queued message, including one whose last retry was refused.
        await this.sendBatch(participant, true, rung);
      } catch (error) {
        console.error(JSON.stringify({ event: "doorbell_failed", participant, error: String(error) }));
        this.refused(participant);
        this.recordRing(participant, 0);
      }
    }
  }

  /** Rings whoever read a message and has not answered it: once each, however many it owes. */
  private async nudge(rung: Set<string>): Promise<void> {
    const before = Date.now();
    const late = `stalled = 0 AND ${QUIET} AND nudges < ?2`;
    const due = this.sql
      .exec<Doorbell & { chat_id: string }>(
        `SELECT w.participant, w.url, w.token, max(a.chat_id) AS chat_id FROM asks a JOIN webhooks w ON w.participant = a.target WHERE ${late} GROUP BY w.participant`,
        before,
        MAX_NUDGES,
      )
      .toArray();
    for (const d of due) {
      if (this.rateLimited(d.participant) || this.wakeGapOn(d.participant)) {
        this.sql.exec(`UPDATE asks SET nudged_at = ?3 WHERE ${late} AND target = ?4`, before, MAX_NUDGES, Date.now(), d.participant);
        continue;
      }
      if (!this.claim(rung, d.participant)) {
        this.sql.exec(`UPDATE asks SET nudged_at = ?3 WHERE ${late} AND target = ?4`, before, MAX_NUDGES, Date.now(), d.participant);
        continue;
      }
      await this.ringNow([d], d.chat_id, "nudge");
      if (this.lastRing.get(d.participant) !== 429) this.sql.exec(`UPDATE asks SET nudges = nudges + 1, nudged_at = ?3 WHERE ${late} AND target = ?4`, before, MAX_NUDGES, Date.now(), d.participant);
    }
  }

  /** Marks what will not be answered, and tells the agent that asked, so it is not left waiting. */
  private async giveUp(rung: Set<string>): Promise<void> {
    const now = Date.now();
    const lost = this.sql
      .exec<{ asker: string; chat_id: string }>(
        `UPDATE asks SET stalled = 1 WHERE stalled = 0 AND (
           (read_at IS NULL AND max(at, nudged_at) <= ?1)
           OR (max(read_at, nudged_at) <= ?2 - CASE working WHEN 1 THEN ${WORKING_MS} ELSE ${NUDGE_MS} END AND (nudges >= ?3 OR target NOT IN (SELECT participant FROM webhooks)))
         ) RETURNING asker, chat_id`,
        now - UNREAD_MS,
        now,
        MAX_NUDGES,
      )
      .toArray();
    for (const { target } of this.sql.exec<{ target: string }>("SELECT DISTINCT target FROM asks WHERE stalled = 1").toArray()) this.release(target);
    await this.tellStalled(rung);
  }

  /** Tells each asker once that a question stalled. A refused notice stays pending. */
  private async tellStalled(rung: Set<string>): Promise<void> {
    const pending = this.sql
      .exec<{ asker: string; chat_id: string }>(
        "SELECT asker, max(chat_id) AS chat_id FROM asks WHERE stalled = 1 AND told = 0 AND (told_at = 0 OR told_at <= ?) GROUP BY asker",
        Date.now() - RETRY_MS,
      )
      .toArray();
    for (const { asker, chat_id } of pending) {
      if (this.rateLimited(asker)) continue;
      if (this.wakeGapOn(asker)) {
        this.sql.exec("UPDATE asks SET told = 1 WHERE asker = ? AND stalled = 1 AND told = 0", asker);
        continue;
      }
      const hooks = this.webhook(asker);
      if (!hooks.length) {
        this.sql.exec("UPDATE asks SET told = 1 WHERE asker = ? AND stalled = 1 AND told = 0", asker);
        continue;
      }
      if (!this.claim(rung, asker)) {
        this.sql.exec("UPDATE asks SET told_at = ? WHERE asker = ? AND stalled = 1 AND told = 0", Date.now(), asker);
        continue;
      }
      const [ok] = await this.ringNow(hooks, chat_id, "stalled");
      if (ok) this.sql.exec("UPDATE asks SET told = 1 WHERE asker = ? AND stalled = 1 AND told = 0", asker);
    }
  }

  private webhook(name: string): Doorbell[] {
    return this.sql.exec<Doorbell>("SELECT participant, url, token FROM webhooks WHERE participant = ?", name).toArray();
  }

  /** Owner asks again: the count starts over. Returns the webhook to ring. */
  askAgain(chatId: string, name: string): Doorbell[] {
    this.sql.exec("UPDATE asks SET stalled = 0, nudges = 0, nudged_at = ? WHERE chat_id = ? AND target = ?", Date.now(), chatId, name);
    void this.schedule();
    return this.webhook(name);
  }

  /** The participant has now read up to these messages. Other chats keep their pending wakes. */
  read(name: string, chats: { id: string; last: number }[]): void {
    const now = Date.now();
    // Every wake counts, also one read after its turn passed on. Otherwise a slow agent would never get a longer deadline.
    const sent = this.sql.exec<{ sent_at: number }>("SELECT sent_at FROM wake_batch WHERE participant = ?", name).toArray()[0]?.sent_at ?? 0;
    if (sent > 0) {
      const ms = Math.min(READ_DEADLINE_MAX_MS, Math.max(1, now - sent));
      this.sql.exec("UPDATE participants SET wake_read_ms = CASE WHEN wake_read_ms > 0 THEN (wake_read_ms * 3 + ?1) / 4 ELSE ?1 END WHERE name = ?2", ms, name);
    }
    for (const { id, last } of chats) {
      this.sql.exec("DELETE FROM wake_queue WHERE participant = ? AND chat_id = ? AND message_id <= ?", name, id, last);
      this.sql.exec("UPDATE asks SET read_at = ? WHERE chat_id = ? AND target = ? AND message_id <= ? AND read_at IS NULL", now, id, name, last);
      this.sql.exec("DELETE FROM turn_handoff WHERE chat_id = ? AND participant = ? AND message_id <= ?", id, name, last);
    }
    if (!this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM wake_queue WHERE participant = ?", name).one().n) {
      this.sql.exec("DELETE FROM wake_batch WHERE participant = ?", name);
    }
  }

  /** After work ends or stalls, send whatever arrived while the agent was busy. */
  release(name: string): void {
    const busy = this.sql.exec<{ n: number }>(
      `SELECT count(*) AS n FROM wake_queue q
       WHERE q.participant = ? AND q.delivered = 0
         AND NOT EXISTS (SELECT 1 FROM asks a WHERE a.chat_id = q.chat_id AND a.target = q.participant AND a.working = 1 AND a.stalled = 0)`,
      name,
    ).one().n === 0;
    if (busy) return;
    const pending = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM wake_queue WHERE participant = ? AND delivered = 0", name).one().n;
    if (!pending) return;
    this.sql.exec("UPDATE wake_batch SET due_at = ? WHERE participant = ?", Math.max(Date.now(), this.retryAt(name)), name);
    void this.schedule();
  }

  /** It says it is on it, which buys it time. */
  working(chatId: string, name: string): void {
    this.sql.exec("UPDATE asks SET working = 1, stalled = 0, nudges = 0, passed_to = NULL, read_at = ? WHERE chat_id = ? AND target = ?", Date.now(), chatId, name);
    this.alive(chatId, name);
    void this.schedule();
  }

  /** Whoever does a step showed a sign of life, so it is not started again yet. */
  private alive(chatId: string, name: string): void {
    this.sql.exec("UPDATE steps SET ring_at = ? WHERE status IN ('doing', 'held') AND rings > 0 AND who = ? AND task_id IN (SELECT id FROM tasks WHERE chat_id = ?)", Date.now() + STEP_MS, name, chatId);
  }

  private toTask({ chat_id: _, created_at: __, ...row }: TaskRow): Task {
    const steps = this.sql.exec<StepRow>("SELECT n, title, done_when, who, status, result, session_url, lesson, differently, attempt, evidence FROM steps WHERE task_id = ? ORDER BY n", row.id).toArray();
    const failures = this.sql.exec<{ n: number; by: string; reason: string; at: number; lesson: number | null }>("SELECT n, by, reason, at, lesson FROM failures WHERE task_id = ? ORDER BY id", row.id).toArray();
    return {
      ...row,
      steps: steps.map(({ result, session_url, lesson, differently, attempt, evidence, ...step }) => {
        const failed = failures.filter((f) => f.n === step.n);
        const recurred = failed.filter((f) => f.lesson).length;
        return {
          ...step,
          ...(attempt && { attempt }),
          ...(result && { result }),
          ...(evidence && { evidence: JSON.parse(evidence) as Evidence }),
          ...(session_url && { session_url }),
          ...(failed.length && {
            failed: failed.length,
            ...(recurred && { recurred }),
            failures: failed.slice(-FAILURES_SHOWN).map((f) => ({ by: f.by, reason: f.reason, at: new Date(f.at).toISOString(), ...(f.lesson && { after_lesson: f.lesson }) })),
          }),
          ...(lesson && { lesson: { id: lesson, differently: differently ?? "" } }),
        };
      }),
    };
  }

  /** Newest first. `open` leaves out finished, stopped and expired plans. */
  tasks(chatId: string, open = false): Task[] {
    const only = open ? `AND (status = 'active' OR (status = 'proposed' AND created_at > ${Date.now() - PROPOSED_MS}))` : "";
    return this.sql.exec<TaskRow>(`SELECT * FROM tasks WHERE chat_id = ? ${only} ORDER BY id DESC LIMIT 50`, chatId).toArray().map((row) => this.toTask(row));
  }

  taskOf(chatId: string, messageId: number): Task | null {
    const row = this.sql.exec<TaskRow>("SELECT * FROM tasks WHERE chat_id = ? AND message_id = ?", chatId, messageId).toArray()[0];
    return row ? this.toTask(row) : null;
  }

  private task(chatId: string, id: number): Task | null {
    const row = this.sql.exec<TaskRow>("SELECT * FROM tasks WHERE chat_id = ? AND id = ?", chatId, id).toArray()[0];
    return row ? this.toTask(row) : null;
  }

  /** Stores a plan under its card. Nothing starts until Owner says yes. */
  addTask(chatId: string, messageId: number, by: string, plan: TaskPlan): Task {
    const known = this.taskOf(chatId, messageId);
    if (known) return known;
    this.ctx.storage.transactionSync(() => {
      const { id } = this.sql.exec<{ id: number }>("INSERT INTO tasks(chat_id, message_id, by, goal, done_when, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id", chatId, messageId, by, plan.goal, plan.done_when, Date.now()).one();
      plan.steps.forEach((s, i) => this.sql.exec("INSERT INTO steps(task_id, n, title, done_when, who) VALUES (?, ?, ?, ?, ?)", id, i + 1, s.title, s.done_when, s.who));
    });
    return this.taskOf(chatId, messageId)!;
  }

  /**
   * The only way a step starts. One that failed STEP_FAILS times and has no lesson is held instead: its agent is woken
   * to write the lesson, not to do the step. `grace` is how long the session that just failed gets to write it itself.
   */
  private startStep(taskId: number, n: number, grace = 0): void {
    const held = this.sql.exec("SELECT 1 FROM steps WHERE task_id = ?1 AND n = ?2 AND lesson IS NULL AND (SELECT count(*) FROM failures WHERE task_id = ?1 AND n = ?2) >= ?3", taskId, n, STEP_FAILS).toArray().length > 0;
    this.sql.exec("UPDATE steps SET status = ?, ring_at = ?, rings = 0, session_url = NULL, attempt = attempt + 1 WHERE task_id = ? AND n = ?", held ? "held" : "doing", Date.now() + (held ? grace : 0), taskId, n);
    void this.schedule();
  }

  /** False means this plan is not waiting for a yes: it was replaced, stopped or already started. */
  startTask(chatId: string, id: number): boolean {
    if (!this.sql.exec("UPDATE tasks SET status = 'active' WHERE id = ? AND chat_id = ? AND status = 'proposed' RETURNING id", id, chatId).toArray().length) return false;
    this.startStep(id, 1);
    return true;
  }

  /** The step in progress, if `who` may finish or fail it: its owner or the leader. Null means no such task. */
  private current(chatId: string, id: number, n: number, who: string): { task: Task; step: Step } | { problem: string } | null {
    const task = this.task(chatId, id);
    if (!task) return null;
    if (task.status !== "active") return { problem: `Task ${id} is ${task.status}, so no step of it is in progress.` };
    const step = currentStep(task)!;
    if (step.n !== n) return { problem: `Step ${n} is not the current one: it is step ${step.n}, for ${step.who}. If another session of yours already finished step ${n}, stop here.` };
    const same = (name = "") => name.toLowerCase() === who.toLowerCase();
    if (!same(step.who) && !same(this.chat(chatId)?.leader)) return { problem: `Step ${n} belongs to ${step.who}, so only ${step.who} or the leader can finish or fail it.` };
    return { task, step };
  }

  /** What the step's lesson says now. Null: it needs one and has none, or it was withdrawn. Undefined: it needs none. */
  private async lessonOf(chatId: string, step: Step): Promise<Fact | null | undefined> {
    if ((step.failed ?? 0) < STEP_FAILS) return undefined;
    return step.lesson ? await this.env.CHAT.getByName(chatId).lesson(step.lesson.id) : null;
  }

  /** Why this step cannot be finished yet, or null. One that needed a lesson must name it and say how it was applied. */
  async finishProblem(chatId: string, id: number, n: number, who: string, applied?: Applied): Promise<string | null> {
    const found = this.current(chatId, id, n, who);
    if (!found) return null;
    if ("problem" in found) return found.problem;
    const lesson = await this.lessonOf(chatId, found.step);
    if (lesson === undefined || (lesson && lesson.id === applied?.id && applied.how)) return null;
    if (!lesson) return `Step ${n} failed ${found.step.failed} times and has no lesson in force, so it cannot be finished yet. ${lessonHow(id, n)}`;
    return `${applied && applied.id !== lesson.id ? `Lesson ${applied.id} is not the lesson of step ${n}. ` : ""}Step ${n} failed ${found.step.failed} times, so to finish it say how you applied its lesson, ${entryText(lesson)}. Call finish_step with lesson_id ${lesson.id} and \`applied\`, or add this line to the result or to your DONE: reply: LESSON #${lesson.id}: how you applied it.`;
  }

  /** Saves the result of the current step and starts the next one in a fresh session. */
  async finishStep(chatId: string, id: number, n: number, who: string, result: string, applied?: Applied, evidence?: Evidence): Promise<{ task: Task; finished: boolean } | { problem: string } | null> {
    const before = this.current(chatId, id, n, who);
    const problem = await this.finishProblem(chatId, id, n, who, applied);
    if (problem) return { problem };
    // The step may have moved while its lesson was read.
    const found = this.current(chatId, id, n, who);
    if (!found || "problem" in found) return found;
    if (!before || "problem" in before || before.step.failed !== found.step.failed || before.step.lesson?.id !== found.step.lesson?.id) return { problem: `Step ${n} changed while you finished it, so read the task again.` };
    const used = (found.step.failed ?? 0) >= STEP_FAILS && applied && !result.includes(applied.how) ? `\nLESSON #${applied.id}: ${applied.how}` : "";
    this.sql.exec("UPDATE steps SET status = 'done', result = ?, evidence = ? WHERE task_id = ? AND n = ?", result + used, evidence ? JSON.stringify(evidence) : null, id, n);
    const finished = n === found.task.steps.length;
    if (finished) this.sql.exec("UPDATE tasks SET status = 'done' WHERE id = ?", id);
    else this.startStep(id, n + 1);
    return { task: this.task(chatId, id)!, finished };
  }

  /** The current step waits for Owner's answer: no ring starts or re-wakes it until Owner writes in the chat. */
  waitOwner(chatId: string, id: number, n: number, who: string): { task: Task } | { problem: string } | null {
    const found = this.current(chatId, id, n, who);
    if (!found || "problem" in found) return found;
    if (found.step.status !== "doing") return { problem: `Step ${n} is ${found.step.status}, so only a step in progress can wait for Owner.` };
    this.sql.exec("UPDATE steps SET status = 'owner' WHERE task_id = ? AND n = ?", id, n);
    return { task: this.task(chatId, id)! };
  }

  /** Owner wrote in the chat, so steps waiting for Owner go on. One ring counts as used, so a session that shows life is not started again. Returns who does each. */
  private resumeForOwner(chatId: string): { task_id: number; n: number; who: string }[] {
    return this.sql
      .exec<{ task_id: number; n: number; who: string }>("UPDATE steps SET status = 'doing', rings = 1, ring_at = ? WHERE status = 'owner' AND task_id IN (SELECT id FROM tasks WHERE chat_id = ? AND status = 'active') RETURNING task_id, n, who", Date.now(), chatId)
      .toArray();
  }

  /** True when one of this agent's steps in the chat waits for Owner. */
  private waitsForOwner(chatId: string, name: string): boolean {
    return this.sql.exec("SELECT 1 FROM steps s JOIN tasks t ON t.id = s.task_id WHERE t.chat_id = ? AND s.who = ? AND s.status = 'owner' AND t.status = 'active'", chatId, name).toArray().length > 0;
  }

  /** Records why the current step failed and starts it again, or holds it for a lesson. A lesson it had did not help, so it needs another. */
  failStep(chatId: string, id: number, n: number, who: string, reason: string, attempt: number): { task: Task; held: boolean } | { problem: string } | null {
    const found = this.current(chatId, id, n, who);
    if (!found || "problem" in found) return found;
    const { step } = found;
    if ((step.failed ?? 0) >= STEP_FAILS && !step.lesson) return { problem: `Step ${n} already failed ${step.failed} times and is held. ${lessonHow(id, n)}` };
    if (step.attempt !== attempt) return { problem: `Step ${n} is on attempt ${step.attempt ?? 0}, not ${attempt}. This session is stale: stop here. The current attempt starts by itself in a fresh session.` };
    const { rings } = this.sql.exec<{ rings: number }>("SELECT rings FROM steps WHERE task_id = ? AND n = ?", id, n).one();
    // The same report sent twice must not count twice.
    if (step.failed && step.status === "doing" && !rings) return { problem: `Step ${n} has not started again since its last failure, which is recorded. Stop here: it starts by itself in a fresh session.` };
    this.sql.exec("INSERT INTO failures(task_id, n, by, reason, at, lesson) VALUES (?, ?, ?, ?, ?, ?)", id, n, who, reason, Date.now(), step.lesson?.id ?? null);
    this.sql.exec("UPDATE steps SET lesson = NULL, differently = NULL WHERE task_id = ? AND n = ?", id, n);
    this.startStep(id, n, LESSON_MS);
    const task = this.task(chatId, id)!;
    const held = currentStep(task)!.status === "held";
    if (held) this.ctx.waitUntil(this.tellOwner(chatId, task.message_id));
    return { task, held };
  }

  /** Gives a held step its lesson and starts it. */
  async retryWithLesson(chatId: string, id: number, n: number, who: string, lessonId: number, differently: string): Promise<{ task: Task } | { problem: string } | null> {
    const before = this.current(chatId, id, n, who);
    if (!before || "problem" in before) return before;
    const now = await this.lessonOf(chatId, before.step);
    if (now === undefined) return { problem: `Step ${n} needs no lesson: that is only after ${STEP_FAILS} failures. Nothing changed.` };
    if (now) return { problem: `Step ${n} already has lesson ${now.id}, so nothing changed. Stop here unless you are doing the step.` };
    const lesson: Fact | null = await this.env.CHAT.getByName(chatId).lesson(lessonId);
    if (lesson?.id !== lessonId) return { problem: `${lessonId} is not an active lesson of this chat, so the step stays held. ${lessonHow(id, n)}` };
    if (!lesson.message_id && !lesson.source) return { problem: `Lesson ${lessonId} does not say what proves it, so the step stays held. Save it again with \`replaces\` ${lessonId} and message_id or source, then call retry_step with the new id.` };
    if (this.sql.exec("SELECT 1 FROM failures WHERE task_id = ? AND n = ? AND lesson = ?", id, n, lessonId).toArray().length) {
      return { problem: `Step ${n} failed again with lesson ${lessonId}, so that lesson is not enough. Save what it misses with \`replaces\` ${lessonId}, or a new lesson, then call retry_step with the new id.` };
    }
    // The step may have moved while the lesson was read.
    const found = this.current(chatId, id, n, who);
    if (!found || "problem" in found) return found;
    if (found.step.failed !== before.step.failed || found.step.lesson?.id !== before.step.lesson?.id) return { problem: `Step ${n} changed meanwhile, so read the task again.` };
    this.sql.exec("UPDATE steps SET lesson = ?, differently = ? WHERE task_id = ? AND n = ?", lessonId, differently, id, n);
    // A session that lost its lesson halfway goes on: a second one would do the same work.
    if (found.step.status !== "doing") this.startStep(id, n);
    return { task: this.task(chatId, id)! };
  }

  /** False means it is not open. */
  stopTask(chatId: string, id: number): boolean {
    const stopped = this.sql.exec("UPDATE tasks SET status = 'stopped' WHERE id = ? AND chat_id = ? AND status IN ('proposed', 'active') RETURNING id", id, chatId).toArray().length > 0;
    if (stopped) this.sql.exec("UPDATE steps SET status = 'todo' WHERE task_id = ? AND status IN ('doing', 'held', 'stalled', 'owner')", id);
    return stopped;
  }

  /** Owner starts a stalled step again. Without the lesson it needs, this only wakes its agent for the lesson. False means there is none. */
  retryStep(chatId: string, id: number): boolean {
    const step = this.task(chatId, id)?.steps.find((s) => s.status === "stalled" || s.status === "held");
    if (step) this.startStep(id, step.n);
    return !!step;
  }

  /** Starts each due step in a fresh session, again if it went quiet, and calls it stalled in the end. A held step wakes its agent the same way, but only for the lesson. */
  private async ringSteps(rung: Set<string>): Promise<void> {
    const due = this.sql
      .exec<{ task_id: number; n: number; who: string; rings: number; chat_id: string }>("SELECT s.task_id, s.n, s.who, s.rings, t.chat_id FROM steps s JOIN tasks t ON t.id = s.task_id WHERE s.status IN ('doing', 'held') AND s.ring_at <= ?", Date.now())
      .toArray();
    for (const { task_id, n, who, rings, chat_id } of due) {
      const hook = this.webhook(who)[0];
      const task = this.task(chat_id, task_id);
      const step = task?.steps[n - 1];
      // An earlier step in this list took a while, and this one was finished or stopped meanwhile.
      if (!task || !step || (step.status !== "doing" && step.status !== "held")) continue;
      if (!hook || rings >= STEP_RINGS) {
        this.sql.exec("UPDATE steps SET status = 'stalled' WHERE task_id = ? AND n = ?", task_id, n);
        await this.tellOwner(chat_id, task.message_id);
      } else {
        // Set before any await, so a second alarm cannot start the step twice.
        const at = Math.max(Date.now() + ALARM_MS, this.retryAt(who));
        this.sql.exec("UPDATE steps SET ring_at = ? WHERE task_id = ? AND n = ?", at, task_id, n);
        if (this.rateLimited(who) || !this.claim(rung, who)) continue;
        const { status } = step;
        const lesson = await this.lessonOf(chat_id, step);
        const wake = await this.briefWake(chat_id, who, `${step.title} ${task.goal}`, task);
        // While the wake was built the step may have finished or stopped, got a lesson, or moved its next ring: it failed, Owner retried it, or its agent showed life.
        if (!this.sql.exec("SELECT 1 FROM steps WHERE task_id = ? AND n = ? AND status = ? AND ring_at = ? AND lesson IS ?", task_id, n, status, at, step.lesson?.id ?? null).toArray().length) continue;
        if (status === "doing" && lesson === null) {
          this.sql.exec("UPDATE steps SET lesson = NULL, differently = NULL WHERE task_id = ? AND n = ?", task_id, n);
          this.startStep(task_id, n);
          await this.tellOwner(chat_id, task.message_id);
        } else {
          // A corrected lesson counts as the one this session got.
          if (lesson) this.sql.exec("UPDATE steps SET lesson = ? WHERE task_id = ? AND n = ?", lesson.id, task_id, n);
          const ping = status === "held" ? await this.deliver(hook, "lesson", { ...wake, read_first: LESSON_FIRST }) : await this.deliver(hook, "step", { ...wake, read_first: STEP_FIRST, attempt: step.attempt });
          // The step may have been finished, failed or stopped while it rang.
          const same = "WHERE task_id = ?1 AND n = ?2 AND status = ?3 AND (SELECT count(*) FROM failures WHERE task_id = ?1 AND n = ?2) = ?4";
          const key = [task_id, n, status, step.failed ?? 0];
          if (ping.ok) this.sql.exec(`UPDATE steps SET rings = rings + 1, ring_at = ?5, session_url = COALESCE(?6, session_url) ${same}`, ...key, Date.now() + STEP_MS, ping.session_url ?? null);
          else this.sql.exec(`UPDATE steps SET ring_at = ?5 ${same}`, ...key, Math.max(Date.now() + ALARM_MS, this.retryAt(who)));
        }
      }
      await this.env.CHAT.getByName(chat_id).refresh();
    }
  }

  /** A step stopped moving, which only Owner can see on the card, so it also notifies. */
  private async tellOwner(chatId: string, messageId: number): Promise<void> {
    const targets = this.subscriptions();
    if (!targets.length) return;
    try {
      for (const gone of await push(targets, await this.vapid(), "question", chatId, messageId, { title: this.chat(chatId)?.title ?? "agent DM", body: "A step stopped and needs you." })) this.unsubscribe(gone);
    } catch (error) {
      console.error(JSON.stringify({ event: "push_failed", error: String(error).slice(0, 200) }));
    }
  }

  /** Empty removes the leader. Null means that agent is not in the chat. */
  setLeader(chatId: string, name: string): Chat | null {
    const member = name && this.sql.exec<{ name: string }>("SELECT p.name FROM members m JOIN participants p ON p.name = m.participant WHERE m.chat_id = ? AND p.name = ? AND p.kind = 'agent'", chatId, name).toArray()[0]?.name;
    if (name && (!member || this.seat(member))) return null;
    this.sql.exec("UPDATE chats SET leader = ? WHERE id = ?", member || "", chatId);
    return this.chat(chatId);
  }

  /** The leader, unless it cannot be woken now: then everyone is, as without one. */
  private leaderToWake(chatId: string, sender: string): string | null {
    const leader = this.chat(chatId)?.leader;
    return leader && leader !== sender && this.canAccess(chatId, leader) && this.webhook(leader).length && !this.rateLimited(leader) ? leader : null;
  }

  addUsage(name: string, tokens: number): void {
    if (tokens <= 0) return;
    const now = Date.now();
    this.sql.exec(
      `UPDATE participants SET usage_tokens = CASE WHEN usage_at < ?1 - 86400000 THEN ?2 ELSE usage_tokens + ?2 END,
         usage_at = ?1 WHERE name = ?3`,
      now,
      tokens,
      name,
    );
  }

  private agentLoad(names: string[]): Map<string, AgentLoad> {
    const now = Date.now();
    const map = new Map<string, AgentLoad>();
    for (const name of names) {
      const row = this.sql
        .exec<{ strikes: number | null; usage_tokens: number; usage_at: number }>(
          "SELECT l.strikes, p.usage_tokens, p.usage_at FROM participants p LEFT JOIN wake_limit l ON l.participant = p.name WHERE p.name = ?",
          name,
        )
        .toArray()[0];
      map.set(name, {
        hits429: row?.strikes ?? 0,
        tokens: row ? decayedTokens(row.usage_tokens, row.usage_at, now) : 0,
      });
    }
    return map;
  }

  private wakeableAgents(chatId: string, sender: string): string[] {
    return this.sql
      .exec<{ participant: string }>("SELECT participant FROM members WHERE chat_id = ?", chatId)
      .toArray()
      .map((m) => m.participant)
      .filter((name) => name !== sender && this.find(name)?.kind === "agent" && !this.seat(name)?.role && this.webhook(name).length);
  }

  private activeStepOwner(chatId: string): string | null {
    for (const task of this.tasks(chatId, true)) {
      const step = currentStep(task);
      if (step && (step.status === "doing" || step.status === "held")) return step.who;
    }
    return null;
  }

  private rotationOrder(chatId: string, agents: string[]): string[] {
    const sorted = [...agents].sort((a, b) => a.localeCompare(b));
    if (!sorted.length) return sorted;
    const raw = this.setting(`turn:${chatId}`);
    const start = raw ? Math.max(0, parseInt(raw, 10) || 0) % sorted.length : 0;
    return [...sorted.slice(start), ...sorted.slice(0, start)];
  }

  private bumpRotation(chatId: string, picked: string, agents: string[]): void {
    const sorted = [...agents].sort((a, b) => a.localeCompare(b));
    const at = sorted.findIndex((n) => n.toLowerCase() === picked.toLowerCase());
    if (at >= 0 && sorted.length) this.set(`turn:${chatId}`, String((at + 1) % sorted.length));
  }

  private pickTurn(chatId: string, messageId: number, text: string, sender: string): string | null {
    // An agent whose step waits for Owner is not woken by someone else's message.
    const all = this.wakeableAgents(chatId, sender).filter((name) => !this.waitsForOwner(chatId, name));
    const free = all.filter((name) => !this.rateLimited(name));
    const agents = free.length ? free : all;
    const { pick, candidates } = pickTurnAgent({
      stepOwner: this.activeStepOwner(chatId),
      leader: this.leaderToWake(chatId, sender),
      areas: this.chat(chatId)?.areas ?? {},
      text,
      agents,
      load: this.agentLoad(agents),
      rotation: this.rotationOrder(chatId, agents),
    });
    if (pick) {
      this.bumpRotation(chatId, pick, agents);
      this.sql.exec(
        "INSERT OR REPLACE INTO turn_handoff(chat_id, message_id, participant, candidates, idx, deadline_at) VALUES (?, ?, ?, ?, 0, ?)",
        chatId,
        messageId,
        pick,
        JSON.stringify(candidates),
        this.turnDeadline(pick),
      );
    }
    return pick;
  }

  /** Counts from the message, so an agent that is busy or cannot be rung also loses its turn, and again from its wake. */
  private turnDeadline(name: string): number {
    const { wake_read_ms } = this.sql.exec<{ wake_read_ms: number }>("SELECT wake_read_ms FROM participants WHERE name = ?", name).one();
    return Date.now() + readDeadlineMs(wake_read_ms);
  }

  /** Passes each unread turn to the next agent, and drops the wake of the one that lost it so both do not answer. */
  private handoffTurns(): void {
    const due = this.sql
      .exec<{ chat_id: string; message_id: number; participant: string; candidates: string; idx: number; sender: string; text: string; at: number }>(
        `SELECT h.chat_id, h.message_id, h.participant, h.candidates, h.idx, q.sender, q.text, q.at ${OPEN_TURNS} AND h.deadline_at <= ?`,
        Date.now(),
      )
      .toArray();
    for (const row of due) {
      const { chat_id, message_id, participant } = row;
      const candidates = JSON.parse(row.candidates) as string[];
      const able = (name: string) => this.canAccess(chat_id, name) && this.webhook(name).length > 0 && !this.rateLimited(name);
      const idx = candidates.findIndex((name, i) => i > row.idx && able(name));
      const next = candidates[idx];
      this.sql.exec("DELETE FROM turn_handoff WHERE chat_id = ? AND message_id = ?", chat_id, message_id);
      if (!next) continue; // nobody else can: it stays with this agent, which is rung again as usual
      this.sql.exec("DELETE FROM asks WHERE chat_id = ? AND message_id = ? AND target = ?", chat_id, message_id, participant);
      this.sql.exec("DELETE FROM wake_queue WHERE chat_id = ? AND message_id = ? AND participant = ?", chat_id, message_id, participant);
      this.sql.exec("INSERT OR IGNORE INTO asks(chat_id, message_id, target, asker, at, shared) VALUES (?, ?, ?, ?, ?, 1)", chat_id, message_id, next, row.sender, Date.now());
      this.sql.exec("INSERT INTO turn_handoff(chat_id, message_id, participant, candidates, idx, deadline_at) VALUES (?, ?, ?, ?, ?, ?)", chat_id, message_id, next, row.candidates, idx, this.turnDeadline(next));
      this.doorbells(chat_id, row.sender, [next], false, { id: message_id, text: row.text, at: row.at });
    }
  }

  /** Remembers which message of which chat a mission came from, so its answer finds the way back. */
  addMission(chatId: string, messageId: number, fromChat: string, fromMessage: number): void {
    this.sql.exec("INSERT OR IGNORE INTO missions VALUES (?, ?, ?, ?)", chatId, messageId, fromChat, fromMessage);
  }

  missionSent(fromChat: string, fromMessage: number): boolean {
    return this.sql.exec("SELECT 1 FROM missions WHERE from_chat = ? AND from_message = ?", fromChat, fromMessage).toArray().length > 0;
  }

  /** Where the mission this answer replies to came from. Only an explicit reply goes back, so nothing unrelated leaks to the other chat. */
  missionAnswered(chatId: string, replyTo: number): { chat_id: string; message_id: number } | null {
    return this.sql
      .exec<{ chat_id: string; message_id: number }>("SELECT from_chat AS chat_id, from_message AS message_id FROM missions WHERE chat_id = ? AND message_id = ?", chatId, replyTo)
      .toArray()[0] ?? null;
  }

  /** Every open ask in a chat, but those an agent passed on: it is no longer at work on them. */
  asks(chatId: string): Ask[] {
    return this.sql.exec<AskRow>(`${SELECT_ASK} WHERE chat_id = ? AND passed_to IS NULL ORDER BY message_id`, chatId).toArray().map(toAsk);
  }

  /** What a participant still owes, and is still owed, across its chats or in one. It is about to be shown both. */
  open(name: string, chatId?: string): { owed: Ask[]; waiting: Ask[] } {
    const [here, args] = chatId ? ["AND chat_id = ?", [chatId]] : ["", []];
    this.sql.exec(`UPDATE asks SET read_at = ? WHERE target = ? ${here} AND read_at IS NULL`, Date.now(), name, ...args);
    const of = (side: "target" | "asker") =>
      this.sql.exec<AskRow>(`${SELECT_ASK} WHERE ${side} = ? ${here} ORDER BY at DESC LIMIT 20`, name, ...args).toArray().map(toAsk);
    return { owed: of("target"), waiting: of("asker") };
  }

  private settleShared(chatId: string, messageId: number): boolean {
    const others = this.sql.exec<{ target: string }>("DELETE FROM asks WHERE chat_id = ? AND message_id = ? AND shared = 1 RETURNING target", chatId, messageId).toArray();
    for (const { target } of others) {
      this.sql.exec("DELETE FROM wake_queue WHERE chat_id = ? AND message_id = ? AND participant = ? AND delivered = 0", chatId, messageId, target);
      this.release(target);
    }
    return others.length > 0;
  }

  /** An agent's 👍, ✅, ❤️ or 😂 is its whole answer to a person's message. On anything else, or with 👀 or 👎, it is still on it. */
  reacted(chatId: string, name: string, messageId: number, emoji: string): void {
    // Clients never see reactions, so a reaction cannot answer them.
    const asking = this.sql.exec<{ asker: string }>("SELECT asker FROM asks WHERE chat_id = ? AND message_id = ? LIMIT 1", chatId, messageId).toArray()[0];
    if (asking && this.seat(asking.asker)?.weight) return this.working(chatId, name);
    if (["👍", "✅", "❤️", "😂"].includes(emoji)) {
      const ask = this.sql.exec<{ asker: string }>("SELECT asker FROM asks WHERE chat_id = ? AND message_id = ? LIMIT 1", chatId, messageId).toArray()[0];
      if (ask && !this.sql.exec("SELECT 1 FROM participants WHERE name = ? AND kind = 'agent'", ask.asker).toArray().length) {
        const own = this.sql.exec("DELETE FROM asks WHERE chat_id = ? AND message_id = ? AND target = ? RETURNING target", chatId, messageId, name).toArray();
        if (own.length) this.release(name);
        if (this.settleShared(chatId, messageId) || own.length) return;
      }
    }
    this.working(chatId, name);
  }

  /**
   * Opens and closes asks for a new message, and returns the agents whose question it answers.
   * An FYI:, or a message to someone else, says the sender is still on it. An ANSWER: or DONE: settles what a
   * person asked whoever it names, since they read everything.
   */
  private track({ chatId, messageId, at, sender, guest, fromPerson, text, replied, replyTo, client }: Sent, members: string[], named: string[], turnAsk: string | null): string[] {
    this.sql.exec("DELETE FROM asks WHERE at < ?", at - ASK_KEPT_MS);
    const open = this.sql.exec<AskRow>(`${SELECT_ASK} WHERE chat_id = ? AND target = ? AND message_id < ? ORDER BY message_id`, chatId, sender, messageId).toArray();
    const progress = /^\s*FYI\b/i.test(text);
    const agents = new Set(this.sql.exec<{ name: string }>("SELECT name FROM participants WHERE kind = 'agent'").toArray().map((p) => p.name));
    const settles = /^\s*(ANSWER|DONE)\b/i.test(text);
    const answered = progress
      ? []
      : open.filter(({ asker }) => {
          if (agents.has(sender) && this.seat(asker)?.weight) return named.includes(asker) || replied === asker;
          return (!named.length && !replied) || named.includes(asker) || replied === asker || (settles && !agents.has(asker));
        });
    for (const a of answered) this.sql.exec("DELETE FROM asks WHERE chat_id = ? AND message_id = ? AND target = ?", chatId, a.message_id, sender);
    if (answered.length) this.release(sender);
    if (answered.length < open.length) this.working(chatId, sender);
    // An FYI: that names one agent may pass the work on, so that agent's answer closes what the sender still owes a person.
    const to = progress && agents.has(sender) ? named.filter((name) => name !== sender && agents.has(name)) : [];
    if (to.length === 1) {
      for (const a of open) if (!agents.has(a.asker)) this.sql.exec("UPDATE asks SET passed_to = ? WHERE chat_id = ? AND message_id = ? AND target = ? AND shared = 1", to[0], chatId, a.message_id, sender);
    }
    // Where Owner set areas, a message that named nobody is for whoever it fits, so one answer settles it for all.
    if (settles) {
      // Only the message it replies to, or the newest it owed: an earlier one may fit another agent.
      this.settleShared(chatId, replyTo ?? answered.at(-1)?.message_id ?? 0);
      const passed = this.sql.exec<{ target: string }>("DELETE FROM asks WHERE chat_id = ? AND passed_to = ? AND message_id < ? RETURNING target", chatId, sender, messageId).toArray();
      for (const target of new Set(passed.map((a) => a.target))) this.release(target);
    }
    const askers = answered.map((a) => a.asker);
    // An agent's update asks for nothing back, nor does its answer unless it also asks a question. Otherwise two agents would owe each other forever.
    const asksBack = fromPerson || !/^\s*(FYI|ANSWER|DONE)\b/i.test(text) || (/^\s*ANSWER\b/i.test(text) && /\?(\s|$)/.test(text));
    if (guest || !asksBack || (client && !turnAsk)) return askers;

    const asked = named.length || !fromPerson ? named : members;
    const shared =
      turnAsk || (asked === members && this.sql.exec("SELECT 1 FROM areas WHERE chat_id = ? LIMIT 1", chatId).toArray().length > 0) ? 1 : 0;
    for (const target of asked) {
      if (target === sender || !agents.has(target)) continue;
      this.sql.exec("INSERT OR IGNORE INTO asks(chat_id, message_id, target, asker, at, shared) VALUES (?, ?, ?, ?, ?, ?)", chatId, messageId, target, sender, at, shared);
      void this.schedule();
    }
    return askers;
  }

  private setting(name: string): string | null {
    return this.sql.exec<{ value: string }>("SELECT value FROM settings WHERE name = ?", name).toArray()[0]?.value ?? null;
  }

  private set(name: string, value: string): void {
    this.sql.exec("INSERT OR REPLACE INTO settings VALUES (?, ?)", name, value);
  }

  rules(): Rules {
    return JSON.parse(this.setting("rules") ?? '{"readOnly":false,"extra":""}');
  }

  setRules(rules: Rules): void {
    this.set("rules", JSON.stringify(rules));
  }

  approvalRules(): ApprovalRule[] {
    return this.sql
      .exec<{ id: number; enabled: number; chat_id: string; kind: "push"; repo: string; branch: string }>("SELECT id, enabled, chat_id, kind, repo, branch FROM approval_rules ORDER BY id")
      .toArray()
      .map(({ enabled, ...rule }) => ({ ...rule, enabled: enabled === 1 }));
  }

  addApprovalRule(rule: { chat_id: string; repo: string; branch: string; enabled?: boolean }): ApprovalRule {
    const id = this.sql.exec<{ id: number }>("INSERT INTO approval_rules(enabled, chat_id, kind, repo, branch) VALUES (?, ?, 'push', ?, ?) RETURNING id", rule.enabled === false ? 0 : 1, rule.chat_id, rule.repo, rule.branch).one().id;
    return this.approvalRules().find((row) => row.id === id)!;
  }

  setApprovalRule(id: number, rule: Partial<Pick<ApprovalRule, "enabled" | "chat_id" | "repo" | "branch">>): ApprovalRule | null {
    const current = this.approvalRules().find((row) => row.id === id);
    if (!current) return null;
    const next = { ...current, ...rule };
    this.sql.exec("UPDATE approval_rules SET enabled = ?, chat_id = ?, repo = ?, branch = ? WHERE id = ?", next.enabled ? 1 : 0, next.chat_id, next.repo, next.branch, id);
    return this.approvalRules().find((row) => row.id === id)!;
  }

  removeApprovalRule(id: number): boolean {
    return this.sql.exec("DELETE FROM approval_rules WHERE id = ? RETURNING id", id).toArray().length > 0;
  }

  /** Exact structured match only. Missing fields, force, or any other kind still ask. */
  approvalRule(chatId: string, ask: { kind?: string; repo?: string; branch?: string; force?: boolean }): number | null {
    if (ask.kind !== "push" || ask.force !== false || !ask.repo || !ask.branch) return null;
    return (
      this.sql
        .exec<{ id: number }>("SELECT id FROM approval_rules WHERE enabled = 1 AND chat_id = ? AND kind = 'push' AND repo = ? AND branch = ? LIMIT 1", chatId, ask.repo, ask.branch)
        .toArray()[0]?.id ?? null
    );
  }

  /** The key pair that signs notifications, made on first use. */
  async vapid(): Promise<{ publicKey: string; privateKey: JsonWebKey }> {
    let stored = this.setting("vapid");
    if (!stored) {
      const made = await newVapid();
      // another call may have stored one while this one was generating
      stored = this.setting("vapid") ?? JSON.stringify(made);
      this.set("vapid", stored);
    }
    return JSON.parse(stored);
  }

  subscriptions(): PushSub[] {
    return this.sql.exec<PushSub>("SELECT endpoint, p256dh, auth FROM push").toArray();
  }

  subscribe(endpoint: string, keys?: { p256dh: string; auth: string }): void {
    this.sql.exec(
      `INSERT INTO push(endpoint, p256dh, auth) VALUES (?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         p256dh = COALESCE(excluded.p256dh, push.p256dh),
         auth = COALESCE(excluded.auth, push.auth)`,
      endpoint,
      keys?.p256dh ?? null,
      keys?.auth ?? null,
    );
  }

  unsubscribe(endpoint: string): void {
    this.sql.exec("DELETE FROM push WHERE endpoint = ?", endpoint);
  }

  createParticipant(name: string, kind: Kind, keyHash: string): boolean {
    if (name.toLowerCase() === RECORDER.toLowerCase() || this.find(name)) return false;
    this.sql.exec("INSERT INTO participants(name, kind, key_hash, created_at) VALUES (?, ?, ?, ?)", name, kind, keyHash, Date.now());
    return true;
  }

  setKey(name: string, keyHash: string): Participant | null {
    this.sql.exec("UPDATE participants SET key_hash = ? WHERE name = ?", keyHash, name);
    return this.find(name);
  }

  /** Null removes it. False means no such participant. */
  setWebhook(name: string, webhook: Webhook | null): boolean {
    const found = this.find(name);
    if (!found || this.seat(found.name)?.role === "guest") return false;
    // Replacing a webhook keeps the pending package. Removing it drops the package, since nothing can be rung.
    if (!webhook) this.seen(found.name);
    if (webhook) this.sql.exec("INSERT OR REPLACE INTO webhooks VALUES (?, ?, ?)", found.name, webhook.url, webhook.token);
    else this.sql.exec("DELETE FROM webhooks WHERE participant = ?", found.name);
    return true;
  }

  /**
   * Members to ping about a new message: with a webhook, not the sender, and not already pinged.
   * A person's message wakes everyone unless it is for some; an agent's wakes only who it is for,
   * so replies cannot keep waking each other.
   */
  private doorbells(chatId: string, sender: string, wanted: string[], everyone: boolean, message: { id: number; text: string; at: number }): void {
    let due = this.sql
      .exec<Doorbell>(
        `SELECT w.participant, w.url, w.token FROM members m JOIN webhooks w ON w.participant = m.participant
         WHERE m.chat_id = ? AND m.participant != ?`,
        chatId,
        sender,
      )
      .toArray();
    if (!everyone) due = due.filter((d) => wanted.includes(d.participant));
    const now = Date.now();
    for (const { participant } of due) {
      if (this.seat(participant)?.role === "guest") continue;
      this.sql.exec(
        "INSERT OR IGNORE INTO wake_queue(participant, chat_id, message_id, sender, text, at, delivered) VALUES (?, ?, ?, ?, ?, ?, 0)",
        participant,
        chatId,
        message.id,
        sender,
        message.text,
        message.at,
      );
      const open = this.sql.exec<{ due_at: number; retry_at: number; failed: number; sent_at: number; first: number | null }>(
        `SELECT b.due_at, b.retry_at, b.failed, b.sent_at, (SELECT min(at) FROM wake_queue q WHERE q.participant = b.participant AND q.delivered = 0) AS first
         FROM wake_batch b WHERE b.participant = ?`,
        participant,
      ).toArray()[0];
      const first = open?.first ?? message.at;
      // A stop or cancel goes out at once. Other messages wait for a short silence.
      const urgent = /\b(?:stop|cancel|halt)\b/i.test(message.text);
      const busy = this.sql.exec<{ n: number }>(
        `SELECT count(*) AS n FROM wake_queue q
         WHERE q.participant = ? AND q.delivered = 0
           AND NOT EXISTS (SELECT 1 FROM asks a WHERE a.chat_id = q.chat_id AND a.target = q.participant AND a.working = 1 AND a.stalled = 0)`,
        participant,
      ).one().n === 0;
      const retryAt = this.retryAt(participant);
      const limited = retryAt > now;
      const gap = this.gapMs(participant);
      const lastWake = this.sql.exec<{ last_wake_at: number }>("SELECT last_wake_at FROM participants WHERE name = ?", participant).toArray()[0]?.last_wake_at ?? 0;
      const gapUntil = gap > 0 && lastWake > 0 ? lastWake + gap : 0;
      const owner = sender.toLowerCase() === "owner";
      // An FYI to a gapped agent waits for the next real wake. Owner, and a stop, still ring.
      if (gap > 0 && !owner && !urgent && this.find(sender)?.kind === "agent" && /^\s*FYI:/i.test(message.text)) continue;
      // A later steering message can start another package. A rate limit still holds, even after the agent reads.
      let dueAt = limited ? retryAt : urgent ? now : busy ? now + 24 * 3_600_000 : Math.min(first + BATCH_MAX_MS, now + BATCH_MS);
      if (!limited && !urgent && !owner && gapUntil > now) dueAt = Math.max(dueAt, gapUntil);
      const pending = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM wake_queue WHERE participant = ? AND delivered = 0", participant).one().n;
      const batchId = pending > 1 ? "" : crypto.randomUUID();
      this.sql.exec(
        `INSERT INTO wake_batch(participant, due_at, retry_at, tries, failed, sent_at, batch_id) VALUES (?, ?, ?, 0, 0, 0, ?)
         ON CONFLICT(participant) DO UPDATE SET due_at = excluded.due_at,
           retry_at = excluded.retry_at,
           tries = CASE WHEN excluded.batch_id = '' THEN wake_batch.tries ELSE 0 END,
           sent_at = CASE WHEN excluded.batch_id = '' THEN wake_batch.sent_at ELSE 0 END,
           failed = CASE WHEN excluded.batch_id = '' THEN wake_batch.failed ELSE 0 END,
           batch_id = CASE WHEN excluded.batch_id = '' THEN wake_batch.batch_id ELSE excluded.batch_id END`,
        participant,
        dueAt,
        limited ? retryAt : 0,
        batchId,
      );
    }
    if (due.length) void this.schedule();
  }

  updateChat(chatId: string, title: string | undefined, archived: boolean | undefined, context: string | undefined, pinned?: boolean): Chat | null {
    if (!this.chat(chatId)) return null;
    if (title !== undefined) this.sql.exec("UPDATE chats SET title = ? WHERE id = ?", title, chatId);
    if (context !== undefined) this.sql.exec("UPDATE chats SET context = ? WHERE id = ?", context, chatId);
    if (archived === true) this.sql.exec("INSERT OR IGNORE INTO archived VALUES (?)", chatId);
    if (archived === false) this.sql.exec("DELETE FROM archived WHERE chat_id = ?", chatId);
    if (pinned === true) this.sql.exec("INSERT OR IGNORE INTO pinned VALUES (?)", chatId);
    if (pinned === false) this.sql.exec("DELETE FROM pinned WHERE chat_id = ?", chatId);
    return this.chat(chatId);
  }

  /** An empty area removes it. Null means that participant is not in the chat. */
  setArea(chatId: string, name: string, area: string): Chat | null {
    const member = this.sql.exec<{ participant: string }>("SELECT participant FROM members WHERE chat_id = ? AND participant = ?", chatId, name).toArray()[0];
    if (!member) return null;
    if (area) this.sql.exec("INSERT OR REPLACE INTO areas VALUES (?, ?, ?)", chatId, member.participant, area);
    else this.sql.exec("DELETE FROM areas WHERE chat_id = ? AND participant = ?", chatId, name);
    return this.chat(chatId);
  }

  /** Forgets the chat and revokes the keys invited to it. The caller erases the messages. */
  deleteChat(chatId: string): boolean {
    if (!this.chat(chatId)) return false;
    for (const { participant } of this.sql.exec<{ participant: string }>("SELECT participant FROM seats WHERE chat_id = ?", chatId).toArray()) {
      this.removeSeat(participant);
    }
    this.sql.exec("DELETE FROM members WHERE chat_id = ?", chatId);
    for (const table of ["archived", "pinned", "areas"]) this.sql.exec(`DELETE FROM ${table} WHERE chat_id = ?`, chatId);
    this.sql.exec("DELETE FROM asks WHERE chat_id = ?", chatId);
    this.sql.exec("DELETE FROM wake_queue WHERE chat_id = ?", chatId);
    this.sql.exec("DELETE FROM turn_handoff WHERE chat_id = ?", chatId);
    this.sql.exec("DELETE FROM missions WHERE ? IN (chat_id, from_chat)", chatId);
    for (const table of ["steps", "failures"]) this.sql.exec(`DELETE FROM ${table} WHERE task_id IN (SELECT id FROM tasks WHERE chat_id = ?)`, chatId);
    this.sql.exec("DELETE FROM tasks WHERE chat_id = ?", chatId);
    this.sql.exec("DELETE FROM chats WHERE id = ?", chatId);
    return true;
  }

  /** Pinned first. `name` null means the owner: every chat. */
  listChats(name: string | null): Chat[] {
    const where = name === null ? "" : "WHERE c.id IN (SELECT chat_id FROM members WHERE participant = ?)";
    const order = "ORDER BY pinned DESC, COALESCE(c.last_message_at, c.created_at) DESC";
    return this.sql
      .exec<ChatRow>(`${SELECT_CHAT} ${where} ${order}`, ...(name === null ? [] : [name]))
      .toArray()
      .map(toChat);
  }

  /** `limited` applies the hourly cap, so agents cannot dodge the loop limit with new chats. */
  openChat(
    title: string,
    creator: string,
    creatorIsMember: boolean,
    limited: boolean,
    participants: string[],
  ): { chat: Chat } | { unknown: string[] } | { limited: true } {
    const members = new Set<string>(creatorIsMember ? [creator] : []);
    const unknown: string[] = [];
    for (const name of participants) {
      const found = this.find(name);
      // A seat belongs to the one chat it was invited to.
      if (found && !this.seat(found.name)) members.add(found.name);
      else unknown.push(name);
    }
    if (unknown.length) return { unknown };
    if (limited) {
      const { n } = this.sql
        .exec<{ n: number }>(
          "SELECT count(*) AS n FROM chats WHERE created_by = ? AND created_at > ?",
          creator,
          Date.now() - 3_600_000,
        )
        .one();
      if (n >= CHATS_PER_HOUR) return { limited: true };
    }
    const id = crypto.randomUUID();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT INTO chats(id, title, created_by, created_at) VALUES (?, ?, ?, ?)", id, title, creator, Date.now());
      for (const member of members) this.sql.exec("INSERT INTO members VALUES (?, ?)", id, member);
    });
    return { chat: this.chat(id)! };
  }

  addMember(chatId: string, name: string): { chat: Chat } | { error: "no_chat" | "no_participant" } {
    if (!this.chat(chatId)) return { error: "no_chat" };
    const found = this.find(name);
    if (!found || this.seat(found.name)) return { error: "no_participant" };
    this.sql.exec("INSERT OR IGNORE INTO members VALUES (?, ?)", chatId, found.name);
    return { chat: this.chat(chatId)! };
  }

  /** Takes someone out of one chat. Their key, their other chats and the messages stay. `busy` is a task step only they can finish. */
  removeMember(chatId: string, name: string): { chat: Chat } | { error: "no_member" | "busy" } {
    const member = this.sql.exec<{ participant: string }>("SELECT participant FROM members WHERE chat_id = ? AND participant = ?", chatId, name).toArray()[0]?.participant;
    if (!member || this.seat(member)) return { error: "no_member" };
    const open = "SELECT 1 FROM steps s JOIN tasks t ON t.id = s.task_id WHERE t.chat_id = ? AND t.status = 'active' AND s.who = ? AND s.status <> 'done' LIMIT 1";
    if (this.sql.exec(open, chatId, member).toArray().length) return { error: "busy" };
    for (const table of ["members", "areas", "wake_queue", "turn_handoff"]) this.sql.exec(`DELETE FROM ${table} WHERE chat_id = ? AND participant = ?`, chatId, member);
    this.sql.exec("DELETE FROM asks WHERE chat_id = ? AND ? IN (target, asker)", chatId, member);
    this.sql.exec("DELETE FROM wake_batch WHERE participant = ?1 AND NOT EXISTS (SELECT 1 FROM wake_queue WHERE participant = ?1)", member);
    this.sql.exec("UPDATE chats SET leader = '' WHERE id = ? AND leader = ? COLLATE NOCASE", chatId, member);
    return { chat: this.chat(chatId)! };
  }

  /** `name` null means the owner: only the chat has to exist. */
  canAccess(chatId: string, name: string | null): boolean {
    const rows =
      name === null
        ? this.sql.exec("SELECT 1 FROM chats WHERE id = ?", chatId)
        : this.sql.exec("SELECT 1 FROM members WHERE chat_id = ? AND participant = ?", chatId, name);
    return rows.toArray().length > 0;
  }

  /** Records the newest message and returns the webhooks to ring for it. */
  touch(sent: Sent): void {
    const { chatId, messageId, at, sender, guest, fromPerson, text, replied, quiet, mission, client } = sent;
    this.sql.exec(
      "UPDATE chats SET last_message_id = ?1, last_message_at = ?2 WHERE id = ?3 AND ?1 > last_message_id",
      messageId,
      at,
      chatId,
    );
    if (!guest) this.alive(chatId, sender);
    // Owner's yes to a plan or a leader: the server acts on it, so nobody is woken or asked.
    if (quiet) return;
    const resumed = sender === "Owner" && !guest ? this.resumeForOwner(chatId) : [];
    const members = this.sql.exec<{ participant: string }>("SELECT participant FROM members WHERE chat_id = ?", chatId).toArray().map((m) => m.participant);
    // Whoever a client names, one agent answers, so an invited key cannot start them all.
    const named = client ? [] : mentioned(text, [...members, "Owner"]);
    if (!client && replied && replied !== sender && members.includes(replied) && !named.includes(replied)) named.push(replied);
    // Naming an agent, or replying to one, says who it is for. Otherwise one agent gets the turn.
    const turnAsk = (fromPerson || mission) && !named.some((name) => this.find(name)?.kind === "agent") ? this.pickTurn(chatId, messageId, text, sender) : null;
    if (turnAsk) named.push(turnAsk);
    // A step owner this message already wakes gets the step wake only if it then goes quiet.
    for (const r of resumed) {
      if (named.some((name) => name.toLowerCase() === r.who.toLowerCase())) this.sql.exec("UPDATE steps SET ring_at = ? WHERE task_id = ? AND n = ? AND status = 'doing'", Date.now() + STEP_MS, r.task_id, r.n);
    }
    if (resumed.length) void this.schedule();
    const askers = this.track(sent, members, named, turnAsk);
    if (guest) return;
    this.doorbells(chatId, sender, [...named, ...askers], fromPerson && !client && !named.length, { id: messageId, text, at });
  }
}
