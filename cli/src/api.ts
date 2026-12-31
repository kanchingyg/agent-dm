import { cleanAll, clean } from "./clean";
import type { ApprovalRule, Chat, ContextSize, Emoji, Entry, FolderDoc, FolderFile, FolderImage, Hit, Invite, Kind, Made, Memory, Message, Note, Page, Person, Rules, Transcript } from "./types";

/** `status` is 0 when the server was not reached. The message is always fit to show, and never holds the key. */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

type Options = { method?: string; body?: unknown; signal?: AbortSignal; timeout?: number };
const seg = encodeURIComponent;

/** Everything Owner can do, one method per route. The key is private and goes only into the header. */
export class Api {
  readonly #key: string;
  readonly origin: string;

  constructor(url: string, key: string, private readonly fetcher: typeof fetch = fetch) {
    this.origin = new URL(url).origin;
    this.#key = key;
  }

  async #raw(path: string, { method = "GET", body, signal, timeout = 40_000 }: Options = {}): Promise<Response> {
    const plain = body instanceof FormData || body instanceof Blob;
    const limit = AbortSignal.timeout(timeout);
    let response: Response;
    try {
      response = await this.fetcher(this.origin + path, {
        method,
        redirect: "error", // a redirect could carry the key to another host
        headers: { Authorization: `Bearer ${this.#key}`, ...(body !== undefined && !plain && { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : plain ? (body as Blob | FormData) : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
    } catch {
      throw new ApiError(0, signal?.aborted ? "aborted" : "offline", "Could not reach the server.");
    }
    if (response.ok) return response;
    const data = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
    const message = clean(data?.error?.message ?? `Request failed (${response.status}).`).replaceAll(this.#key, "[key]");
    throw new ApiError(response.status, data?.error?.code ?? "failed", message);
  }

  async #json<T>(path: string, options?: Options): Promise<T> {
    const response = await this.#raw(path, options);
    try {
      return cleanAll((await response.json()) as T);
    } catch {
      throw new ApiError(options?.signal?.aborted ? 0 : response.status, options?.signal?.aborted ? "aborted" : "failed", "The server sent something unreadable.");
    }
  }

  // Chats
  chats = async () => (await this.#json<{ chats: Chat[] }>("/api/chats")).chats;
  createChat = async (title: string, participants: string[]) => (await this.#json<{ chat: Chat }>("/api/chats", { method: "POST", body: { title, participants } })).chat;
  updateChat = async (id: string, body: Partial<Pick<Chat, "title" | "archived" | "context" | "pinned" | "leader">>) =>
    (await this.#json<{ chat: Chat }>(`/api/chats/${seg(id)}`, { method: "PATCH", body })).chat;
  deleteChat = (id: string) => this.#json(`/api/chats/${seg(id)}`, { method: "DELETE" });
  search = async (query: string, signal?: AbortSignal) => (await this.#json<{ hits: Hit[] }>(`/api/search?q=${seg(query.slice(0, 100))}`, { signal })).hits;

  // Messages
  messages = (id: string, query: { after?: number; before?: number; limit?: number; wait?: number } = {}, signal?: AbortSignal) =>
    this.#json<Page>(`/api/chats/${seg(id)}/messages?${new URLSearchParams(Object.entries(query).map(([k, v]): [string, string] => [k, String(v)]))}`, { signal });
  /** Sending again with the same `client` within a day returns the first message instead of posting it twice. */
  async send(id: string, { text, reply, images = [], files = [], client = crypto.randomUUID() }: { text: string; reply?: number; images?: Uint8Array[]; files?: Note[]; client?: string }): Promise<Message> {
    let body: unknown = { text, ...(reply && { reply_to: reply }), client_id: client };
    if (images.length || files.length) {
      const form = new FormData();
      form.append("text", text);
      form.append("client_id", client);
      if (reply) form.append("reply_to", String(reply));
      for (const image of images) form.append("images", new Blob([image as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }), "image.jpg");
      for (const file of files) form.append("files", new Blob([file.text], { type: "text/markdown" }), file.name);
      body = form;
    }
    return (await this.#json<{ message: Message }>(`/api/chats/${seg(id)}/messages`, { method: "POST", body })).message;
  }
  react = (id: string, message: number, emoji: Emoji | null) => this.#json(`/api/chats/${seg(id)}/messages/${message}/reaction`, { method: "PUT", body: { emoji } });
  answer = (id: string, message: number, yes: boolean) => this.#json(`/api/chats/${seg(id)}/messages/${message}/approval`, { method: "PUT", body: { yes } });
  resend = async (id: string, message: number) => (await this.#json<{ message: Message }>(`/api/chats/${seg(id)}/messages/${message}/approval/resend`, { method: "POST" })).message;
  changeTask = (id: string, task: number, action: "retry" | "stop") => this.#json(`/api/chats/${seg(id)}/tasks/${task}`, { method: "POST", body: { action } });
  nudge = async (id: string, name: string) => (await this.#json<{ delivered: boolean }>(`/api/chats/${seg(id)}/nudge`, { method: "POST", body: { name } })).delivered;
  titles = (id: string) => this.#json<{ titles: Record<string, string>; more: boolean }>(`/api/chats/${seg(id)}/titles`, { method: "POST" });
  image = async (id: string, image: number) => new Uint8Array(await (await this.#raw(`/api/chats/${seg(id)}/images/${image}`)).arrayBuffer());
  file = async (id: string, file: number) => clean(await (await this.#raw(`/api/chats/${seg(id)}/files/${file}`)).text());

  // Memory and folder
  memory = (id: string) => this.#json<Memory>(`/api/chats/${seg(id)}/memory`);
  contextSize = (id: string) => this.#json<ContextSize>(`/api/chats/${seg(id)}/context`);
  /** Who was woken to summarise, or null when the next agent that answers will. */
  compact = async (id: string, body: { note: string; agent?: string; since: string }) => (await this.#json<{ who: string | null }>(`/api/chats/${seg(id)}/compact`, { method: "POST", body })).who;
  undoCompact = (id: string, from: number) => this.#json(`/api/chats/${seg(id)}/summary?from_id=${from}`, { method: "DELETE" });
  folder = async (id: string) => {
    const { files, images = [] } = await this.#json<{ files: FolderFile[]; images?: FolderImage[] }>(`/api/chats/${seg(id)}/folder`);
    return { files, images };
  };
  keepImage = (id: string, image: number) => this.#json(`/api/chats/${seg(id)}/folder/images/${image}`, { method: "PUT" });
  dropImage = (id: string, image: number) => this.#json(`/api/chats/${seg(id)}/folder/images/${image}`, { method: "DELETE" });
  folderFile = (id: string, file: number, version?: number) => this.#json<FolderDoc>(`/api/chats/${seg(id)}/folder/${file}${version ? `?version=${version}` : ""}`);
  folderHistory = async (id: string, file: number) => (await this.#json<{ history: FolderFile[] }>(`/api/chats/${seg(id)}/folder/${file}/history`)).history;
  createFolderFile = (id: string, note: Note) => this.#json<FolderDoc>(`/api/chats/${seg(id)}/folder`, { method: "POST", body: note });
  /** A 409 means someone else saved since `version`. */
  saveFolderFile = (id: string, file: number, text: string, version: number) => this.#json<FolderDoc>(`/api/chats/${seg(id)}/folder/${file}`, { method: "PUT", body: { text, version } });

  // People, keys and pings
  people = async () => (await this.#json<{ participants: Person[] }>("/api/participants")).participants;
  createPerson = (name: string, kind: Kind, label?: string) => this.#json<Made>("/api/participants", { method: "POST", body: { name, kind, ...(label && { label }) } });
  newKey = (name: string) => this.#json<Made>(`/api/participants/${seg(name)}/key`, { method: "POST" });
  removePerson = (name: string) => this.#json(`/api/participants/${seg(name)}`, { method: "DELETE" });
  setWebhook = (name: string, url: string, token: string) => this.#json<{ delivered: boolean }>(`/api/participants/${seg(name)}/webhook`, { method: "PUT", body: { url, token } });
  removeWebhook = (name: string) => this.#json(`/api/participants/${seg(name)}/webhook`, { method: "DELETE" });
  removeFromChat = async (id: string, name: string) => (await this.#json<{ chat: Chat }>(`/api/chats/${seg(id)}/participants/${seg(name)}`, { method: "DELETE" })).chat;
  addToChat = async (id: string, name: string) => (await this.#json<{ chat: Chat }>(`/api/chats/${seg(id)}/participants`, { method: "POST", body: { name } })).chat;
  setArea = async (id: string, name: string, area: string) => (await this.#json<{ chat: Chat }>(`/api/chats/${seg(id)}/areas`, { method: "PUT", body: { name, area } })).chat;
  invite = (id: string, name: string, role: Invite["role"]) => this.#json<Invite>(`/api/chats/${seg(id)}/invites`, { method: "POST", body: { name, role } });

  // Rules, sessions and voice
  rules = () => this.#json<Rules>("/api/rules");
  setRules = (rules: Rules) => this.#json<Rules>("/api/rules", { method: "PUT", body: rules });
  approvalRules = async () => (await this.#json<{ rules: ApprovalRule[] }>("/api/approval-rules")).rules;
  addApprovalRule = (rule: Pick<ApprovalRule, "chat_id" | "repo" | "branch">) => this.#json<ApprovalRule>("/api/approval-rules", { method: "POST", body: rule });
  setApprovalRule = (id: number, rule: Partial<Omit<ApprovalRule, "id">>) => this.#json<ApprovalRule>(`/api/approval-rules/${id}`, { method: "PUT", body: rule });
  removeApprovalRule = (id: number) => this.#json(`/api/approval-rules/${id}`, { method: "DELETE" });
  transcripts = async () => (await this.#json<{ sessions: Transcript[] }>("/api/transcripts")).sessions;
  transcript = async (session: string) => (await this.#json<{ entries: Entry[] }>(`/api/transcripts/${seg(session)}`)).entries;
  recorder = async () => (await this.#json<{ key: string }>("/api/recorder", { method: "POST" })).key;
  /** `on` means the key works; `saved` that there is one. */
  voice = () => this.#json<{ on: boolean; saved?: boolean }>("/api/voice");
  setVoiceKey = (key: string) => this.#json("/api/voice", { method: "PUT", body: { key } });
  /** Throws with code `voice_off` when a speech key is missing or refused. */
  transcribe = async (audio: Uint8Array, type: "audio/mp4" | "audio/wav") =>
    (await this.#json<{ text: string }>("/api/transcribe", { method: "POST", body: new Blob([audio as Uint8Array<ArrayBuffer>], { type }) })).text;
}

/** An error in words fit to show. Unknown errors never show their own text, which could hold anything. */
export class Notice extends Error {}
export const describe = (error: unknown): string => (error instanceof ApiError || error instanceof Notice ? error.message : "Something failed. Try again.");
