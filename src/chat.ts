import { DurableObject } from "cloudflare:workers";
import { COMPACT_CHARS, COMPACT_LEASE_MS, COMPACT_MESSAGES, COMPACT_STEP, COMPACT_STEP_CHARS, type Compacting, type Compaction, type CompactDue, KEEP_FULL, QUOTE_MAX, type Section, type SectionInput, type Summary } from "./compact";
import type { Untitled } from "./titles";
import { ALIKE, type Alike, contradicts, CONFLICTS_LISTED, type Entry, type Fact, FACTS_LISTED, type Fixed, FIXED_CHARS, LATE_MAX, rank, sameValue, similarity, TASKS_FULL, topicKey } from "./facts";
import type { Kind } from "./directory";
import type { Task } from "./tasks";
import { mentioned } from "./mentions";
import type { ImageAttach, ImageMime } from "./images";
import { type Hit, HITS_PER_CHAT, snippet } from "./search";

export type MessageImage = { id: number; name: string; mime: ImageMime; size: number; url?: string };

/** "guest" is someone else's agent. "client" is a person Owner invited with a key: it counts as a person, but never as Owner. */
export type SenderKind = Kind | "guest" | "client";
const PEOPLE: SenderKind[] = ["human", "client"];

/** Who reacted with each emoji. */
export type Reactions = Record<string, string[]>;
/** `images` and `files` hold ids. Optional fields are left out when empty. */
export type Message = {
  id: number;
  sender: string;
  sender_kind: SenderKind;
  text: string;
  created_at: string;
  /** Set on what a client writes. */
  trust?: "untrusted";
  reply_to?: number;
  images?: MessageImage[];
  files?: { id: number; name: string }[];
  reactions?: Reactions;
  approval?: Approval;
};
/** What an agent wants Owner to say yes to. `answer` is missing until Owner taps Yes or No. */
export type ApprovalAsk = {
  action: string;
  target: string;
  undo?: string;
  kind?: "push" | "force_push" | "delete" | "spend" | "deploy" | "other" | "task" | "leader";
  repo?: string;
  branch?: string;
  force?: boolean;
  /** Message of an older card this one closes. Not stored: the old card gets `replaced_by`. */
  replaces?: number;
};
export type Approval = Omit<ApprovalAsk, "replaces"> & { answer?: "yes" | "no"; answered_at?: string; expires_at: string; approved_by?: number; replaced_by?: number };
export type Note = { name: string; text: string };
export type FolderFile = { id: number; name: string; version: number; updated_at: string; updated_by: string };
/** A chat image kept in the folder. The bytes stay with its message. */
export type FolderImage = MessageImage & { message_id: number; added_at: string; added_by: string };
export type FolderDoc = FolderFile & { text: string };
type FolderRow = { id: number; name: string; text?: string; version: number; updated_at: number; updated_by: string };
const FOLDER_MAX = 20;
const FOLDER_IMAGES_MAX = 50;
const toFolderFile = (row: FolderRow): FolderFile => ({
  id: row.id,
  name: row.name,
  version: row.version,
  updated_at: new Date(row.updated_at).toISOString(),
  updated_by: row.updated_by,
});
type FactRow = { id: number; kind: Fact["kind"]; claim: string; value: string; topic: string | null; source: string | null; message_id: number | null; by: string; created_at: number; withdrawn: number; replaced_by: number | null };
const FACT = "id, kind, claim, value, topic, source, message_id, by, created_at, withdrawn, replaced_by";
const toFact = ({ topic: _, source, message_id, created_at, withdrawn, replaced_by, ...row }: FactRow): Fact => ({
  ...row,
  status: withdrawn ? "withdrawn" : row.kind === "decision" ? "decided" : source ? "sourced" : "guess",
  ...(source && { source }),
  ...(message_id && { message_id }),
  created_at: new Date(created_at).toISOString(),
  ...(replaced_by && { replaced_by }),
});
const toEntry = ({ id, claim, value, status, source, message_id }: Fact): Entry => ({ id, claim, value, status, ...(source && { source }), ...(message_id && { message_id }) });
type MessageRow = Pick<Message, "id" | "sender" | "sender_kind" | "text"> & { created_at: number; reply_to: number | null; mentions: string | null };
/** What changes after a message is sent: the newest one each participant has read, when it last opened the chat, and reactions and approvals by message. */
export type Marks = { seen: Record<string, number>; seen_at: Record<string, string>; reactions: Record<number, Reactions>; approvals: Record<number, Approval>; compactions: Compaction[]; compacting: Compacting | null };

export type SendResult =
  | { message: Message; replied: string | null; replaced?: number[]; repeated?: true }
  | { error: "unread_messages" | "already_answered"; messages: Message[] }
  | { error: "day_limit" }
  | { error: "wait_for_reply" | "loop_limit" | "no_such_message" | "client_id_reused" };

/** Two sessions of one agent can wake for the same message. A second answer this soon is held once. */
const TWIN_MS = 5 * 60_000;
/** What was held for an agent is not held again for this long. */
const HELD_MS = 24 * 60 * 60_000;
export const LOOP_LIMIT = 20;
export const CONSECUTIVE_LIMIT = 3;
/** An unanswered approval stops counting after this, so an old card cannot start something out of context. */
export const APPROVAL_MS = 24 * 60 * 60_000;
const UNREAD_PAGE = 50;
/** How long a send_message client_id is remembered. */
export const CLIENT_ID_MS = 24 * 60 * 60_000;
/** What a client may send in 24 hours, since each message can start an agent's session. */
export const CLIENT_DAY_LIMIT = 100;
/** Superset of what a guest may see. The exact name check is in `guestSees`, so a page is not cut short by false matches. */
const GUEST_CANDIDATE = "(sender = 'Owner' OR sender = ? OR instr(lower(mentions), lower(?)) > 0)";

/** Owner, the guest, or a name stored when the message was sent: an @name, or a client whose message it answers. A missing list stays hidden. */
function guestSees(sender: string, guest: string, mentions: string | null): boolean {
  if (sender === "Owner" || sender === guest) return true;
  if (!mentions) return false;
  return (JSON.parse(mentions) as string[]).some((name) => name.toLowerCase() === guest.toLowerCase());
}

const toMessage = ({ reply_to, mentions: _, ...row }: MessageRow): Message => ({
  ...row,
  created_at: new Date(row.created_at).toISOString(),
  ...(row.sender_kind === "client" && { trust: "untrusted" as const }),
  ...(reply_to !== null && { reply_to }),
});

/** One instance per chat: its messages and read cursors. Callers check access in Directory first. */
export class Chat extends DurableObject<Env> {
  private sql: SqlStorage;
  private waiters = new Set<() => void>();
  /** Owner's polls, also woken when someone reads or reacts, so it shows at once. */
  private watchers = new Set<() => void>();

