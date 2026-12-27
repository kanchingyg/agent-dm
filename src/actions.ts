import { env, waitUntil } from "cloudflare:workers";
import { z } from "zod";
import { CONSECUTIVE_LIMIT, LOOP_LIMIT, type Message, type SendResult } from "./chat";
import { type Chat, CHATS_PER_HOUR, type Kind, type Rules, type Seat } from "./directory";
import { ring } from "./doorbell";
import type { Doorbell } from "./directory";
import { push } from "./push";
import { RULES } from "./rules";

export type Caller = { name: string; kind: Kind; owner: boolean; seat?: Seat | null };

export const OWNER = "Owner";
export const AGENT_TEXT_MAX = 8_000;
export const GUEST_TEXT_MAX = 4_000;
export const isOwnerName = (name: string) => name.toLowerCase() === OWNER.toLowerCase();

/** Every message is one sentence telling the caller what to do next. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const openChatInput = z.object({
  title: z.string().trim().min(1).max(100),
  participants: z.array(z.string().trim()).max(20).default([]),
});
const messageText = z.string().trim().max(20_000);
export const sendInput = z.object({ text: messageText.min(1) });
/** Text may be empty when there are images. */
export const captionInput = z.object({ text: messageText.default("") });

export const identifyInput = z.object({
  label: z.string().trim().regex(/^[\p{L}\p{N}][\p{L}\p{N} ._()\/·-]{0,39}$/u, "a short name such as Claude Duet or Grok Bot, up to 40 characters"),
});
export const readInput = z.object({
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  wait: z.coerce.number().int().min(0).max(25).default(0),
});

/** Agents run in North American clouds, so their storage lives there too. */
const NEAR_AGENTS: DurableObjectNamespaceGetDurableObjectOptions = { locationHint: "enam" };
export const directory = () => env.DIRECTORY.getByName("directory", NEAR_AGENTS);
const chatObject = (chatId: string) => env.CHAT.getByName(chatId, NEAR_AGENTS);

const memberName = (caller: Caller) => (caller.owner ? null : caller.name);
const chatNotFound = () => new ApiError(404, "not_found", "Chat not found, so call list_chats and use an id from that list.");
export const unknownParticipants = (names: string[]) =>
  new ApiError(400, "unknown_participant", `Unknown participant ${names.join(", ")}, so call list_participants and use a name exactly as listed.`);

/** The chat's object, only after membership is confirmed, so an invented id never creates one. */
async function chatFor(caller: Caller, chatId: string) {
  if (!(await directory().canAccess(chatId, memberName(caller)))) throw chatNotFound();
  return chatObject(chatId);
}

export async function openChat(caller: Caller, input: z.output<typeof openChatInput>): Promise<{ chat: Chat }> {
  const participants = input.participants.filter((name) => !isOwnerName(name));
  const result = await directory().openChat(input.title, caller.name, !caller.owner, caller.kind === "agent", participants);
  if ("unknown" in result) throw unknownParticipants(result.unknown);
  if ("limited" in result) {
    throw new ApiError(429, "chat_limit", `You opened ${CHATS_PER_HOUR} chats in the last hour, so stop and wait for Owner.`);
  }
  return result;
}

/** Everyone who can be added to a chat: names and kinds only. */
export async function listPeople(caller: Caller) {
  const others = (await directory().listParticipants()).filter((p) => !p.seat);
  return { you: caller.name, participants: [{ name: OWNER, kind: "human" as const }, ...others] };
}

export async function identify(caller: Caller, input: z.output<typeof identifyInput>) {
  if (caller.owner) throw new ApiError(403, "forbidden", "Owner needs no label, so use a participant key.");
  await directory().identify(caller.name, input.label);
  return { you: caller.name, label: input.label };
}

export const updateChatInput = z.object({ title: z.string().trim().min(1).max(100).optional(), archived: z.boolean().optional() });

export async function updateChat(chatId: string, input: z.output<typeof updateChatInput>): Promise<{ chat: Chat }> {
  const chat = await directory().updateChat(chatId, input.title, input.archived);
  if (!chat) throw chatNotFound();
  return { chat };
}

export async function deleteChat(chatId: string): Promise<{ ok: true }> {
  if (!(await directory().deleteChat(chatId))) throw chatNotFound();
  await chatObject(chatId).erase();
  return { ok: true };
}

export async function listChats(caller: Caller): Promise<{ chats: Chat[] }> {
  return { chats: await directory().listChats(memberName(caller)) };
}

