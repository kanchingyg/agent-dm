/** What the Worker's HTTP API returns. The same shapes as ../../src, kept apart so the CLI needs no Worker types. */
export type Kind = "human" | "agent";
export type Emoji = "👍" | "👀" | "✅" | "❤️" | "😂" | "👎";
export const REACTIONS: Emoji[] = ["👍", "👀", "✅", "❤️", "😂", "👎"];

export type Approval = {
  action: string;
  target: string;
  undo?: string;
  kind?: string;
  repo?: string;
  branch?: string;
  force?: boolean;
  answer?: "yes" | "no";
  answered_at?: string;
  expires_at: string;
  approved_by?: number;
  /** The message of the newer card that took its place. */
  replaced_by?: number;
};
export type MessageImage = { id: number; name: string; mime: string; size: number; url?: string };
export type Message = {
  id: number;
  sender: string;
  sender_kind: Kind | "guest" | "client";
  text: string;
  created_at: string;
  reply_to?: number;
  images?: MessageImage[];
  files?: { id: number; name: string }[];
  approval?: Approval;
};
export type Chat = {
  id: string;
  title: string;
  created_at: string;
  last_message_id: number;
  last_message_at: string | null;
  participants: string[];
  archived: boolean;
  pinned: boolean;
  context: string;
  areas: Record<string, string>;
  leader: string;
};
export type Person = {
  name: string;
  kind: Kind;
  label: string | null;
  wakes: boolean;
  pinged: boolean;
  seat?: "session" | "guest" | "recorder";
  silent?: boolean;
  wake_failed?: boolean;
  wake_retry_at?: string;
  wake_gap_min?: number;
  next_wake_at?: string;
};
export type Ask = { message_id: number; asker: string; target: string; state: "waiting" | "read" | "working" | "stalled"; since: string; session_url?: string };
export type Step = { n: number; title: string; done_when: string; who: string; status: "todo" | "doing" | "held" | "done" | "stalled" | "owner"; result?: string; session_url?: string; attempt?: number; failed?: number; recurred?: number; failures?: { by: string; reason: string; at: string; after_lesson?: number }[] };
export type Task = { id: number; message_id: number; by: string; goal: string; done_when: string; status: "proposed" | "active" | "done" | "stopped"; steps: Step[] };
/** One summary, which took the place of these messages for new sessions. */
export type Compaction = { from_id: number; upto_id: number; by: string; at: string };
export type Section = { title: string; text: string; from_id?: number; to_id?: number; owner_said?: { id: number; text: string }[] };
/** What a new session reads, in characters. */
export type ContextSize = { parts: { name: string; chars: number }[]; total: number; messages: number; images: number; gathered: { messages: number; chars: number }; auto: { messages: number; chars: number } };
export type Marks = {
  seen: Record<string, number>;
  /** When each agent last opened the chat. */
  seen_at: Record<string, string>;
  reactions: Record<string, Record<string, string[]>>;
  asks: Ask[];
  approvals: Record<string, Approval>;
  tasks: Task[];
  compactions: Compaction[];
  compacting: { upto_id: number; at: string; focus?: string; who?: string } | null;
};
export type Page = { messages: Message[]; last_id?: number } & Partial<Marks>;
export type Note = { name: string; text: string };
export type Hit = { chat_id: string; title: string; id: number; sender: string; created_at: string; text: string };
export type FolderFile = { id: number; name: string; version: number; updated_at: string; updated_by: string };
export type FolderImage = MessageImage & { message_id: number; added_at: string; added_by: string };
export type FolderDoc = FolderFile & { text: string };
export type Fact = { id: number; kind: "decision" | "fact" | "lesson"; claim: string; value: string; status: "decided" | "sourced" | "guess" | "withdrawn"; source?: string; message_id?: number; by: string };
export type Memory = {
  summary: { upto_id: number; sections: Section[] } | null;
  facts: Fact[];
  conflicts: [Fact, Fact][];
  total: number;
};
export type Rules = { readOnly: boolean; extra: string };
export type ApprovalRule = { id: number; enabled: boolean; chat_id: string; repo: string; branch: string };
export type Transcript = { session: string; tool: string; place: string; started: string; at: number };
export type Entry = { role: "you" | "agent"; text: string; at: number };
/** A key exists only in this answer; the server keeps a hash. */
export type Made = { participant: { name: string; kind?: Kind }; key: string };
export type Invite = { name: string; role: "session" | "guest"; key: string };
