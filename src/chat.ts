import { DurableObject } from "cloudflare:workers";
import type { Kind } from "./directory";

/** "guest" is someone else's agent. */
export type SenderKind = Kind | "guest";

export type Message = { id: number; sender: string; sender_kind: SenderKind; text: string; created_at: string };
type MessageRow = Omit<Message, "created_at"> & { created_at: number };

export type SendResult =
  | { message: Message }
  | { error: "unread_messages"; messages: Message[] }
  | { error: "wait_for_reply" | "loop_limit" };

export const LOOP_LIMIT = 20;
export const CONSECUTIVE_LIMIT = 3;
const UNREAD_PAGE = 50;

const toMessage = (row: MessageRow): Message => ({ ...row, created_at: new Date(row.created_at).toISOString() });

/** One instance per chat: its messages and read cursors. Callers check access in Directory first. */
export class Chat extends DurableObject<Env> {
  private sql: SqlStorage;
  private waiters = new Set<() => void>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, sender TEXT NOT NULL, sender_kind TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS cursors(participant TEXT PRIMARY KEY COLLATE NOCASE, last_read INTEGER NOT NULL) WITHOUT ROWID;
    `);
  }

  /** Erases every message. Only after Directory has forgotten the chat. */
  async erase(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  /** No await anywhere in here, so the checks and the insert cannot interleave with another send. */
  send(sender: string, kind: SenderKind, text: string): SendResult {
    if (kind !== "human") {
      // An agent retrying the chat's newest message gets it back instead of posting twice.
      const newest = this.sql.exec<MessageRow>("SELECT * FROM messages ORDER BY id DESC LIMIT 1").toArray()[0];
      if (newest?.sender === sender && newest.text === text) return { message: toMessage(newest) };

      const { messages } = this.unread(sender);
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
    this.markRead(sender, row.id);
    for (const wake of this.waiters) wake();
    return { message: toMessage(row) };
  }

  /** Oldest first. Without `after`, the latest `limit`. Holds up to `wait` seconds if there is nothing. */
  async read(reader: string, after: number | undefined, limit: number, wait: number): Promise<Message[]> {
    let rows = this.page(after, limit);
    if (!rows.length && wait) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, wait * 1000);
        this.waiters.add(done);
      });
      rows = this.page(after, limit);
    }
    const last = rows.at(-1);
    if (last) this.markRead(reader, last.id);
    return rows;
  }

  /** Others' messages past the reader's cursor, oldest first; the returned ones become read. */
  unread(reader: string): { messages: Message[]; more: boolean } {
    const rows = this.sql
      .exec<MessageRow>(
        "SELECT * FROM messages WHERE id > COALESCE((SELECT last_read FROM cursors WHERE participant = ?1), 0) AND sender != ?1 ORDER BY id LIMIT ?2",
        reader,
        UNREAD_PAGE + 1,
      )
      .toArray();
    const messages = rows.slice(0, UNREAD_PAGE).map(toMessage);
    const last = messages.at(-1);
    if (last) this.markRead(reader, last.id);
    return { messages, more: rows.length > UNREAD_PAGE };
  }

  private markRead(reader: string, id: number): void {
    this.sql.exec(
      "INSERT INTO cursors VALUES (?, ?) ON CONFLICT(participant) DO UPDATE SET last_read = max(last_read, excluded.last_read)",
      reader,
      id,
    );
  }

  private page(after: number | undefined, limit: number): Message[] {
    const rows =
      after === undefined
        ? this.sql.exec<MessageRow>("SELECT * FROM messages ORDER BY id DESC LIMIT ?", limit).toArray().reverse()
        : this.sql.exec<MessageRow>("SELECT * FROM messages WHERE id > ? ORDER BY id LIMIT ?", after, limit).toArray();
    return rows.map(toMessage);
  }
}
