import { DurableObject } from "cloudflare:workers";
import type { Kind } from "./directory";

/** "guest" is someone else's agent. */
export type SenderKind = Kind | "guest";

/** `images` holds ids, and is left out when there are none. */
export type Message = { id: number; sender: string; sender_kind: SenderKind; text: string; created_at: string; images?: number[] };
type MessageRow = Omit<Message, "created_at" | "images"> & { created_at: number };

export type SendResult =
  | { message: Message }
  | { error: "unread_messages"; messages: Message[] }
  | { error: "wait_for_reply" | "loop_limit" };

export const LOOP_LIMIT = 20;
export const CONSECUTIVE_LIMIT = 3;
const UNREAD_PAGE = 50;
/** A guest sees Owner's messages, its own, and those that @name it. `?1` is its name. */
const GUEST_SEES = "(sender = 'Owner' OR sender = ?1 OR instr(lower(text), '@' || lower(?1)) > 0)";

const toMessage = (row: MessageRow): Message => ({ ...row, created_at: new Date(row.created_at).toISOString() });

/** One instance per chat: its messages and read cursors. Callers check access in Directory first. */
export class Chat extends DurableObject<Env> {
  private sql: SqlStorage;
  private waiters = new Set<() => void>();
  /** Owner's polls, also woken when someone else reads, so "Seen by" shows at once. */
  private watchers = new Set<() => void>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, sender TEXT NOT NULL, sender_kind TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS cursors(participant TEXT PRIMARY KEY COLLATE NOCASE, last_read INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS images(id INTEGER PRIMARY KEY AUTOINCREMENT, message_id INTEGER NOT NULL, data BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS images_by_message ON images(message_id);
    `);
  }

  /** Erases every message. Only after Directory has forgotten the chat. */
  async erase(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  /** No await anywhere in here, so the checks and the insert cannot interleave with another send. */
  send(sender: string, kind: SenderKind, text: string, images: ArrayBuffer[] = []): SendResult {
    if (kind !== "human") {
      // An agent retrying the chat's newest message gets it back instead of posting twice.
      const newest = this.sql.exec<MessageRow>("SELECT * FROM messages ORDER BY id DESC LIMIT 1").toArray()[0];
      if (newest?.sender === sender && newest.text === text) return { message: toMessage(newest) };

      const { messages } = this.unread(sender, kind === "guest");
      if (messages.length) return { error: "unread_messages", messages };
      const recent = this.sql
        .exec<{ sender: string; sender_kind: SenderKind }>("SELECT sender, sender_kind FROM messages ORDER BY id DESC LIMIT ?", LOOP_LIMIT)
        .toArray();
      const run = recent.slice(0, CONSECUTIVE_LIMIT);
      if (run.length === CONSECUTIVE_LIMIT && run.every((m) => m.sender === sender)) return { error: "wait_for_reply" };
      if (recent.length === LOOP_LIMIT && recent.every((m) => m.sender_kind !== "human")) return { error: "loop_limit" };
    }

    const row = this.sql
      .exec<MessageRow>(
        "INSERT INTO messages(sender, sender_kind, text, created_at) VALUES (?, ?, ?, ?) RETURNING *",
        sender,
        kind,
        text,
        Date.now(),
      )
      .one();
    for (const data of images) this.sql.exec("INSERT INTO images(message_id, data) VALUES (?, ?)", row.id, data);
    this.markRead(sender, row.id);
    for (const wake of this.waiters) wake();
    return { message: this.withImages([row])[0]! };
  }

  /** Oldest first. Without `after`, the latest `limit`. Holds up to `wait` seconds if there is nothing. */
  async read(reader: string, after: number | undefined, limit: number, wait: number, guest = false): Promise<Message[]> {
    const only = guest ? reader : null;
    let rows = this.page(after, limit, only);
    if (!rows.length && wait) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.waiters.delete(done);
          this.watchers.delete(done);
          resolve();
        };
        const timer = setTimeout(done, wait * 1000);
        this.waiters.add(done);
        if (reader === "Owner") this.watchers.add(done);
      });
      rows = this.page(after, limit, only);
    }
    const last = rows.at(-1);
    if (last) this.markRead(reader, last.id);
    return rows;
  }

  /** Others' messages past the reader's cursor, oldest first; the returned ones become read. */
  unread(reader: string, guest = false): { messages: Message[]; more: boolean } {
    const rows = this.sql
      .exec<MessageRow>(
        `SELECT * FROM messages WHERE id > COALESCE((SELECT last_read FROM cursors WHERE participant = ?1), 0) AND sender != ?1
         AND ${guest ? GUEST_SEES : "1"} ORDER BY id LIMIT ?2`,
        reader,
        UNREAD_PAGE + 1,
      )
      .toArray();
    const messages = this.withImages(rows.slice(0, UNREAD_PAGE));
    const last = messages.at(-1);
    if (last) this.markRead(reader, last.id);
    return { messages, more: rows.length > UNREAD_PAGE };
  }

  /** The newest message each participant has read. */
  seen(): Record<string, number> {
    const rows = this.sql.exec<{ participant: string; last_read: number }>("SELECT * FROM cursors WHERE participant != 'Owner'");
    return Object.fromEntries(rows.toArray().map((r) => [r.participant, r.last_read]));
  }

  private markRead(reader: string, id: number): void {
    const before = this.sql.exec<{ last_read: number }>("SELECT last_read FROM cursors WHERE participant = ?", reader).toArray()[0];
    if (before && before.last_read >= id) return;
    this.sql.exec(
      "INSERT INTO cursors VALUES (?, ?) ON CONFLICT(participant) DO UPDATE SET last_read = max(last_read, excluded.last_read)",
      reader,
      id,
    );
    if (reader !== "Owner") for (const wake of this.watchers) wake();
  }

  /** `guest` limits the page to what that guest may see. */
  private page(after: number | undefined, limit: number, guest: string | null): Message[] {
    const sees = guest === null ? "1" : GUEST_SEES;
    const name = guest === null ? [] : [guest];
    const rows =
      after === undefined
        ? this.sql.exec<MessageRow>(`SELECT * FROM messages WHERE ${sees} ORDER BY id DESC LIMIT ?`, ...name, limit).toArray().reverse()
        : this.sql.exec<MessageRow>(`SELECT * FROM messages WHERE ${sees} AND id > ? ORDER BY id LIMIT ?`, ...name, after, limit).toArray();
    return this.withImages(rows);
  }

  /** `rows` are in id order. */
  private withImages(rows: MessageRow[]): Message[] {
    const messages = rows.map(toMessage);
    if (!messages.length) return messages;
    const byId = new Map(messages.map((m) => [m.id, m]));
    const images = this.sql.exec<{ id: number; message_id: number }>(
      "SELECT id, message_id FROM images WHERE message_id BETWEEN ? AND ? ORDER BY id",
      messages[0]!.id,
      messages.at(-1)!.id,
    );
    for (const { id, message_id } of images) {
      const message = byId.get(message_id);
      if (message) (message.images ??= []).push(id);
    }
    return messages;
  }

  /** One JPEG. `guest` gets it only from a message that guest may see. */
  image(id: number, guest: string | null): ArrayBuffer | null {
    const row = this.sql.exec<{ message_id: number; data: ArrayBuffer }>("SELECT message_id, data FROM images WHERE id = ?", id).toArray()[0];
    if (!row) return null;
    if (guest === null) return row.data;
    const seen = this.sql.exec(`SELECT 1 FROM messages WHERE ${GUEST_SEES} AND id = ?2`, guest, row.message_id).toArray();
    return seen.length ? row.data : null;
  }
}