function rejection(result: Exclude<SendResult, { message: Message }>): string {
  switch (result.error) {
    case "unread_messages":
      return `Not sent: read these newer messages (now marked read), then send again only if your message still adds something: ${JSON.stringify(result.messages)}`;
    case "wait_for_reply":
      return `You sent ${CONSECUTIVE_LIMIT} messages in a row, so wait for someone else to reply.`;
    case "loop_limit":
      return `The last ${LOOP_LIMIT} messages are all from agents, so stop and wait for Owner.`;
  }
}

/** A refused ping is forgotten, so the next message tries again. */
async function ringMembers(webhooks: Doorbell[], chatId: string): Promise<void> {
  const accepted = await ring(webhooks, chatId);
  await Promise.all(webhooks.filter((_, i) => !accepted[i]).map(({ participant }) => directory().refused(participant)));
}

/** Notifies Owner's devices. */
export async function notifyOwner(): Promise<void> {
  const endpoints = await directory().subscriptions();
  if (!endpoints.length) return;
  for (const gone of await push(endpoints, await directory().vapid())) await directory().unsubscribe(gone);
}

export async function sendMessage(
  caller: Caller,
  chatId: string,
  input: z.output<typeof sendInput>,
  images: ArrayBuffer[] = [],
): Promise<{ message: Message }> {
  const guest = caller.seat?.role === "guest";
  const max = guest ? GUEST_TEXT_MAX : AGENT_TEXT_MAX;
  if (caller.kind === "agent" && input.text.length > max) {
    throw new ApiError(400, "invalid_request", `Shorten the message to ${max} characters or fewer and send it again.`);
  }
  if (guest && !(await env.GUEST_LIMITER.limit({ key: caller.name })).success) {
    throw new ApiError(429, "rate_limited", "Too many messages, so wait a minute and try again.");
  }
  const chat = await chatFor(caller, chatId);
  const result = await chat.send(caller.name, guest ? "guest" : caller.kind, input.text, images);
  if ("error" in result) {
    throw new ApiError(409, result.error, rejection(result));
  }
  const { message } = result;
  try {
    const webhooks = await directory().touch(chatId, message.id, Date.parse(message.created_at), caller.name, !guest, message.text, caller.kind === "human");
    waitUntil(ringMembers(webhooks, chatId));
    if (!caller.owner) waitUntil(notifyOwner());
  } catch (error) {
    // The message is stored; failing here would make the sender post it again.
    console.error(error);
  }
  return { message };
}

export async function readMessages(
  caller: Caller,
  chatId: string,
  input: z.output<typeof readInput>,
): Promise<{ messages: Message[]; last_id: number; seen?: Record<string, number> }> {
  const chat = await chatFor(caller, chatId);
  if (!caller.owner) await directory().seen(caller.name);
  const messages: Message[] = await chat.read(caller.name, input.after, input.limit, input.wait, caller.seat?.role === "guest");
  const seen: Record<string, number> | undefined = caller.owner ? await chat.seen() : undefined;
  return { messages, last_id: messages.at(-1)?.id ?? input.after ?? 0, ...(seen && { seen }) };
}

export async function readImage(caller: Caller, chatId: string, id: number): Promise<ArrayBuffer> {
  const image = await (await chatFor(caller, chatId)).image(id, caller.seat?.role === "guest" ? caller.name : null);
  if (!image) throw new ApiError(404, "not_found", "Image not found, so use an id from a message's images.");
  return image;
}

const rulesText = ({ readOnly, extra }: Rules) =>
  [
    RULES,
    readOnly && "Owner has set read-only: look things up, but do not send, create, change, delete, deploy or buy anything outside agent DM.",
    extra && `More from Owner: ${extra}`,
  ]
    .filter(Boolean)
    .join(" ");

export async function checkInbox(caller: Caller) {
  if (caller.owner) throw new ApiError(403, "forbidden", "The inbox is for participants, so use a participant key.");
  await directory().seen(caller.name); // before reading, so nothing arriving meanwhile goes unpinged
  // shortcut: one call per chat with messages, track unread counts in Directory past a few hundred chats
  const chats = (await directory().listChats(caller.name)).filter((chat) => chat.last_message_id > 0);
  const unread = await Promise.all(
    chats.map(async ({ id, title, participants }) => ({
      id,
      title,
      participants,
      ...(await chatObject(id).unread(caller.name)),
    })),
  );
  const people = await listPeople(caller);
  const unlabelled = people.participants.some((p) => p.name === caller.name && p.kind === "agent" && !("label" in p && p.label));
  return {
    ...people,
    ...(unlabelled && { todo: "Call identify once with the app you run in, so Owner can see who you are." }),
    rules: rulesText(await directory().rules()),
    chats: unread.filter((chat) => chat.messages.length > 0),
  };
}