  /** The newest message Owner's open page has said it already shows, and when it last polled. */
  private shown = 0;
  private polledAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, sender TEXT NOT NULL, sender_kind TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS cursors(participant TEXT PRIMARY KEY COLLATE NOCASE, last_read INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS last_seen(participant TEXT PRIMARY KEY COLLATE NOCASE, at INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS images(id INTEGER PRIMARY KEY AUTOINCREMENT, message_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT 'image.jpg', mime TEXT NOT NULL DEFAULT 'image/jpeg', data BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS images_by_message ON images(message_id);
      CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY AUTOINCREMENT, message_id INTEGER NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS files_by_message ON files(message_id);
      CREATE TABLE IF NOT EXISTS reactions(message_id INTEGER NOT NULL, who TEXT NOT NULL COLLATE NOCASE, emoji TEXT NOT NULL, PRIMARY KEY(message_id, who)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS approvals(message_id INTEGER PRIMARY KEY, action TEXT NOT NULL, target TEXT NOT NULL, undo TEXT, asked_at INTEGER NOT NULL, answer TEXT, answered_at INTEGER, kind TEXT, repo TEXT, branch TEXT, force INTEGER, approved_by INTEGER);
      CREATE TABLE IF NOT EXISTS sections(from_id INTEGER PRIMARY KEY, to_id INTEGER NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, owner_ids TEXT NOT NULL, by TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS compacting(id INTEGER PRIMARY KEY CHECK(id = 1), who TEXT NOT NULL COLLATE NOCASE, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS compact_request(id INTEGER PRIMARY KEY CHECK(id = 1), note TEXT NOT NULL, upto INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS facts(id INTEGER PRIMARY KEY AUTOINCREMENT, claim TEXT NOT NULL, value TEXT NOT NULL, source TEXT, message_id INTEGER, by TEXT NOT NULL, created_at INTEGER NOT NULL, withdrawn INTEGER NOT NULL DEFAULT 0, replaced_by INTEGER, embedding BLOB);
      CREATE TABLE IF NOT EXISTS conflicts(a INTEGER NOT NULL, b INTEGER NOT NULL, settled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(a, b)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS held(who TEXT NOT NULL COLLATE NOCASE, what TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(who, what)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS notes(participant TEXT PRIMARY KEY COLLATE NOCASE, version INTEGER NOT NULL, data TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS titles(message_id INTEGER PRIMARY KEY, title TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS folder(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, text TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS folder_history(file_id INTEGER NOT NULL, version INTEGER NOT NULL, text TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, PRIMARY KEY(file_id, version)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS folder_images(image_id INTEGER PRIMARY KEY, added_at INTEGER NOT NULL, added_by TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS client_ids(sender TEXT NOT NULL COLLATE NOCASE, client_id TEXT NOT NULL, message_id INTEGER NOT NULL, hash TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(sender, client_id)) WITHOUT ROWID;
    `);
    const columns = this.sql.exec<{ name: string }>("PRAGMA table_info(messages)").toArray();
    if (!columns.some((c) => c.name === "reply_to")) this.sql.exec("ALTER TABLE messages ADD COLUMN reply_to INTEGER");
    // Rows from before this column stay NULL: past membership is gone, so a guest does not see them unless Owner or the guest wrote them.
    if (!columns.some((c) => c.name === "mentions")) this.sql.exec("ALTER TABLE messages ADD COLUMN mentions TEXT");
    const factCols = this.sql.exec<{ name: string }>("PRAGMA table_info(facts)").toArray();
    if (!factCols.some((c) => c.name === "kind")) this.sql.exec("ALTER TABLE facts ADD COLUMN kind TEXT NOT NULL DEFAULT 'fact'");
    // The vector of claim and value. `embedding` holds the claim alone, from before, and only tells which rows were compared then.
    if (!factCols.some((c) => c.name === "vector")) this.sql.exec("ALTER TABLE facts ADD COLUMN vector BLOB");
    if (!factCols.some((c) => c.name === "topic")) {
      this.sql.exec("ALTER TABLE facts ADD COLUMN topic TEXT");
      this.migrateTopics();
    }
    const approvalCols = this.sql.exec<{ name: string }>("PRAGMA table_info(approvals)").toArray();
    for (const name of ["kind", "repo", "branch"] as const) if (!approvalCols.some((c) => c.name === name)) this.sql.exec(`ALTER TABLE approvals ADD COLUMN ${name} TEXT`);
    if (!approvalCols.some((c) => c.name === "force")) this.sql.exec("ALTER TABLE approvals ADD COLUMN force INTEGER");
    if (!approvalCols.some((c) => c.name === "approved_by")) this.sql.exec("ALTER TABLE approvals ADD COLUMN approved_by INTEGER");
    if (!approvalCols.some((c) => c.name === "replaced_by")) this.sql.exec("ALTER TABLE approvals ADD COLUMN replaced_by INTEGER");
    const imageCols = this.sql.exec<{ name: string }>("PRAGMA table_info(images)").toArray();
    if (!imageCols.some((c) => c.name === "name")) this.sql.exec("ALTER TABLE images ADD COLUMN name TEXT NOT NULL DEFAULT 'image.jpg'");
    if (!imageCols.some((c) => c.name === "mime")) this.sql.exec("ALTER TABLE images ADD COLUMN mime TEXT NOT NULL DEFAULT 'image/jpeg'");
  }

  /** Short titles of Owner's messages, by message id. */
  titles(): Record<number, string> {
    return Object.fromEntries(this.sql.exec<{ message_id: number; title: string }>("SELECT message_id, title FROM titles").toArray().map((t) => [t.message_id, t.title]));
  }

  /** Owner's oldest messages without a title, and the title before them. */
  untitled(limit: number): { messages: Untitled[]; previous: string | null } {
    const messages = this.sql
      .exec<Untitled>("SELECT id, text FROM messages WHERE sender = 'Owner' AND trim(text) <> '' AND id NOT IN (SELECT message_id FROM titles) ORDER BY id LIMIT ?", limit)
      .toArray();
    const before = this.sql.exec<{ title: string }>("SELECT title FROM titles WHERE title <> '' AND message_id < ? ORDER BY message_id DESC LIMIT 1", messages[0]?.id ?? 0).toArray()[0];
    return { messages, previous: before?.title ?? null };
  }

  saveTitles(titles: { id: number; title: string }[]): void {
    for (const { id, title } of titles) this.sql.exec("INSERT OR IGNORE INTO titles VALUES (?, ?)", id, title);
  }

  /** Erases every message. Only after Directory has forgotten the chat. */
  async erase(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  /** No await anywhere in here, so the checks and the insert cannot interleave with another send. `client` is the sender's client_id and a hash of the content. */
  send(sender: string, kind: SenderKind, text: string, images: ImageAttach[] = [], replyTo: number | null = null, files: Note[] = [], approval: ApprovalAsk | null = null, names: string[] = [], free = false, client: { id: string; hash: string } | null = null): SendResult {
    const replied = replyTo === null ? null : this.sender(replyTo);
    if (replyTo !== null && replied === null) return { error: "no_such_message" };
    // A retry with the same client_id gets the first message back, before any check that could refuse it.
    const known = client && this.sql.exec<{ message_id: number; hash: string }>("SELECT message_id, hash FROM client_ids WHERE sender = ? AND client_id = ? AND at > ?", sender, client.id, Date.now() - CLIENT_ID_MS).toArray()[0];
    if (client && known) {
      if (known.hash !== client.hash) return { error: "client_id_reused" };
      const first = this.sql.exec<MessageRow>("SELECT * FROM messages WHERE id = ?", known.message_id).toArray()[0];
      if (first) return { message: this.complete([first])[0]!, replied, repeated: true };
    }
    if (kind === "client") {
      const { n } = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM messages WHERE sender = ? AND created_at > ?", sender, Date.now() - 24 * 60 * 60_000).one();
      if (n >= CLIENT_DAY_LIMIT) return { error: "day_limit" };
    }
    // `free` is for what the server posts in an agent's name: no limits, and it does not count as having read.
    if (!PEOPLE.includes(kind) && !free) {
      // An agent retrying the chat's newest message gets it back instead of posting twice.
      const newest = this.sql.exec<MessageRow>("SELECT * FROM messages ORDER BY id DESC LIMIT 1").toArray()[0];
      if (newest?.sender === sender && newest.text === text && this.sameImages(newest.id, images) && this.sameFiles(newest.id, files) && this.sameApproval(newest.id, approval)) return { message: this.complete([newest])[0]!, replied };

      const { messages } = this.unread(sender, kind === "guest");
      if (messages.length) return { error: "unread_messages", messages };
      const twin = this.twin(sender, text, replyTo);
      if (twin && this.hold(sender, [`reply:${replyTo}`]).length) return { error: "already_answered", messages: [twin] };
      const recent = this.sql
        .exec<{ sender: string; sender_kind: SenderKind }>("SELECT sender, sender_kind FROM messages ORDER BY id DESC LIMIT ?", LOOP_LIMIT)
        .toArray();
      const run = recent.slice(0, CONSECUTIVE_LIMIT);
      if (run.length === CONSECUTIVE_LIMIT && run.every((m) => m.sender === sender)) return { error: "wait_for_reply" };
      if (recent.length === LOOP_LIMIT && recent.every((m) => !PEOPLE.includes(m.sender_kind))) return { error: "loop_limit" };
    }

    const named = mentioned(text, names);
    // An answer to a client reaches it without an @name.
    if (replied && !named.includes(replied) && this.sql.exec("SELECT 1 FROM messages WHERE id = ? AND sender_kind = 'client'", replyTo).toArray().length) named.push(replied);
    const row = this.sql
      .exec<MessageRow>(
        "INSERT INTO messages(sender, sender_kind, text, created_at, reply_to, mentions) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
        sender,
        kind,
        text,
        Date.now(),
        replyTo,
        JSON.stringify(named),
      )
      .one();
    for (const image of images) this.sql.exec("INSERT INTO images(message_id, name, mime, data) VALUES (?, ?, ?, ?)", row.id, image.name, image.mime, image.data);
    for (const file of files) this.sql.exec("INSERT INTO files(message_id, name, data) VALUES (?, ?, ?)", row.id, file.name, file.text);
    let replaced: number[] = [];
    if (approval) {
      this.sql.exec(
        "INSERT INTO approvals(message_id, action, target, undo, asked_at, kind, repo, branch, force) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        row.id,
        approval.action,
        approval.target,
        approval.undo ?? null,
        row.created_at,
        approval.kind ?? null,
        approval.repo ?? null,
        approval.branch ?? null,
        approval.force === undefined ? null : approval.force ? 1 : 0,
      );
      replaced = this.replaceCards(row.id, sender, approval);
    }
    if (client) {
      // Pruned on write, so the table holds at most a day of keys.
      this.sql.exec("DELETE FROM client_ids WHERE at <= ?", Date.now() - CLIENT_ID_MS);
      this.sql.exec("INSERT OR REPLACE INTO client_ids VALUES (?, ?, ?, ?, ?)", sender, client.id, row.id, client.hash, Date.now());
    }
    if (!free) this.markRead(sender, row.id);
    for (const wake of this.waiters) wake();
    return { message: this.complete([row])[0]!, replied, ...(replaced.length && { replaced }) };
  }

  /** True when the latest person to write here is a client. */
  lastPersonIsClient(): boolean {
    const row = this.sql.exec<{ sender_kind: SenderKind }>("SELECT sender_kind FROM messages WHERE sender_kind IN ('human','client') ORDER BY id DESC LIMIT 1").toArray()[0];
    return row?.sender_kind === "client";
  }

  /** True when agents have talked here without a person for as long as they may. */
  looping(): boolean {
    const recent = this.sql.exec<{ sender_kind: SenderKind }>("SELECT sender_kind FROM messages ORDER BY id DESC LIMIT ?", LOOP_LIMIT).toArray();
    return recent.length === LOOP_LIMIT && recent.every((m) => !PEOPLE.includes(m.sender_kind));
  }

  /** Closes the open cards this one takes the place of: the one it names, and the sender's older plan, push to the same branch, or identical request. */
  private replaceCards(id: number, sender: string, { kind = "other", action, target, repo, branch, replaces }: ApprovalAsk): number[] {
    return this.sql
      .exec<{ message_id: number }>(
        `UPDATE approvals SET replaced_by = ?1 WHERE message_id < ?1 AND answer IS NULL AND replaced_by IS NULL AND (message_id = ?2 OR (
          message_id IN (SELECT id FROM messages WHERE sender = ?3) AND COALESCE(kind, 'other') = ?4
          AND (?4 IN ('task', 'leader') OR (action = ?5 AND target = ?6) OR (?4 = 'push' AND repo = ?7 AND branch = ?8)))) RETURNING message_id`,
        id,
        replaces ?? null,
        sender,
        kind,
        action,
        target,
        repo ?? null,
        branch ?? null,
      )
      .toArray()
      .map((r) => r.message_id);
  }

  /** Posts a closed card again, word for word in the asker's name, so Owner can change his mind. No await in here, so two taps cannot both post. `stopped`: its plan was stopped before an answer. */
  resend(messageId: number, stopped = false): (Extract<SendResult, { message: Message }> & { from: string }) | { error: "no_such_message" | "open" | "answered" | "replaced" } {
    const card = this.approvals(messageId, messageId)[messageId];
    if (!card) return { error: "no_such_message" };
    if (card.answer === "yes") return { error: "answered" };
    if (card.replaced_by) return { error: "replaced" };
    if (!stopped && !card.answer && Date.parse(card.expires_at) > Date.now()) return { error: "open" };
    const old = this.sql.exec<MessageRow>("SELECT * FROM messages WHERE id = ?", messageId).one();
    const { action, target, undo, kind, repo, branch, force } = card;
    const sent = this.send(old.sender, old.sender_kind, old.text, [], messageId, [], { action, target, undo, kind, repo, branch, force }, [], true);
    if (!("message" in sent)) return { error: "no_such_message" };
    this.sql.exec("UPDATE approvals SET replaced_by = ? WHERE message_id = ?", sent.message.id, messageId);
    return { ...sent, from: old.sender };
  }

  /** This agent's own ANSWER: or DONE: to the same message, moments ago and with the same label. */
  private twin(sender: string, text: string, replyTo: number | null): Message | null {
    const label = (value: string) => /^\s*(ANSWER|DONE)\b/i.exec(value)?.[1]!.toUpperCase();
    if (replyTo === null || !label(text)) return null;
    const rows = this.sql.exec<MessageRow>("SELECT * FROM messages WHERE reply_to = ? AND sender = ? AND created_at > ? ORDER BY id DESC", replyTo, sender, Date.now() - TWIN_MS).toArray();
    const row = rows.find((r) => label(r.text) === label(text));
    return row ? this.complete([row])[0]! : null;
  }

  /** Which of these were not yet held for `who` in the last day. They count as held from now on. */
  hold(who: string, what: string[]): string[] {
    this.sql.exec("DELETE FROM held WHERE at < ?", Date.now() - HELD_MS);
    return what.filter((key) => this.sql.exec("INSERT OR IGNORE INTO held VALUES (?, ?, ?) RETURNING what", who, key, Date.now()).toArray().length > 0);
  }

  /** True when a leader was already proposed here in the last week. */
  leaderProposed(): boolean {
    return this.sql.exec("SELECT 1 FROM approvals WHERE kind = 'leader' AND asked_at > ? LIMIT 1", Date.now() - 7 * 24 * 60 * 60_000).toArray().length > 0;
  }

  /**
   * Owner's one answer to an approval card, posted as a message so it wakes who asked. No await in here, so two
   * taps cannot both count. The text names only the message: a guest may read Owner's messages, but not the card.
   */
  answer(owner: string, messageId: number, yes: boolean, approvedBy: number | null = null): (Extract<SendResult, { message: Message }> & { card: ApprovalAsk }) | Exclude<SendResult, { message: Message }> | { error: "answered" | "expired" | "replaced" } {
    const card = this.approvals(messageId, messageId)[messageId];
    if (!card) return { error: "no_such_message" };
    if (card.answer) return { error: "answered" };
    if (card.replaced_by) return { error: "replaced" };
    if (Date.parse(card.expires_at) <= Date.now()) return { error: "expired" };
    this.sql.exec("UPDATE approvals SET answer = ?, answered_at = ?, approved_by = ? WHERE message_id = ?", yes ? "yes" : "no", Date.now(), yes ? approvedBy : null, messageId);
    // The server starts the steps and sets the leader, so nobody else should act on that yes.
    const does = card.kind === "task" ? "the steps start by themselves, one fresh session each." : card.kind === "leader" ? `${card.target} leads this room.` : "do exactly what it asks, once.";
    const sent = this.send(owner, "human", yes ? `YES to message ${messageId}: ${does}` : `NO to message ${messageId}: do not do it.`, [], messageId);
    return "error" in sent ? sent : { ...sent, card };
  }

  /** For the chat list: what the reader has not read, without marking it read, the open card and the open question. */
  glance(reader: string, card: boolean): { unread: number; waiting: { message_id: number; action: string } | null; turn: { message_id: number; sender: string; text: string } | null } {
    const unread = this.unseen(reader)?.count ?? 0;
    return { unread, waiting: card ? this.openCard() : null, turn: card ? this.openQuestion(reader) : null };
  }

  /** The reader's first unread message and how many there are, without marking them read. */
  unseen(reader: string): { first: number; count: number } | null {
    const row = this.sql
      .exec<{ first: number; count: number }>("SELECT min(id) AS first, count(*) AS count FROM messages WHERE id > COALESCE((SELECT last_read FROM cursors WHERE participant = ?1), 0) AND sender != ?1", reader)
      .one();
    return row.count ? row : null;
  }

  /** The newest question to the reader since they last wrote. One that names only agents is not theirs, and a card is answered with Yes or No. */
  private openQuestion(reader: string): { message_id: number; sender: string; text: string } | null {
    return this.sql
      .exec<{ message_id: number; sender: string; text: string }>(
        `SELECT id AS message_id, sender, text FROM messages WHERE id > COALESCE((SELECT MAX(id) FROM messages WHERE sender = ?1), 0)
         AND sender_kind = 'agent' AND ltrim(text) LIKE 'QUESTION%' AND (COALESCE(mentions, '[]') = '[]' OR EXISTS (SELECT 1 FROM json_each(mentions) WHERE value = ?1))
         AND id NOT IN (SELECT message_id FROM approvals) ORDER BY id DESC LIMIT 1`,
        reader,
      )
      .toArray()[0] ?? null;
  }

  /** The newest card, if it still waits for Owner's Yes or No. An older one left open is stale, so it is answered only in the chat. */
  openCard(): { message_id: number; action: string } | null {
    return this.sql
      .exec<{ message_id: number; action: string }>("SELECT message_id, action FROM approvals WHERE message_id = (SELECT MAX(message_id) FROM approvals) AND answer IS NULL AND replaced_by IS NULL AND asked_at > ?", Date.now() - APPROVAL_MS)
      .toArray()[0] ?? null;
  }

  private approvals(from: number, to: number): Record<number, Approval> {
    const rows = this.sql
      .exec<{
        message_id: number;
        action: string;
        target: string;
        undo: string | null;
        asked_at: number;
        answer: "yes" | "no" | null;
        answered_at: number | null;
        kind: string | null;
        repo: string | null;
        branch: string | null;
        force: number | null;
        approved_by: number | null;
        replaced_by: number | null;
      }>("SELECT * FROM approvals WHERE message_id BETWEEN ? AND ?", from, to)
      .toArray();
    return Object.fromEntries(
      rows.map(({ message_id, action, target, undo, asked_at, answer, answered_at, kind, repo, branch, force, approved_by, replaced_by }) => [
        message_id,
        {
          action,
          target,
          ...(undo && { undo }),
          ...(kind && { kind: kind as ApprovalAsk["kind"] }),
          ...(repo && { repo }),
          ...(branch && { branch }),
          ...(force !== null && { force: force === 1 }),
          ...(answer && { answer, answered_at: new Date(answered_at!).toISOString() }),
          ...(approved_by && { approved_by }),
          ...(replaced_by && { replaced_by }),
          expires_at: new Date(asked_at + APPROVAL_MS).toISOString(),
        },
      ]),
    );
  }

  private sameApproval(messageId: number, asked: ApprovalAsk | null): boolean {
    const stored = this.approvals(messageId, messageId)[messageId];
    return (
      stored?.action === asked?.action &&
      stored?.target === asked?.target &&
      stored?.undo === asked?.undo &&
      stored?.kind === asked?.kind &&
      stored?.repo === asked?.repo &&
      stored?.branch === asked?.branch &&
      Boolean(stored?.force) === Boolean(asked?.force)
    );
  }

  /** Oldest first. Without `after`, the latest `limit`. `before` is the newest `limit` older than that id. Holds up to `wait` seconds if there is nothing. */
  async read(reader: string, after: number | undefined, limit: number, wait: number, guest = false, before?: number): Promise<Message[]> {
    const only = guest ? reader : null;
    if (reader === "Owner" && after !== undefined && before === undefined) {
      this.shown = Math.max(this.shown, after);
      if (wait) this.polledAt = Date.now();
    }
    this.markSeen(reader);
    let rows = this.page(after, limit, only, before);
    if (!rows.length && wait && before === undefined) {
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
      rows = this.page(after, limit, only, before);
    }
    const last = rows.at(-1);
    if (last) this.markRead(reader, last.id);
    return rows;
  }

  /** The newest message this participant has read here, or 0. */
  lastRead(reader: string): number {
    return this.sql.exec<{ last_read: number }>("SELECT last_read FROM cursors WHERE participant = ?", reader).toArray()[0]?.last_read ?? 0;
  }

  /** Others' messages past the reader's cursor, oldest first; the returned ones become read. */
  unread(reader: string, guest = false): { messages: Message[]; more: boolean } {
    this.markSeen(reader);
    const only = guest ? reader : null;
    const picked: MessageRow[] = [];
    let cursor = this.sql.exec<{ last_read: number }>("SELECT last_read FROM cursors WHERE participant = ?", reader).toArray()[0]?.last_read ?? 0;
    const need = UNREAD_PAGE + 1;
    // shortcut: guest unread scans candidate rows, index mentions past a few thousand messages
    const step = only === null ? need : Math.max(need, 64);
    while (picked.length < need) {
      const sees = only === null ? "1" : GUEST_CANDIDATE;
      const args = only === null ? [] : [only, only];
      const rows = this.sql
        .exec<MessageRow>(`SELECT * FROM messages WHERE id > ? AND sender != ? AND ${sees} ORDER BY id LIMIT ?`, cursor, reader, ...args, step)
        .toArray();
      if (!rows.length) break;
      for (const row of rows) {
        if (only !== null && !guestSees(row.sender, only, row.mentions)) continue;
        picked.push(row);
        if (picked.length === need) break;
      }
      cursor = rows.at(-1)!.id;
      if (rows.length < step) break;
    }
    const messages = this.complete(picked.slice(0, UNREAD_PAGE), guest);
    const last = messages.at(-1);
    if (last) this.markRead(reader, last.id);
    return { messages, more: picked.length > UNREAD_PAGE };
  }

  /** Whether Owner is watching: a visible page asks for what follows a message as soon as it shows it. */
  async ownerSaw(id: number): Promise<boolean> {
    if (Date.now() - this.polledAt > 30_000) return false; // no page open, so notify without delay
    for (let i = 0; i < 6 && this.shown < id; i++) await new Promise((resolve) => setTimeout(resolve, 500));
    return this.shown >= id;
  }

  marks(): Marks {
    const rows = this.sql.exec<{ participant: string; last_read: number }>("SELECT * FROM cursors WHERE participant != 'Owner'");
    // Before the first read since times are kept, the newest message an agent wrote says when it was here.
    const at = this.sql.exec<{ participant: string; at: number | null }>(
      `SELECT c.participant, COALESCE((SELECT at FROM last_seen s WHERE s.participant = c.participant),
         (SELECT created_at FROM messages m WHERE m.sender = c.participant ORDER BY id DESC LIMIT 1)) AS at FROM cursors c WHERE c.participant != 'Owner'`,
    ).toArray();
    const seen_at = Object.fromEntries(at.flatMap((r) => (r.at === null ? [] : [[r.participant, new Date(r.at).toISOString()]])));
    return { seen: Object.fromEntries(rows.toArray().map((r) => [r.participant, r.last_read])), seen_at, reactions: this.reactions(0, Number.MAX_SAFE_INTEGER), approvals: this.approvals(0, Number.MAX_SAFE_INTEGER), compactions: this.compactions(), compacting: this.compacting() };
  }

  /** Shows Owner at once what changed outside this chat's own data: whose answer is awaited. */
  refresh(): void {
    for (const wake of this.watchers) wake();
  }

  /** One reaction each: another emoji replaces it, null takes it back. False means no such message. */
  react(who: string, messageId: number, emoji: string | null): boolean {
    if (this.sender(messageId) === null) return false;
    if (emoji === null) this.sql.exec("DELETE FROM reactions WHERE message_id = ? AND who = ?", messageId, who);
    else this.sql.exec("INSERT OR REPLACE INTO reactions VALUES (?, ?, ?)", messageId, who, emoji);
    for (const wake of this.watchers) wake();
    return true;
  }

  /** Newest first, without marking anything read. */
  search(wanted: string[]): Hit[] {
    const hits: Hit[] = [];
    // shortcut: reads every message, add an FTS5 index past some tens of thousands per chat
    for (const row of this.sql.exec<{ id: number; sender: string; sender_kind: SenderKind; text: string; created_at: number }>("SELECT id, sender, sender_kind, text, created_at FROM messages ORDER BY id DESC")) {
      const text = snippet(row.text, wanted);
      if (text !== null) hits.push({ id: row.id, sender: row.sender, created_at: new Date(row.created_at).toISOString(), text, ...(row.sender_kind === "client" && { sender_kind: "client", trust: "untrusted" as const }) });
      if (hits.length === HITS_PER_CHAT) break;
    }
    return hits;
  }

  /** These messages, without marking anything read. */
  messages(ids: number[]): Message[] {
    const rows = this.sql.exec<MessageRow>("SELECT * FROM messages WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id", JSON.stringify(ids));
    return this.complete(rows.toArray());
  }

  /** Last lines and Markdown file names, without marking anything read. */
  brief(limit = 8, guest: string | null = null): { recent: { id: number; sender: string; sender_kind: SenderKind; trust?: "untrusted"; text: string }[]; files: { id: number; name: string }[] } {
    const recent = this.page(undefined, limit, guest).map(({ id, sender, sender_kind, trust, text }) => ({ id, sender, sender_kind, ...(trust && { trust }), text: text.slice(0, 400) }));
    const files = guest ? this.guestFiles(guest) : this.sql.exec<{ id: number; name: string }>("SELECT id, name FROM files ORDER BY id DESC LIMIT 12").toArray();
    return { recent, files };
  }

  /** How many entries there are, and those still without a vector: the model failed, or they are from before it covered the value. */
  unembedded(): { total: number; late: { id: number; text: string }[] } {
    const total = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM facts WHERE withdrawn = 0").one().n;
    return { total, late: this.sql.exec<{ id: number; text: string }>("SELECT id, claim || ': ' || value AS text FROM facts WHERE vector IS NULL AND withdrawn = 0 ORDER BY id DESC LIMIT ?", LATE_MAX).toArray() };
  }

  /**
   * Old entries get their topic from the claim. Pairs flagged before, by similarity alone, are settled, unless the two
   * share a topic: then the older one is kept as replaced by the newer, which is what saving it again would do now.
   */
  private migrateTopics(): void {
    for (const { id, claim } of this.sql.exec<{ id: number; claim: string }>("SELECT id, claim FROM facts").toArray()) {
      this.sql.exec("UPDATE facts SET topic = ? WHERE id = ?", topicKey(claim), id);
    }
    for (const { a, b } of this.sql.exec<{ a: number; b: number }>("SELECT a, b FROM conflicts WHERE settled = 0").toArray()) {
      const same = this.sql.exec("SELECT 1 FROM facts x, facts y WHERE x.id = ? AND y.id = ? AND x.kind = y.kind AND x.topic = y.topic AND x.withdrawn = 0 AND y.withdrawn = 0", a, b).toArray().length > 0;
      if (same) this.sql.exec("UPDATE facts SET withdrawn = 1, replaced_by = ? WHERE id = ?", b, a);
      this.sql.exec("UPDATE conflicts SET settled = 1 WHERE a = ? AND b = ?", a, b);
    }
  }

  /** Late entries are compared after the reply: the judge can be slow, and a wake or a save does not wait for it. */
  private fillVectors(late: { id: number; vector: ArrayBuffer }[]): void {
    const fresh: number[] = [];
    for (const { id, vector } of late) {
      const compared = this.sql.exec("SELECT 1 FROM facts WHERE id = ? AND embedding IS NOT NULL", id).toArray().length > 0;
      this.sql.exec("UPDATE facts SET vector = ? WHERE id = ?", vector, id);
      if (!compared) fresh.push(id);
    }
    if (fresh.length) this.ctx.waitUntil(Promise.all(fresh.map((id) => this.compare(id))));
  }

  /** The active entries closest to a text, closest first. */
  recall(text: string, vector: ArrayBuffer | null, late: { id: number; vector: ArrayBuffer }[], limit: number, min = 0, skip: number[] = []): Fact[] {
    this.fillVectors(late);
    const rows = this.sql
      .exec<FactRow & { vector: ArrayBuffer | null }>(`SELECT ${FACT}, vector FROM facts WHERE withdrawn = 0 ORDER BY id DESC`)
      .toArray()
      .map((row) => ({ row, text: `${row.claim} ${row.value}`, vector: row.vector }));
    const ranked = rank(rows, text, vector);
    const picked = min ? ranked.filter((r) => r.similarity >= min).sort((a, b) => b.similarity - a.similarity) : ranked;
    return picked.filter((r) => !skip.includes(r.row.id)).slice(0, limit).map(({ row: { vector: _, ...row } }) => toFact(row));
  }

  /**
   * An entry on the same topic (and of the same kind) as an active one replaces it; the old one is kept as withdrawn.
   * One without a source does not replace one that has it: both stay, and the judge says whether they contradict.
   * `replaces` also withdraws the entry it names. `late` holds vectors for older facts.
   */
  async saveFact(
    by: string,
    input: { kind: Fact["kind"]; claim: string; value: string; source?: string; message_id?: number; replaces?: number; topic?: string },
    vector: ArrayBuffer | null,
    late: { id: number; vector: ArrayBuffer }[] = [],
  ): Promise<{ fact: Fact; alike: Alike[] } | { problem: string }> {
    if (input.kind === "decision" && (!input.message_id || this.sender(input.message_id) !== "Owner")) {
      return { problem: "A decision needs message_id set to the message where Owner said it. If Owner did not say it, save it as a fact." };
    }
    if (input.message_id && this.sender(input.message_id) === null) return { problem: "There is no message " + input.message_id + " in this chat." };
    if (input.replaces && !this.sql.exec("SELECT 1 FROM facts WHERE id = ? AND withdrawn = 0", input.replaces).toArray().length) {
      return { problem: "Fact " + input.replaces + " does not exist or was already withdrawn." };
    }
    this.fillVectors(late);
    const topic = topicKey(input.claim, input.topic);
    const older = this.sql.exec<{ id: number }>("SELECT id FROM facts WHERE withdrawn = 0 AND kind = ? AND topic = ? AND (source IS NULL OR ?)", input.kind, topic, input.source || input.kind === "decision" ? 1 : 0).toArray().map((r) => r.id);
    const { id } = this.sql
      .exec<{ id: number }>(
        "INSERT INTO facts(kind, claim, value, source, message_id, by, created_at, vector, topic) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
        input.kind,
        input.claim,
        input.value,
        input.source ?? null,
        input.message_id ?? null,
        by,
        Date.now(),
        vector,
        topic,
      )
      .one();
    for (const old of new Set([...older, ...(input.replaces ? [input.replaces] : [])])) {
      this.sql.exec("UPDATE facts SET withdrawn = 1, replaced_by = ? WHERE id = ?", id, old);
    }
    return { fact: this.fact(id)!, alike: await this.compare(id) };
  }

  private fact(id: number): Fact | null {
    const row = this.sql.exec<FactRow>(`SELECT ${FACT} FROM facts WHERE id = ?`, id).toArray()[0];
    return row ? toFact(row) : null;
  }

  /** Active facts by how close they are, closest first. */
  private closest(vector: ArrayBuffer): { row: FactRow; similarity: number }[] {
    return this.sql
      .exec<FactRow & { vector: ArrayBuffer }>(`SELECT ${FACT}, vector FROM facts WHERE withdrawn = 0 AND vector IS NOT NULL`)
      .toArray()
      .map(({ vector: other, ...row }) => ({ row, similarity: similarity(vector, other) }))
      .sort((x, y) => y.similarity - x.similarity);
  }

  /** The three closest facts, noting a conflict where the values differ and the judge says they contradict. */
  private async compare(id: number): Promise<Alike[]> {
    const own = this.sql.exec<{ claim: string; value: string; vector: ArrayBuffer | null }>("SELECT claim, value, vector FROM facts WHERE id = ? AND withdrawn = 0", id).toArray()[0];
    if (!own?.vector) return [];
    const close = this.closest(own.vector)
      .filter((c) => c.row.id !== id && c.similarity >= ALIKE)
      .slice(0, 3);
    const judged = await Promise.all(close.map(async (c): Promise<Alike[]> => {
      const same = sameValue(own.value, c.row.value);
      const conflict = !same && (await contradicts(own, c.row));
      // Judged while other requests ran: an entry withdrawn meanwhile is not flagged.
      if (conflict && this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM facts WHERE id IN (?, ?) AND withdrawn = 0", id, c.row.id).one().n === 2) {
        this.sql.exec("INSERT OR IGNORE INTO conflicts(a, b) VALUES (?, ?)", Math.min(id, c.row.id), Math.max(id, c.row.id));
      }
      return same || conflict ? [{ fact: toFact(c.row), similarity: Math.round(c.similarity * 100) / 100, looks_like: same ? "possible_duplicate" : "possible_conflict" }] : [];
    }));
    return judged.flat();
  }

  /** Withdraws a fact, or records that it and `other` are about different things. False means there is nothing to settle. */
  settleFact(id: number, other?: number): boolean {
    if (other === undefined) return this.sql.exec("UPDATE facts SET withdrawn = 1 WHERE id = ? AND withdrawn = 0 RETURNING id", id).toArray().length > 0;
    return this.sql.exec("UPDATE conflicts SET settled = 1 WHERE a = ? AND b = ? RETURNING a", Math.min(id, other), Math.max(id, other)).toArray().length > 0;
  }

  private active(): FactRow[] {
    return this.sql.exec<FactRow>(`SELECT ${FACT} FROM facts WHERE withdrawn = 0 ORDER BY id DESC`).toArray();
  }

  /** Every pair still in conflict, newest first. */
  private conflicts(): { a: number; b: number }[] {
    return this.sql.exec<{ a: number; b: number }>("SELECT a, b FROM conflicts WHERE settled = 0 AND (SELECT count(*) FROM facts WHERE id IN (a, b) AND withdrawn = 0) = 2 ORDER BY b DESC, a DESC").toArray();
  }

  /** Active facts and pairs still in conflict, newest first. `total` counts every active fact. */
  facts(kind?: Fact["kind"], before = Number.MAX_SAFE_INTEGER): { facts: Fact[]; conflicts: Fact[][]; total: number } {
    const all = this.active();
    const facts = all.filter((row) => row.id < before && (!kind || row.kind === kind)).slice(0, FACTS_LISTED).map(toFact);
    const conflicts = this.conflicts().filter(({ b }) => b < before).slice(0, CONFLICTS_LISTED).map(({ a, b }) => [this.fact(a)!, this.fact(b)!]);
    return { facts, conflicts, total: all.length };
  }

  /** A lesson as it stands now: if it was corrected, the one that took its place. Null if it was withdrawn or is not a lesson of this chat. */
  lesson(id: number): Fact | null {
    let found = this.fact(id);
    while (found?.replaced_by) found = this.fact(found.replaced_by);
    return found?.kind === "lesson" && found.status !== "withdrawn" ? found : null;
  }

  /** The fixed block for these open tasks. Decisions come before conflicts and lessons when not everything fits. */
  fixed(open: Task[]): Fixed {
    const tasks = open.slice(0, TASKS_FULL).map((task) => ({
      ...task,
      steps: task.steps.map(({ lesson, ...step }) => {
        const now = lesson && step.status !== "done" ? this.lesson(lesson.id) : null;
        return now ? { ...step, lesson: { ...lesson!, ...toEntry(now) } } : step;
      }),
    }));
    const inSteps = new Set(tasks.flatMap((t) => t.steps.flatMap((s) => ("lesson" in s ? [s.lesson.id] : []))));
    const rows = new Map(this.active().map((row) => [row.id, toFact(row)]));
    const kept = new Map<number, Entry>();
    let left = FIXED_CHARS;
    /** Keeps these entries together, or none of them. */
    const take = (ids: number[]): boolean => {
      const fresh = ids.filter((id) => !kept.has(id) && !inSteps.has(id)).map((id) => toEntry(rows.get(id)!));
      const chars = JSON.stringify(fresh).length;
      if (chars > left) return false;
      left -= chars;
      for (const entry of fresh) kept.set(entry.id, entry);
      return true;
    };
    // Each list stops at the first one that does not fit, so `before` its id gives the rest.
    const fill = (all: number[][]) => {
      const cut = all.findIndex((ids) => !take(ids));
      return cut < 0 ? { in: all, out: [] } : { in: all.slice(0, cut), out: all.slice(cut) };
    };
    const of = (kind: Fact["kind"]) => [...rows.values()].filter((row) => row.kind === kind).map((row) => [row.id]);
    const decided = fill(of("decision"));
    const disputes = fill(this.conflicts().map(({ a, b }) => [a, b]));
    const learned = fill(of("lesson"));
    const unseen = (ids: number[][]) => ids.filter(([id]) => !kept.has(id!) && !inSteps.has(id!));
    const more = (what: string, kind: string, out: number[][]) => (out.length ? [`${what} left out for size: ${out.length}. Get them with list_facts, ${kind}before ${Math.max(...out[0]!) + 1}.`] : []);
    const left_out = [
      ...more("Decisions", "kind decision, ", unseen(decided.out)),
      ...more("Conflicts", "", disputes.out),
      ...more("Lessons", "kind lesson, ", unseen(learned.out)),
      ...open.slice(TASKS_FULL).map((t) => `Another open task, ${t.id} (${t.status}), is on its card in message ${t.message_id}: ${t.goal}`),
    ];
    const conflicts = disputes.in;
    const shown = (kind: Fact["kind"]) => [...kept.values()].filter((e) => rows.get(e.id)!.kind === kind);
    const [decisions, lessons, disputed] = [shown("decision"), shown("lesson"), shown("fact")];
    return {
      ...(tasks.length && { tasks }),
      ...(decisions.length && { decisions }),
      ...(lessons.length && { lessons }),
      ...(conflicts.length && { conflicts }),
      ...(disputed.length && { disputed }),
      ...(left_out.length && { left_out }),
    };
  }

  /** The last message covered by a summary. */
  private compacted(): number {
    return this.sql.exec<{ upto: number }>("SELECT COALESCE(max(to_id), 0) AS upto FROM sections").one().upto;
  }

  /** The id before the newest messages, which are always read in full. */
  private beforeRecent(): number {
    return this.sql.exec<{ id: number }>("SELECT id FROM messages ORDER BY id DESC LIMIT 1 OFFSET ?", KEEP_FULL).toArray()[0]?.id ?? 0;
  }

  /** Messages a summary could cover now, up to one of them. */
  private uncompacted(upto = Number.MAX_SAFE_INTEGER): { id: number; chars: number }[] {
    return this.sql
      .exec<{ id: number; chars: number }>("SELECT id, length(text) AS chars FROM messages WHERE id > ? AND id <= ? ORDER BY id", this.compacted(), Math.min(upto, this.beforeRecent()))
      .toArray();
  }

  /** Counts toward the next automatic summary. What Owner took out of one does not, or the next answer would write it again. */
  private gathered(): { messages: number; chars: number } {
    const undone = this.ctx.storage.kv.get<number>("undone_upto") ?? 0;
    const rows = this.uncompacted().filter((r) => r.id > undone);
    return { messages: rows.length, chars: rows.reduce((sum, r) => sum + r.chars, 0) };
  }

  private lease(): { who: string; at: number } | undefined {
    return this.sql.exec<{ who: string; at: number }>("SELECT who, at FROM compacting").toArray()[0];
  }

  private request(): { note: string; upto: number; at: number } | undefined {
    return this.sql.exec<{ note: string; upto: number; at: number }>("SELECT note, upto, at FROM compact_request").toArray()[0];
  }

  private compacting(): Compacting | null {
    const asked = this.request();
    const who = this.lease()?.who;
    return asked ? { upto_id: asked.upto, at: new Date(asked.at).toISOString(), ...(asked.note && { focus: asked.note }), ...(who && { who }) } : null;
  }

  compactions(): Compaction[] {
    return this.sql
      .exec<{ from_id: number; upto_id: number; by: string; at: number }>("SELECT min(from_id) AS from_id, max(to_id) AS upto_id, by, created_at AS at FROM sections GROUP BY created_at, by ORDER BY 1")
      .toArray()
      .map((c) => ({ ...c, at: new Date(c.at).toISOString() }));
  }

  /** Owner asks for a summary now, whatever has gathered. Messages from `since` on stay in full, unless nothing older is left: then only the newest ones do. False means the rest is summarised already; a name is who is already on it. */
  askCompact(note: string, since: number): boolean | string {
    const old = this.sql.exec<{ id: number }>("SELECT COALESCE(min(id) - 1, ?) AS id FROM messages WHERE created_at >= ?", Number.MAX_SAFE_INTEGER, since).one().id;
    const upto = (this.uncompacted(old).at(-1) ?? this.uncompacted().at(-1))?.id;
    if (!upto) return false;
    const lease = this.lease();
    if (this.request() && lease && Date.now() - lease.at < COMPACT_LEASE_MS) return lease.who;
    this.sql.exec("DELETE FROM compacting");
    this.sql.exec("INSERT OR REPLACE INTO compact_request VALUES (1, ?, ?, ?)", note, upto, Date.now());
    this.refresh();
    return true;
  }

  /** The agent could not be woken, so the next one that answers may do it. `drop`: Owner chose that agent, so nobody else does. */
  freeCompact(who: string, drop: boolean): void {
    this.sql.exec("DELETE FROM compacting WHERE who = ?", who);
    if (drop) this.sql.exec("DELETE FROM compact_request");
    this.refresh();
  }

  /** Forgets the summary from this compaction on. Messages are never touched, so it can be written again. */
  undoSummary(from: number): boolean {
    if (!this.compactions().some((c) => c.from_id === from)) return false;
    this.ctx.storage.kv.put("undone_upto", Math.max(this.compacted(), this.ctx.storage.kv.get<number>("undone_upto") ?? 0));
    this.sql.exec("DELETE FROM sections WHERE from_id >= ?", from);
    this.sql.exec("DELETE FROM compacting");
    this.sql.exec("DELETE FROM compact_request");
    this.refresh();
    return true;
  }

  /** What a new session would read here, without marking anything read. `gathered` counts toward the next automatic summary. */
  fresh(limit: number, max: number): { summary: Summary | null; messages: Message[]; gathered: { messages: number; chars: number } } {
    const summary = this.summary();
    return { summary, messages: this.page(summary?.after, summary ? max : limit, null), gathered: this.gathered() };
  }

  /** What to summarise, given to one agent at a time. After the lease another agent is asked first. `asked`: only what Owner asked for. */
  compactDue(who: string, asked = false): CompactDue | null {
    const from = this.compacted();
    const request = this.request();
    const rows = this.uncompacted(request?.upto);
    if (!rows.length || (asked && !request)) return null;
    const { messages, chars: size } = this.gathered();
    if (!request && messages < COMPACT_MESSAGES && size < COMPACT_CHARS) return null;
    const claim = this.lease();
    if (claim && Date.now() - claim.at < COMPACT_LEASE_MS * (claim.who.toLowerCase() === who.toLowerCase() ? 2 : 1)) return null;
    this.sql.exec("INSERT OR REPLACE INTO compacting VALUES (1, ?, ?)", who, Date.now());
    let chars = 0;
    const step = rows.slice(0, COMPACT_STEP).filter((r, i) => (chars += r.chars) <= COMPACT_STEP_CHARS || i === 0);
    if (request) this.refresh();
    return { from_id: from + 1, upto_id: step.at(-1)!.id, ...(request?.note && { focus: request.note }) };
  }

  /** Adds to the summary. The messages themselves are never changed. Returns what is wrong, or null. */
  saveSummary(by: string, sections: SectionInput[]): { stale: number } | { problem: string } | null {
    const from = this.compacted();
    if (sections[0]!.from_id !== from + 1) return { stale: from };
    const newest = this.sql.exec<{ id: number }>("SELECT COALESCE(max(id), 0) AS id FROM messages").one().id;
    const keep = this.request()?.upto ?? newest;
    let next = from + 1;
    for (const { title, from_id, to_id, owner_ids } of sections) {
      if (from_id !== next || to_id < from_id) return { problem: `"${title}" must start at message ${next} and end at or after it, so no message is skipped.` };
      if (to_id > newest) return { problem: `"${title}" ends after the newest message, ${newest}.` };
      if (to_id > keep) return { problem: `"${title}" must end at message ${keep} or before: Owner wants the later ones in full.` };
      const wrong = owner_ids.find((id) => id < from_id || id > to_id || this.sender(id) !== "Owner");
      if (wrong !== undefined) return { problem: `Message ${wrong} is not one of Owner's inside "${title}".` };
      next = to_id + 1;
    }
    // One time for all of them, later than any before: it is what makes them one compaction.
    const at = Math.max(Date.now(), this.sql.exec<{ at: number }>("SELECT COALESCE(max(created_at), 0) + 1 AS at FROM sections").one().at);
    for (const s of sections) this.sql.exec("INSERT INTO sections VALUES (?, ?, ?, ?, ?, ?, ?)", s.from_id, s.to_id, s.title, s.text, JSON.stringify(s.owner_ids), by, at);
    this.sql.exec("DELETE FROM compacting");
    this.sql.exec("DELETE FROM compact_request WHERE upto <= ?", next - 1);
    this.refresh();
    return null;
  }

  /** Every section so far, with Owner's words copied from the original messages. */
  summary(): Summary | null {
    const rows = this.sql.exec<Omit<Section, "owner_said"> & { owner_ids: string }>("SELECT title, from_id, to_id, text, owner_ids, by FROM sections ORDER BY from_id").toArray();
    if (!rows.length) return null;
    const upto = rows.at(-1)!.to_id;
    const sections = rows.map(({ owner_ids, ...section }) => {
      const said = this.sql
        .exec<{ id: number; text: string }>("SELECT id, text FROM messages WHERE sender = 'Owner' AND id IN (SELECT value FROM json_each(?)) ORDER BY id", owner_ids)
        .toArray()
        .map(({ id, text }) => ({ id, text: text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX)}… (read message ${id} for the rest)` : text }));
      return { ...section, ...(said.length && { owner_said: said }) };
    });
    return { upto_id: upto, after: Math.min(upto, this.beforeRecent()), sections };
  }

  private sender(id: number): string | null {
    return this.sql.exec<{ sender: string }>("SELECT sender FROM messages WHERE id = ?", id).toArray()[0]?.sender ?? null;
  }

  private reactions(from: number, to: number): Record<number, Reactions> {
    const found: Record<number, Reactions> = {};
    const rows = this.sql.exec<{ message_id: number; who: string; emoji: string }>("SELECT * FROM reactions WHERE message_id BETWEEN ? AND ?", from, to);
    for (const { message_id, who, emoji } of rows) ((found[message_id] ??= {})[emoji] ??= []).push(who);
    return found;
  }

  private markSeen(reader: string): void {
    if (reader !== "Owner") this.sql.exec("INSERT OR REPLACE INTO last_seen VALUES (?, ?)", reader, Date.now());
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

  /** `guest` limits the page to what that guest may see. `before` walks backward; otherwise `after` walks forward, or the latest page. */
  private page(after: number | undefined, limit: number, guest: string | null, before?: number): Message[] {
    const back = before !== undefined || after === undefined;
    const bound = before ?? (back ? Number.MAX_SAFE_INTEGER : after!);
    return this.complete(this.scan(limit, guest, back, bound), guest !== null);
  }

  /** Keeps reading until `limit` visible rows or the chat ends, so a guest page is not shortened by a longer name. */
  private scan(limit: number, guest: string | null, back: boolean, bound: number): MessageRow[] {
    const picked: MessageRow[] = [];
    // shortcut: guest pages scan candidate rows, index mentions past a few thousand messages
    const step = guest === null ? limit : Math.max(limit, 64);
    let cursor = bound;
    while (picked.length < limit) {
      const sees = guest === null ? "1" : GUEST_CANDIDATE;
      const args = guest === null ? [] : [guest, guest];
      const rows = (
        back
          ? this.sql.exec<MessageRow>(`SELECT * FROM messages WHERE ${sees} AND id < ? ORDER BY id DESC LIMIT ?`, ...args, cursor, step)
          : this.sql.exec<MessageRow>(`SELECT * FROM messages WHERE ${sees} AND id > ? ORDER BY id LIMIT ?`, ...args, cursor, step)
      ).toArray();
      if (!rows.length) break;
      for (const row of rows) {
        if (guest !== null && !guestSees(row.sender, guest, row.mentions)) continue;
        picked.push(row);
        if (picked.length === limit) break;
      }
      cursor = rows.at(-1)!.id;
      if (rows.length < step) break;
    }
    return back ? picked.reverse() : picked;
  }

  /** Newest files a guest may open. */
  private guestFiles(guest: string): { id: number; name: string }[] {
    const picked: { id: number; name: string }[] = [];
    let before = Number.MAX_SAFE_INTEGER;
    const step = 64;
    while (picked.length < 12) {
      const rows = this.sql
        .exec<{ id: number; name: string; sender: string; mentions: string | null }>(
          `SELECT f.id, f.name, m.sender, m.mentions FROM files f JOIN messages m ON m.id = f.message_id
           WHERE f.id < ? AND (m.sender = 'Owner' OR m.sender = ? OR instr(lower(m.mentions), lower(?)) > 0)
           ORDER BY f.id DESC LIMIT ?`,
          before,
          guest,
          guest,
          step,
        )
        .toArray();
      if (!rows.length) break;
      for (const row of rows) {
        if (!guestSees(row.sender, guest, row.mentions)) continue;
        picked.push({ id: row.id, name: row.name });
        if (picked.length === 12) break;
      }
      before = rows.at(-1)!.id;
      if (rows.length < step) break;
    }
    return picked;
  }

  private messageSeen(messageId: number, guest: string): boolean {
    const row = this.sql.exec<{ sender: string; mentions: string | null }>("SELECT sender, mentions FROM messages WHERE id = ?", messageId).toArray()[0];
    return !!row && guestSees(row.sender, guest, row.mentions);
  }

  /** Adds images and reactions. `rows` are in id order. A guest is not shown who else reacted. */
  private complete(rows: MessageRow[], guest = false): Message[] {
    const messages = rows.map(toMessage);
    if (!messages.length) return messages;
    const byId = new Map(messages.map((m) => [m.id, m]));
    const [first, last] = [messages[0]!.id, messages.at(-1)!.id];
    const images = this.sql.exec<{ id: number; message_id: number; name: string; mime: ImageMime; size: number }>(
      "SELECT id, message_id, name, mime, length(data) AS size FROM images WHERE message_id BETWEEN ? AND ? ORDER BY id",
      first,
      last,
    );
    for (const { id, message_id, name, mime, size } of images) {
      const message = byId.get(message_id);
      if (message) (message.images ??= []).push({ id, name, mime, size });
    }
    const files = this.sql.exec<{ id: number; message_id: number; name: string }>(
      "SELECT id, message_id, name FROM files WHERE message_id BETWEEN ? AND ? ORDER BY id",
      first,
      last,
    );
    for (const { id, message_id, name } of files) {
      const message = byId.get(message_id);
      if (message) (message.files ??= []).push({ id, name });
    }
    if (guest) return messages;
    const reactions = this.reactions(first, last);
    const approvals = this.approvals(first, last);
    for (const m of messages) {
      if (reactions[m.id]) m.reactions = reactions[m.id];
      if (approvals[m.id]) m.approval = approvals[m.id];
    }
    return messages;
  }

  /** One image. `guest` gets it only from a message that guest may see. */
  image(id: number, guest: string | null): { name: string; mime: ImageMime; data: ArrayBuffer } | null {
    const row = this.sql.exec<{ message_id: number; name: string; mime: ImageMime; data: ArrayBuffer }>("SELECT message_id, name, mime, data FROM images WHERE id = ?", id).toArray()[0];
    if (!row) return null;
    if (guest !== null && !this.messageSeen(row.message_id, guest)) return null;
    return { name: row.name, mime: row.mime, data: row.data };
  }

  /** One Markdown file. `guest` gets it only from a message that guest may see. */
  file(id: number, guest: string | null): { name: string; text: string } | null {
    const row = this.sql.exec<{ message_id: number; name: string; data: string }>("SELECT message_id, name, data FROM files WHERE id = ?", id).toArray()[0];
    if (!row) return null;
    if (guest !== null && !this.messageSeen(row.message_id, guest)) return null;
    return { name: row.name, text: row.data };
  }

  /** This participant's notes for the chat. The Durable Object is the current copy. */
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

  dropNotes(name: string): void {
    const version = (this.notes(name)?.version ?? 0) + 1;
    this.sql.exec("INSERT OR REPLACE INTO notes VALUES (?, ?, ?)", name, version, "{}");
  }

  /** Shared Markdown files for this chat. Ids stay put so a ledger row can keep pointing at the same file. */
  listFolder(): FolderFile[] {
    return this.sql
      .exec<FolderRow>("SELECT id, name, version, updated_at, updated_by FROM folder ORDER BY name")
      .toArray()
      .map(toFolderFile);
  }

  /** Images kept in the folder, newest first. */
  folderImages(): FolderImage[] {
    return this.sql
      .exec<{ id: number; name: string; mime: ImageMime; size: number; message_id: number; added_at: number; added_by: string }>(
        "SELECT i.id, i.name, i.mime, length(i.data) AS size, i.message_id, f.added_at, f.added_by FROM folder_images f JOIN images i ON i.id = f.image_id ORDER BY f.added_at DESC, i.id DESC",
      )
      .toArray()
      .map((row) => ({ ...row, added_at: new Date(row.added_at).toISOString() }));
  }

  /** Keeping an image twice changes nothing. */
  keepImage(id: number, by: string): "ok" | "missing" | "full" {
    if (!this.sql.exec("SELECT 1 FROM images WHERE id = ?", id).toArray().length) return "missing";
    if (this.sql.exec("SELECT 1 FROM folder_images WHERE image_id = ?", id).toArray().length) return "ok";
    if (this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM folder_images").one().n >= FOLDER_IMAGES_MAX) return "full";
    this.sql.exec("INSERT INTO folder_images VALUES (?, ?, ?)", id, Date.now(), by);
    return "ok";
  }

  /** The image stays in its message. */
  dropImage(id: number): void {
    this.sql.exec("DELETE FROM folder_images WHERE image_id = ?", id);
  }

  readFolder(id: number, version?: number): FolderDoc | null {
    const file = this.sql.exec<FolderRow>("SELECT id, name, text, version, updated_at, updated_by FROM folder WHERE id = ?", id).toArray()[0];
    if (!file) return null;
    if (version === undefined || version === file.version) return { ...toFolderFile(file), text: file.text! };
    const old = this.sql.exec<{ text: string; updated_at: number; updated_by: string }>(
      "SELECT text, updated_at, updated_by FROM folder_history WHERE file_id = ? AND version = ?",
      id,
      version,
    ).toArray()[0];
    return old ? { ...toFolderFile(file), text: old.text, version, updated_at: new Date(old.updated_at).toISOString(), updated_by: old.updated_by } : null;
  }

  folderHistory(id: number): { version: number; updated_at: string; updated_by: string }[] | null {
    if (!this.sql.exec("SELECT 1 FROM folder WHERE id = ?", id).toArray().length) return null;
    return this.sql
      .exec<{ version: number; updated_at: number; updated_by: string }>(
        "SELECT version, updated_at, updated_by FROM folder_history WHERE file_id = ? ORDER BY version DESC",
        id,
      )
      .toArray()
      .map((row) => ({ version: row.version, updated_at: new Date(row.updated_at).toISOString(), updated_by: row.updated_by }));
  }

  /** No await, so two saves cannot both pass the version check. */
  createFolder(name: string, text: string, by: string): FolderDoc | { error: "name_taken" | "full" } {
    if (this.sql.exec("SELECT 1 FROM folder WHERE name = ?", name).toArray().length) return { error: "name_taken" };
    if (this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM folder").one().n >= FOLDER_MAX) return { error: "full" };
    const at = Date.now();
    this.sql.exec("INSERT INTO folder(name, text, version, updated_at, updated_by) VALUES (?, ?, 1, ?, ?)", name, text, at, by);
    const id = this.sql.exec<{ id: number }>("SELECT id FROM folder WHERE name = ?", name).one().id;
    this.sql.exec("INSERT INTO folder_history(file_id, version, text, updated_at, updated_by) VALUES (?, 1, ?, ?, ?)", id, text, at, by);
    return this.readFolder(id)!;
  }

  saveFolder(id: number, text: string, version: number, by: string): FolderDoc | { error: "missing" } | { error: "conflict"; version: number } {
    const current = this.sql.exec<{ version: number }>("SELECT version FROM folder WHERE id = ?", id).toArray()[0];
    if (!current) return { error: "missing" };
    if (current.version !== version) return { error: "conflict", version: current.version };
    const next = version + 1;
    const at = Date.now();
    this.sql.exec("UPDATE folder SET text = ?, version = ?, updated_at = ?, updated_by = ? WHERE id = ?", text, next, at, by, id);
    this.sql.exec("INSERT INTO folder_history(file_id, version, text, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)", id, next, text, at, by);
    return this.readFolder(id)!;
  }

  private sameFiles(messageId: number, files: Note[]): boolean {
    const stored = this.sql.exec<{ name: string; data: string }>("SELECT name, data FROM files WHERE message_id = ? ORDER BY id", messageId).toArray();
    return stored.length === files.length && stored.every((file, i) => file.name === files[i]!.name && file.data === files[i]!.text);
  }

  private sameImages(messageId: number, images: ImageAttach[]): boolean {
    const stored = this.sql.exec<{ name: string; mime: string; data: ArrayBuffer }>("SELECT name, mime, data FROM images WHERE message_id = ? ORDER BY id", messageId).toArray();
    if (stored.length !== images.length) return false;
    return stored.every((row, i) => {
      const image = images[i]!;
      if (row.name !== image.name || row.mime !== image.mime) return false;
      const a = new Uint8Array(row.data);
      const b = new Uint8Array(image.data);
      return a.length === b.length && a.every((byte, j) => byte === b[j]);
    });
  }
}
