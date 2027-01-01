import chalk from "chalk";
import { basename, resolve } from "node:path";
import { type Api, ApiError, Notice } from "./api";
import { clean, fold, snippet, unlabeled } from "./clean";
import { chatMarkdown } from "./export";
import { pad, width } from "./lines";
import { Usage } from "./login";
import { forgetShots, type Prefs } from "./store";
import { when } from "./time";
import type { Chat, Message, Note } from "./types";

const bold = (text: string) => (process.stdout.isTTY ? chalk.bold(text) : text);
const dim = (text: string) => (process.stdout.isTTY ? chalk.dim(text) : text);
const json = (value: unknown) => JSON.stringify(value, null, 2);

/** The chat with this id or title, or the only one whose title has these words. */
export function findChat(chats: Chat[], wanted: string): Chat {
  const byId = chats.find((chat) => chat.id === wanted);
  if (byId) return byId;
  const words = fold(wanted);
  if (!words) throw new Usage("Name a chat.");
  const same = chats.filter((chat) => fold(chat.title) === words);
  const found = same.length ? same : chats.filter((chat) => fold(chat.title).includes(words));
  if (found.length === 1) return found[0]!;
  if (!found.length) throw new Notice("No chat has that name. See them all: agentdm chats --all");
  const more = found.length > 8 ? `, and ${found.length - 8} more` : "";
  throw new Notice(`${found.length} chats have that name: ${found.slice(0, 8).map((chat) => `${snippet(chat.title)} (${chat.id})`).join(", ")}${more}. Use more of the name, or the id.`);
}

/** The named chat, else the one last open in the app, else the most recent. */
export function pickChat(chats: Chat[], prefs: Prefs, wanted?: string): Chat {
  if (wanted !== undefined) return findChat(chats, wanted);
  const time = (chat: Chat) => chat.last_message_at ?? chat.created_at;
  const chat = chats.find((one) => one.id === prefs.place) ?? chats.filter((one) => !one.archived).sort((a, b) => time(b).localeCompare(time(a)))[0];
  if (!chat) throw new Notice("There are no chats yet. Start one in the app: agentdm");
  return chat;
}

export async function chatsText(api: Api, { all = false, asJson = false } = {}): Promise<string> {
  const chats = (await api.chats()).filter((chat) => all || !chat.archived);
  if (asJson) return json(chats);
  if (!chats.length) return "No chats.";
  const size = Math.min(40, Math.max(...chats.map((chat) => width(snippet(chat.title)))));
  return chats.map((chat) => {
    const notes = [when(chat.last_message_at ?? chat.created_at), chat.pinned && "pinned", chat.archived && "archived"].filter(Boolean).join(", ");
    return `${bold(pad(snippet(chat.title), size))}  ${dim(`${chat.id}  ${notes}`)}`;
  }).join("\n");
}

function messageText(message: Message): string {
  const { approval } = message;
  const answer = approval && ((approval.replaced_by ? "replaced by a newer card" : approval.answer) ?? (Date.parse(approval.expires_at) < Date.now() ? "expired" : "waiting for you, answer in the app"));
  return [
    `${bold(message.sender)} ${dim(`· ${when(message.created_at)} · #${message.id}${message.reply_to ? ` · reply to #${message.reply_to}` : ""}`)}`,
    unlabeled(message),
    approval && `[Yes or No: ${approval.action} · ${approval.target} · ${answer}]`,
    ...(message.images ?? []).map((image) => `[image ${image.name} ${Math.max(1, Math.round(image.size / 1024))} KB · ${image.url ?? `/api/chats/.../images/${image.id}`}]`),
    message.files?.length && `[${message.files.map((file) => file.name).join(", ")}]`,
  ].filter(Boolean).join("\n");
}

export async function readText(api: Api, prefs: Prefs, { chat: wanted, count = 20, asJson = false }: { chat?: string; count?: number; asJson?: boolean } = {}): Promise<string> {
  const chat = pickChat(await api.chats(), prefs, wanted);
  // Never with `after`: it tells the server Owner has seen the chat, and the phone would stay silent.
  const page = await api.messages(chat.id, { limit: count });
  const messages = page.messages.map((message) => (page.approvals?.[message.id] ? { ...message, approval: page.approvals[message.id] } : message));
  if (asJson) return json(messages);
  return [bold(chat.title), ...(messages.length ? messages.map(messageText) : ["No messages yet."])].join("\n\n");
}

export async function searchText(api: Api, words: string): Promise<string> {
  if (!words.trim()) throw new Usage("Say what to look for: agentdm search words");
  const hits = await api.search(words.trim());
  return hits.map((hit) => `${bold(snippet(hit.title))} ${dim(`· ${hit.sender} · ${when(hit.created_at)} · #${hit.id}`)}\n${snippet(unlabeled(hit), 200)}`).join("\n\n") || "Nothing found.";
}

export const exportText = async (api: Api, prefs: Prefs, wanted?: string): Promise<string> => (await chatMarkdown(api, pickChat(await api.chats(), prefs, wanted))).trimEnd();

/** The same limits as the web app and the server. */
async function readNote(path: string): Promise<Note> {
  const name = basename(path).replace(/\.markdown$/i, ".md");
  if (!/\.md$/i.test(name)) throw new Usage(`${clean(name)} is not a Markdown file. Use --file for .md and --image for images.`);
  const text = await Bun.file(path).text().catch(() => {
    throw new Notice(`Could not read ${clean(name)}. Check the path.`);
  });
  if (text.length > 80_000) throw new Notice(`${clean(name)} is too long.`);
  return { name, text };
}

/** Images made ready as the app does it, without touching the drafts the app keeps. */
async function readImages(api: Api, prefs: Prefs, paths: string[]): Promise<Uint8Array[]> {
  const [{ Model }, { Session }, { attach }] = await Promise.all([import("./model"), import("./session"), import("./mac/media")]);
  const model = new Model(api, { ...prefs, drafts: { ...prefs.drafts } });
  model.keep = model.keepNow = () => {};
  const session = new Session(model, "agentdm send"); // no chat has this id, so no draft is found or kept
  model.panes = [session];
  try {
    await attach(session, paths.map((path) => resolve(path)));
    if (session.shots.length !== paths.length) throw new Notice(model.status.text || "Could not read every image. Nothing was sent.");
    return await Promise.all(session.shots.map((shot) => Bun.file(shot.path).bytes()));
  } finally {
    model.say(""); // stops its timer
    forgetShots(session.shots);
  }
}

export async function sendText(api: Api, prefs: Prefs, { chat: wanted, text, reply, files = [], images = [] }: { chat?: string; text: string; reply?: number; files?: string[]; images?: string[] }): Promise<string> {
  const body = clean(text).trimEnd();
  if (!body.trim() && !files.length && !images.length) throw new Usage('Say what to send: agentdm send "Hello"');
  if (files.length > 3) throw new Usage("Up to 3 Markdown files per message.");
  const notes = await Promise.all(files.map(readNote));
  const chat = pickChat(await api.chats(), prefs, wanted);
  const shots = images.length ? await readImages(api, prefs, images) : [];
  try {
    const { id } = await api.send(chat.id, { text: body, reply, files: notes, images: shots });
    return `Sent to ${snippet(chat.title)} (#${id}).`;
  } catch (error) {
    // Never sent again by itself: it may have arrived.
    if (error instanceof ApiError && error.status === 0) throw new Notice("The server did not answer, so the message may or may not have arrived. Check with agentdm read before you send it again.");
    throw error;
  }
}
