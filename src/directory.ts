import { DurableObject } from "cloudflare:workers";
import { ring } from "./doorbell";
import { mentioned } from "./mentions";
import { newVapid } from "./push";

export type Kind = "human" | "agent";
export type Participant = { name: string; kind: Kind };
/** A key that is not a full participant: one chat only (session, guest), or only recording transcripts. */
export type Seat = { role: "session" | "guest" | "recorder"; chat_id: string };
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
};

export type Webhook = { url: string; token: string };
export type Doorbell = Webhook & { participant: string };
export type Person = Participant & { label: string | null; wakes: boolean; pinged: boolean; seat?: Seat["role"]; silent?: boolean };

/** A pinged participant is not pinged again until it reads, or this long passes. */
const REPING_MS = 10 * 60_000;
/** A ping is confirmed by the participant reading. Unconfirmed, it rings again this often, this many times in all. */
export const RETRY_MS = 3 * 60_000;
const MAX_TRIES = 3;
/** Read but not answered for this long: nudged, this many times, then called stalled. */
export const NUDGE_MS = 5 * 60_000;
const MAX_NUDGES = 2;
/** Every ring for an unread message has failed by now. */
const UNREAD_MS = (MAX_TRIES + 1) * RETRY_MS;
const ALARM_MS = 60_000;
const ASK_KEPT_MS = 7 * 24 * 3_600_000;
/**
 * An answer someone is waiting for. waiting: not read yet. read: read, nothing said.
 * working: it said so with an FYI: message or a reaction. stalled: pinged enough, no answer.
 */
export type Ask = { chat_id: string; message_id: number; asker: string; target: string; state: "waiting" | "read" | "working" | "stalled"; since: string };
type AskRow = Omit<Ask, "state" | "since"> & { at: number; read_at: number | null; working: number; stalled: number };
const toAsk = ({ at, read_at, working, stalled, ...row }: AskRow): Ask => ({
  ...row,
  state: stalled ? "stalled" : working ? "working" : read_at !== null ? "read" : "waiting",
  since: new Date(read_at ?? at).toISOString(),
});
/** A message as Directory needs it. `replied` is whose message it replies to. */
export type Sent = { chatId: string; messageId: number; at: number; sender: string; guest: boolean; fromPerson: boolean; text: string; replied: string | null };
export type Rules = { readOnly: boolean; extra: string };

export const CHATS_PER_HOUR = 5;

const SELECT_CHAT = `SELECT c.*,
  (SELECT json_group_array(participant) FROM members WHERE chat_id = c.id) AS participants,
  EXISTS(SELECT 1 FROM archived WHERE chat_id = c.id) AS archived
  FROM chats c`;

const SELECT_ASK = "SELECT chat_id, message_id, asker, target, at, read_at, working, stalled FROM asks";

const toChat = (row: ChatRow): Chat => ({
  ...row,
  created_at: new Date(row.created_at).toISOString(),
  last_message_at: row.last_message_at === null ? null : new Date(row.last_message_at).toISOString(),
  participants: JSON.parse(row.participants),
  archived: row.archived === 1,
});

