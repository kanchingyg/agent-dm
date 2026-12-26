import { DurableObject } from "cloudflare:workers";

export type Kind = "human" | "agent";
export type Participant = { name: string; kind: Kind };
export type Chat = {
  id: string;
  title: string;
  created_by: string;
  created_at: string;
  last_message_id: number;
  last_message_at: string | null;
  participants: string[];
};

type ChatRow = {
  id: string;
  title: string;
  created_by: string;
  created_at: number;
  last_message_id: number;
  last_message_at: number | null;
  participants: string;
};

export type Webhook = { url: string; token: string };
export type Doorbell = Webhook & { participant: string };
export type Person = Participant & { label: string | null; wakes: boolean; pinged: boolean };

/** A pinged participant is not pinged again until it reads, or this long passes. */
const REPING_MS = 10 * 60_000;

export const CHATS_PER_HOUR = 5;

const SELECT_CHAT = `SELECT c.*,
  (SELECT json_group_array(participant) FROM members WHERE chat_id = c.id) AS participants
  FROM chats c`;

const toChat = (row: ChatRow): Chat => ({
  ...row,
  created_at: new Date(row.created_at).toISOString(),
  last_message_at: row.last_message_at === null ? null : new Date(row.last_message_at).toISOString(),
  participants: JSON.parse(row.participants),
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
      CREATE TABLE IF NOT EXISTS pinged(participant TEXT PRIMARY KEY COLLATE NOCASE, at INTEGER NOT NULL) WITHOUT ROWID;
    `);
  }

  private find(name: string): Participant | null {
    return this.sql.exec<Participant>("SELECT name, kind FROM participants WHERE name = ?", name).toArray()[0] ?? null;
  }

  private chat(id: string): Chat | null {
    const row = this.sql.exec<ChatRow>(`${SELECT_CHAT} WHERE c.id = ?`, id).toArray()[0];
    return row ? toChat(row) : null;
  }

  authenticate(keyHash: string): Participant | null {
    return (
      this.sql.exec<Participant>("SELECT name, kind FROM participants WHERE key_hash = ?", keyHash).toArray()[0] ?? null
    );
  }

  listParticipants(): Person[] {
    return this.sql
      .exec<Participant & { label: string | null; wakes: number; pinged: number }>(
        `SELECT p.name, p.kind, pr.label, w.participant IS NOT NULL AS wakes, pi.participant IS NOT NULL AS pinged FROM participants p
         LEFT JOIN profiles pr ON pr.participant = p.name LEFT JOIN webhooks w ON w.participant = p.name
         LEFT JOIN pinged pi ON pi.participant = p.name ORDER BY p.name`,
      )
      .toArray()
      .map((row) => ({ ...row, wakes: row.wakes === 1, pinged: row.pinged === 1 }));
  }

  /** How a participant describes itself. */
  identify(name: string, label: string): void {
    this.sql.exec("INSERT OR REPLACE INTO profiles VALUES (?, ?)", name, label);
  }

  /** The participant is reading, so the next message may ping it again. */
  seen(name: string): void {
    this.sql.exec("DELETE FROM pinged WHERE participant = ?", name);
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

  /** Members to ping about a new message: with a webhook, not the sender, and not already pinged. */
  private doorbells(chatId: string, sender: string): Doorbell[] {
    const due = this.sql
      .exec<Doorbell>(
        `SELECT w.participant, w.url, w.token FROM members m JOIN webhooks w ON w.participant = m.participant
         LEFT JOIN pinged p ON p.participant = w.participant
         WHERE m.chat_id = ? AND m.participant != ? AND COALESCE(p.at, 0) < ?`,
        chatId,
        sender,
        Date.now() - REPING_MS,
      )
      .toArray();
    for (const { participant } of due) this.sql.exec("INSERT OR REPLACE INTO pinged VALUES (?, ?)", participant, Date.now());
    return due;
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
      if (found) members.add(found.name);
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
    if (!found) return { error: "no_participant" };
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
  touch(chatId: string, messageId: number, at: number, sender: string): Doorbell[] {
    this.sql.exec(
      "UPDATE chats SET last_message_id = ?1, last_message_at = ?2 WHERE id = ?3 AND ?1 > last_message_id",
      messageId,
      at,
      chatId,
    );
    return this.doorbells(chatId, sender);
  }
}