/** Single instance: participants, key hashes, chats and membership. */
export class Directory extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS participants(name TEXT PRIMARY KEY COLLATE NOCASE, kind TEXT NOT NULL CHECK(kind IN ('human','agent')), key_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, title TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, last_message_id INTEGER NOT NULL DEFAULT 0, last_message_at INTEGER);
      CREATE TABLE IF NOT EXISTS members(chat_id TEXT NOT NULL, participant TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY(chat_id, participant)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS webhooks(participant TEXT PRIMARY KEY COLLATE NOCASE, url TEXT NOT NULL, token TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS profiles(participant TEXT PRIMARY KEY COLLATE NOCASE, label TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS waking(participant TEXT PRIMARY KEY COLLATE NOCASE, chat_id TEXT NOT NULL, at INTEGER NOT NULL, tries INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS asks(chat_id TEXT NOT NULL, message_id INTEGER NOT NULL, target TEXT NOT NULL COLLATE NOCASE, asker TEXT NOT NULL COLLATE NOCASE, at INTEGER NOT NULL,
        read_at INTEGER, working INTEGER NOT NULL DEFAULT 0, nudges INTEGER NOT NULL DEFAULT 0, nudged_at INTEGER NOT NULL DEFAULT 0, stalled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(chat_id, message_id, target)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS push(endpoint TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS seats(participant TEXT PRIMARY KEY COLLATE NOCASE, chat_id TEXT NOT NULL, role TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS entries(id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, tool TEXT NOT NULL, place TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS entries_session ON entries(session, id);
      CREATE TABLE IF NOT EXISTS archived(chat_id TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    `);
  }

  private find(name: string): Participant | null {
    return this.sql.exec<Participant>("SELECT name, kind FROM participants WHERE name = ?", name).toArray()[0] ?? null;
  }

  private chat(id: string): Chat | null {
    const row = this.sql.exec<ChatRow>(`${SELECT_CHAT} WHERE c.id = ?`, id).toArray()[0];
    return row ? toChat(row) : null;
  }

  private seat(name: string): Seat | null {
    return this.sql.exec<Seat>("SELECT role, chat_id FROM seats WHERE participant = ?", name).toArray()[0] ?? null;
  }

  authenticate(keyHash: string): (Participant & { seat: Seat | null }) | null {
    const found = this.sql.exec<Participant>("SELECT name, kind FROM participants WHERE key_hash = ?", keyHash).toArray()[0];
    return found ? { ...found, seat: this.seat(found.name) } : null;
  }

  listParticipants(): Person[] {
    return this.sql
      .exec<Participant & { label: string | null; wakes: number; pinged: number; silent: number; seat: Seat["role"] | null }>(
        `SELECT p.name, p.kind, pr.label, w.participant IS NOT NULL AS wakes, pi.participant IS NOT NULL AS pinged, s.role AS seat,
           COALESCE(pi.tries >= ${MAX_TRIES} AND pi.at < ${Date.now() - RETRY_MS}, 0) AS silent
         FROM participants p
         LEFT JOIN profiles pr ON pr.participant = p.name LEFT JOIN webhooks w ON w.participant = p.name
         LEFT JOIN waking pi ON pi.participant = p.name LEFT JOIN seats s ON s.participant = p.name ORDER BY p.name`,
      )
      .toArray()
      .map(({ seat, silent, ...row }) => ({ ...row, wakes: row.wakes === 1, pinged: row.pinged === 1, ...(seat && { seat }), ...(silent === 1 && { silent: true }) }));
  }

  /** A new key that works in this chat only. */
  invite(chatId: string, name: string, role: "session" | "guest", keyHash: string): "ok" | "no_chat" | "name_taken" | "has_history" {
    const chat = this.chat(chatId);
    if (!chat) return "no_chat";
    // A guest must not inherit what was said before they were invited.
    if (role === "guest" && chat.last_message_id > 0) return "has_history";
    if (!this.createParticipant(name, "agent", keyHash)) return "name_taken";
    this.sql.exec("INSERT INTO seats VALUES (?, ?, ?)", name, chatId, role);
    this.sql.exec("INSERT INTO members VALUES (?, ?)", chatId, name);
    return "ok";
  }

  /** Creates the write-only transcript key, or replaces it. */
  setRecorder(keyHash: string): boolean {
    if (this.seat(RECORDER)?.role === "recorder") return this.setKey(RECORDER, keyHash) !== null;
    if (!this.createParticipant(RECORDER, "agent", keyHash)) return false;
    this.sql.exec("INSERT INTO seats VALUES (?, '', 'recorder')", RECORDER);
    return true;
  }

  /** Revokes an invited session or the recorder. Its messages stay. */
  removeSeat(name: string): boolean {
    if (!this.seat(name)) return false;
    for (const table of ["seats", "members", "webhooks", "profiles", "waking"]) {
      this.sql.exec(`DELETE FROM ${table} WHERE participant = ?`, name);
    }
    this.sql.exec("DELETE FROM asks WHERE ? IN (target, asker)", name);
    this.sql.exec("DELETE FROM participants WHERE name = ?", name);
    return true;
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
    return this.sql.exec<{ value: string }>("SELECT value FROM settings WHERE name = 'voice_key'").toArray()[0]?.value ?? null;
  }

  setVoiceKey(key: string): void {
    this.sql.exec("INSERT OR REPLACE INTO settings VALUES ('voice_key', ?)", key);
  }

  /** How a participant describes itself. */
  identify(name: string, label: string): void {
    this.sql.exec("INSERT OR REPLACE INTO profiles VALUES (?, ?)", name, label);
  }

  /** The participant is reading, so the next message may ping it again. */
  seen(name: string): void {
    this.sql.exec("DELETE FROM waking WHERE participant = ?", name);
  }

  /** The ping was not accepted: the next message, or the next alarm, tries again. */
  refused(name: string): void {
    this.sql.exec("UPDATE waking SET at = 0 WHERE participant = ?", name);
  }

  private async schedule(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
  }

  async alarm(): Promise<void> {
    await Promise.all([this.ringUnread(), this.nudge(), this.giveUp()]);
    const { n } = this.sql
      .exec<{ n: number }>("SELECT (SELECT count(*) FROM waking WHERE tries < ?) + (SELECT count(*) FROM asks WHERE stalled = 0) AS n", MAX_TRIES)
      .one();
    if (n) await this.schedule();
  }

  /** Rings again whoever was pinged and has not read. */
  private async ringUnread(): Promise<void> {
    const due = this.sql
      .exec<Doorbell & { chat_id: string }>(
        `SELECT k.participant, k.chat_id, w.url, w.token FROM waking k JOIN webhooks w ON w.participant = k.participant
         WHERE k.tries < ? AND k.at <= ?`,
        MAX_TRIES,
        Date.now() - RETRY_MS + 1_000,
      )
      .toArray();
    for (const d of due) {
      this.sql.exec("UPDATE waking SET at = ?, tries = tries + 1 WHERE participant = ?", Date.now(), d.participant);
    }
    await Promise.all(due.map((d) => ring([d], d.chat_id, "message")));
  }

  /** Rings whoever read a message and has not answered it: once each, however many it owes. */
  private async nudge(): Promise<void> {
    const before = Date.now() - NUDGE_MS;
    const late = "stalled = 0 AND read_at <= ?1 AND nudged_at <= ?1 AND nudges < ?2";
    const due = this.sql
      .exec<Doorbell & { chat_id: string }>(
        `SELECT w.participant, w.url, w.token, max(a.chat_id) AS chat_id FROM asks a JOIN webhooks w ON w.participant = a.target WHERE ${late} GROUP BY w.participant`,
        before,
        MAX_NUDGES,
      )
      .toArray();
    for (const { participant } of due) {
      this.sql.exec(`UPDATE asks SET nudges = nudges + 1, nudged_at = ?3 WHERE ${late} AND target = ?4`, before, MAX_NUDGES, Date.now(), participant);
    }
    await Promise.all(due.map((d) => ring([d], d.chat_id, "nudge")));
  }

  /** Marks what will not be answered, and tells the agent that asked, so it is not left waiting. */
  private async giveUp(): Promise<void> {
    const now = Date.now();
    const lost = this.sql
      .exec<{ asker: string; chat_id: string }>(
        `UPDATE asks SET stalled = 1 WHERE stalled = 0 AND (
           (read_at IS NULL AND max(at, nudged_at) <= ?1)
           OR (read_at <= ?2 AND nudged_at <= ?2 AND (nudges >= ?3 OR target NOT IN (SELECT participant FROM webhooks)))
         ) RETURNING asker, chat_id`,
        now - UNREAD_MS,
        now - NUDGE_MS,
        MAX_NUDGES,
      )
      .toArray();
    const askers = new Map(lost.map((l) => [l.asker, l.chat_id]));
    await Promise.all([...askers].map(([asker, chatId]) => ring(this.webhook(asker), chatId, "stalled")));
  }

  private webhook(name: string): Doorbell[] {
    return this.sql.exec<Doorbell>("SELECT * FROM webhooks WHERE participant = ?", name).toArray();
  }

  /** Owner asks again: the count starts over. Returns the webhook to ring. */
  askAgain(chatId: string, name: string): Doorbell[] {
    this.sql.exec("UPDATE asks SET stalled = 0, nudges = 0, nudged_at = ? WHERE chat_id = ? AND target = ?", Date.now(), chatId, name);
    void this.schedule();
    return this.webhook(name);
  }

  /** The participant has now read up to these messages. */
  read(name: string, chats: { id: string; last: number }[]): void {
    if (chats.length) this.seen(name); // a message can arrive, and ring, while the read was waiting for it
    for (const { id, last } of chats) {
      this.sql.exec("UPDATE asks SET read_at = ? WHERE chat_id = ? AND target = ? AND message_id <= ? AND read_at IS NULL", Date.now(), id, name, last);
    }
  }

  /** It says it is on it, which buys it time. */
  working(chatId: string, name: string): void {
    this.sql.exec("UPDATE asks SET working = 1, stalled = 0, nudges = 0, read_at = ? WHERE chat_id = ? AND target = ?", Date.now(), chatId, name);
    void this.schedule();
  }

  /** Every open ask in a chat. */
  asks(chatId: string): Ask[] {
    return this.sql.exec<AskRow>(`${SELECT_ASK} WHERE chat_id = ? ORDER BY message_id`, chatId).toArray().map(toAsk);
  }

  /** What a participant still owes, and is still owed, across its chats. It is about to be shown both. */
  open(name: string): { owed: Ask[]; waiting: Ask[] } {
    this.sql.exec("UPDATE asks SET read_at = ? WHERE target = ? AND read_at IS NULL", Date.now(), name);
    const of = (side: "target" | "asker") =>
      this.sql.exec<AskRow>(`${SELECT_ASK} WHERE ${side} = ? ORDER BY at DESC LIMIT 20`, name).toArray().map(toAsk);
    return { owed: of("target"), waiting: of("asker") };
  }

  /**
   * Opens and closes asks for a new message, and returns the agents whose question it answers.
   * An FYI:, or a message to someone else, says the sender is still on it. An ANSWER: or DONE: settles what a
   * person asked whoever it names, since they read everything.
   */
  private track({ chatId, messageId, at, sender, guest, fromPerson, text, replied }: Sent, members: string[], named: string[]): string[] {
    this.sql.exec("DELETE FROM asks WHERE at < ?", at - ASK_KEPT_MS);
    const open = this.sql.exec<AskRow>(`${SELECT_ASK} WHERE chat_id = ? AND target = ? AND message_id < ?`, chatId, sender, messageId).toArray();
    const progress = /^\s*FYI\b/i.test(text);
    const agents = new Set(this.sql.exec<{ name: string }>("SELECT name FROM participants WHERE kind = 'agent'").toArray().map((p) => p.name));
    const settles = /^\s*(ANSWER|DONE)\b/i.test(text);
    const answered = progress
      ? []
      : open.filter(({ asker }) => (!named.length && !replied) || named.includes(asker) || replied === asker || (settles && !agents.has(asker)));
    for (const a of answered) this.sql.exec("DELETE FROM asks WHERE chat_id = ? AND message_id = ? AND target = ?", chatId, a.message_id, sender);
    if (answered.length < open.length) this.working(chatId, sender);
    const askers = answered.map((a) => a.asker);
    // An agent's update asks for nothing back, nor does its answer unless it also asks a question. Otherwise two agents would owe each other forever.
    const asksBack = fromPerson || !/^\s*(FYI|ANSWER|DONE)\b/i.test(text) || (/^\s*ANSWER\b/i.test(text) && /\?(\s|$)/.test(text));
    if (guest || !asksBack) return askers;

    const asked = named.length || !fromPerson ? named : members;
    for (const target of asked) {
      if (target === sender || !agents.has(target)) continue;
      this.sql.exec("INSERT OR IGNORE INTO asks(chat_id, message_id, target, asker, at) VALUES (?, ?, ?, ?, ?)", chatId, messageId, target, sender, at);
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

  subscriptions(): string[] {
    return this.sql.exec<{ endpoint: string }>("SELECT endpoint FROM push").toArray().map((r) => r.endpoint);
  }

  subscribe(endpoint: string): void {
    this.sql.exec("INSERT OR IGNORE INTO push VALUES (?)", endpoint);
  }

  unsubscribe(endpoint: string): void {
    this.sql.exec("DELETE FROM push WHERE endpoint = ?", endpoint);
  }

  createParticipant(name: string, kind: Kind, keyHash: string): boolean {
    if (this.find(name)) return false;
    this.sql.exec("INSERT INTO participants VALUES (?, ?, ?, ?)", name, kind, keyHash, Date.now());
    return true;
  }

  setKey(name: string, keyHash: string): Participant | null {
    this.sql.exec("UPDATE participants SET key_hash = ? WHERE name = ?", keyHash, name);
    return this.find(name);
  }

  /** Null removes it. False means no such participant. */
  setWebhook(name: string, webhook: Webhook | null): boolean {
    const found = this.find(name);
    if (!found) return false;
    this.seen(found.name);
    if (webhook) this.sql.exec("INSERT OR REPLACE INTO webhooks VALUES (?, ?, ?)", found.name, webhook.url, webhook.token);
    else this.sql.exec("DELETE FROM webhooks WHERE participant = ?", found.name);
    return true;
  }

  /**
   * Members to ping about a new message: with a webhook, not the sender, and not already pinged.
   * A person's message wakes everyone unless it is for some; an agent's wakes only who it is for,
   * so replies cannot keep waking each other.
   */
  private doorbells(chatId: string, sender: string, wanted: string[], everyone: boolean): Doorbell[] {
    let due = this.sql
      .exec<Doorbell>(
        `SELECT w.participant, w.url, w.token FROM members m JOIN webhooks w ON w.participant = m.participant
         LEFT JOIN waking p ON p.participant = w.participant
         WHERE m.chat_id = ? AND m.participant != ? AND COALESCE(p.at, 0) < ?`,
        chatId,
        sender,
        Date.now() - REPING_MS,
      )
      .toArray();
    if (!everyone) due = due.filter((d) => wanted.includes(d.participant));
    for (const { participant } of due) this.sql.exec("INSERT OR REPLACE INTO waking VALUES (?, ?, ?, 1)", participant, chatId, Date.now());
    if (due.length) void this.schedule();
    return due;
  }

  updateChat(chatId: string, title: string | undefined, archived: boolean | undefined): Chat | null {
    if (!this.chat(chatId)) return null;
    if (title !== undefined) this.sql.exec("UPDATE chats SET title = ? WHERE id = ?", title, chatId);
    if (archived === true) this.sql.exec("INSERT OR IGNORE INTO archived VALUES (?)", chatId);
    if (archived === false) this.sql.exec("DELETE FROM archived WHERE chat_id = ?", chatId);
    return this.chat(chatId);
  }

  /** Forgets the chat and revokes the keys invited to it. The caller erases the messages. */
  deleteChat(chatId: string): boolean {
    if (!this.chat(chatId)) return false;
    for (const { participant } of this.sql.exec<{ participant: string }>("SELECT participant FROM seats WHERE chat_id = ?", chatId).toArray()) {
      this.removeSeat(participant);
    }
    this.sql.exec("DELETE FROM members WHERE chat_id = ?", chatId);
    this.sql.exec("DELETE FROM archived WHERE chat_id = ?", chatId);
    this.sql.exec("DELETE FROM asks WHERE chat_id = ?", chatId);
    this.sql.exec("DELETE FROM chats WHERE id = ?", chatId);
    return true;
  }

  /** `name` null means the owner: every chat. */
  listChats(name: string | null): Chat[] {
    const where = name === null ? "" : "WHERE c.id IN (SELECT chat_id FROM members WHERE participant = ?)";
    const order = "ORDER BY COALESCE(c.last_message_at, c.created_at) DESC";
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

  /** `name` null means the owner: only the chat has to exist. */
  canAccess(chatId: string, name: string | null): boolean {
    const rows =
      name === null
        ? this.sql.exec("SELECT 1 FROM chats WHERE id = ?", chatId)
        : this.sql.exec("SELECT 1 FROM members WHERE chat_id = ? AND participant = ?", chatId, name);
    return rows.toArray().length > 0;
  }

  /** Records the newest message and returns the webhooks to ring for it. */
  touch(sent: Sent): Doorbell[] {
    const { chatId, messageId, at, sender, guest, fromPerson, text, replied } = sent;
    this.sql.exec(
      "UPDATE chats SET last_message_id = ?1, last_message_at = ?2 WHERE id = ?3 AND ?1 > last_message_id",
      messageId,
      at,
      chatId,
    );
    const members = this.sql.exec<{ participant: string }>("SELECT participant FROM members WHERE chat_id = ?", chatId).toArray().map((m) => m.participant);
    const named = mentioned(text, [...members, "Owner"]);
    if (replied && replied !== sender && members.includes(replied) && !named.includes(replied)) named.push(replied);
    const askers = this.track(sent, members, named);
    if (guest) return [];
    return this.doorbells(chatId, sender, [...named, ...askers], fromPerson && !named.length);
  }
}
