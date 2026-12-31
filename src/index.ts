import { noticeAllows } from "./push";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  answerApproval,
  resendApproval,
  answerInput,
  changeTask,
  areaInput,
  ApiError,
  type Caller,
  addClient,
  clientInput,
  clientPatch,
  me,
  setClient,
  captionInput,
  failStep,
  finishStep,
  inboxInput,
  proposeLeader,
  proposeTask,
  checkInbox,
  deleteChat,
  updateChat,
  updateChatInput,
  identify,
  identifyInput,
  directory,
  isOwnerName,
  listChats,
  createFolder,
  folderCreateInput,
  folderHistory,
  folderSaveInput,
  listFacts,
  listFolder,
  listPeople,
  memory,
  readFolder,
  notifyOwner,
  nudge,
  OWNER,
  openChat,
  openChatInput,
  react,
  reactInput,
  readFile,
  saveFolder,
  setFolderImage,
  readImageRecord,
  readInput,
  readMessages,
  readSection,
  sectionInput,
  waitOwner,
  readParticipantIcon,
  retryStep,
  uploadIcon,
  sessionInput,
  sessionStore,
  saveFact,
  saveSummary,
  undoSummary,
  compactNow,
  search,
  setArea,
  turnTitles,
  sendInput,
  sendMessage,
  settleFact,
  unknownParticipants,
} from "./actions";
import { compactInput, summaryInput, undoInput } from "./compact";
import { contextSize } from "./context";
import { factInput, listFactsInput, settleInput } from "./facts";
import { isForm, readForm } from "./images";
import { isIconForm, readIconForm } from "./icons";
import { searchInput } from "./search";
import { dropSession } from "./session";
import { createServer } from "./mcp";
import { failInput, finishInput, leaderInput, retryInput, taskAction, taskInput, waitOwnerInput } from "./tasks";
import { hookInput, record } from "./transcripts";
import { keyRefused, refusal, transcribe } from "./transcribe";

export { Chat } from "./chat";
export { Directory } from "./directory";

const participantInput = z.object({
  name: z.string().trim().regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u, "use letters, numbers, spaces and . _ - only, up to 40"),
  kind: z.enum(["human", "agent"]),
  label: identifyInput.shape.label.optional(), // the app, until the agent says so itself
});
const webhookInput = z.object({ url: z.url({ protocol: /^https$/ }).max(2_000), token: z.string().trim().min(1).max(500) });
// Letters and digits only past an optional gsk_, so an admin, agent or other company's key is never sent to a speech service.
const voiceInput = z.object({
  key: z.string().trim().max(200).regex(/^(gsk_)?[A-Za-z0-9]{20,}$/, "paste a Mistral key, or a Groq key starting gsk_"),
});
const rulesInput = z.object({ readOnly: z.boolean(), extra: z.string().trim().max(1_000) });
const approvalRuleInput = z.object({
  chat_id: z.string().trim().min(1).max(80),
  repo: z.string().trim().min(1).max(200),
  branch: z.string().trim().min(1).max(100),
  enabled: z.boolean().optional(),
});
const approvalRulePatch = approvalRuleInput.partial();
const pushInput = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2_000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }).optional(),
});
/** What a notification sends back: Yes or No on its card, or a written reply. */
const noticeInput = z.object({
  token: z.string().max(100),
  chat_id: z.string().min(1).max(80),
  message_id: z.number().int().positive(),
  answer: z.union([z.object({ yes: z.boolean() }).strict(), z.object({ text: z.string().trim().min(1).max(20_000) }).strict()]),
});
const memberInput = z.object({ name: z.string().trim().min(1) });
const guestInput = clientInput.extend({ name: participantInput.shape.name });
const inviteInput = z.object({ name: participantInput.shape.name, role: z.enum(["session", "guest"]) });

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const errorResponse = (error: ApiError) => json({ error: { code: error.code, message: error.message } }, error.status);
const notFound = () => new ApiError(404, "not_found", "Nothing is here, so check the address and method.");

const sha256 = (value: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
const hex = (bytes: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
const KEY_SHAPE = /^adm_[0-9a-f]{64}$/;
const newKey = () => `adm_${hex(crypto.getRandomValues(new Uint8Array(32)))}`;

/** `admin` is false on /mcp, so ADMIN_KEY never ends up in a URL. */
async function authenticate(key: string | undefined, env: Env, admin: boolean): Promise<Caller> {
  if (key) {
    const hash = await sha256(key);
    if (admin && env.ADMIN_KEY && crypto.subtle.timingSafeEqual(hash, await sha256(env.ADMIN_KEY))) {
      return { name: OWNER, kind: "human", owner: true };
    }
    // Anything not shaped like a key we issued is rejected without touching storage.
    if (KEY_SHAPE.test(key)) {
      const participant = await directory().authenticate(hex(hash));
      const until = participant?.seat?.expires_at;
      if (until && until <= Date.now()) throw new ApiError(401, "expired", "This key ended, so ask Owner for a new one.");
      if (participant) return { ...participant, owner: false };
    }
  }
  throw new ApiError(401, "unauthorized", "Your key is missing or wrong, so ask Owner for a valid one.");
}

const bearer = (request: Request) => /^Bearer\s+(\S+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ");
  throw new ApiError(400, "invalid_request", `Fix this and try again (${problems}).`);
}

async function body<T extends z.ZodType>(request: Request, schema: T): Promise<z.output<T>> {
  const value = await request.json().catch(() => {
    throw new ApiError(400, "invalid_request", "Send the body as valid JSON and try again.");
  });
  return parse(schema, value);
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new ApiError(400, "invalid_request", "Fix the URL encoding and try again.");
  }
}

function ownerOnly(caller: Caller) {
  if (!caller.owner) throw new ApiError(403, "forbidden", "Only Owner can do this, so ask Owner to.");
}

const seatOnly = () => new ApiError(403, "forbidden", "This key only works for the one thing it was made for.");

/** An invited session reaches its own chat's messages, the recorder reaches the transcript intake, nothing else. */
function seatGate(request: Request, url: URL, caller: Caller) {
  const { seat } = caller;
  if (!seat) return;
  const route = `${request.method} ${url.pathname}`;
  const chat = `/api/chats/${seat.chat_id}`;
  if (route === "GET /api/me") return;
  const allowed =
    seat.role === "recorder"
      ? route === "POST /api/transcript"
      : route === `GET ${chat}/messages` || route === `POST ${chat}/messages` || route.startsWith(`GET ${chat}/images/`) || route.startsWith(`GET ${chat}/files/`) || (!seat.weight && (request.method === "GET" || request.method === "PUT") && url.pathname === "/api/session");
  if (!allowed) throw seatOnly();
}

/** Answers from a notification. Its token stands in for Owner's key, for that one message only. */
async function answerNotice(request: Request, env: Env): Promise<Response> {
  const { token, chat_id, message_id, answer } = await body(request, noticeInput);
  if (!env.ADMIN_KEY || !(await noticeAllows(env.ADMIN_KEY, token, chat_id, message_id))) throw new ApiError(401, "unauthorized", "This notification is too old to answer, so open the chat.");
  const owner: Caller = { name: OWNER, kind: "human", owner: true };
  if ("yes" in answer) return json(await answerApproval(owner, chat_id, message_id, answer.yes));
  return json(await sendMessage(owner, chat_id, parse(sendInput, { text: answer.text, reply_to: message_id })), 201);
}

async function api(request: Request, url: URL, caller: Caller, env: Env, ctx: ExecutionContext): Promise<Response> {
  seatGate(request, url, caller);
  const route = `${request.method} ${url.pathname}`;

  if (route === "POST /api/transcript") {
    if (!caller.owner && caller.seat?.role !== "recorder") throw seatOnly();
    return json(await record(await body(request, hookInput)));
  }
  if (route === "GET /api/me") return json(await me(caller));
  if (url.pathname === "/api/guests") {
    ownerOnly(caller);
    if (request.method === "GET") return json({ guests: (await directory().listParticipants()).flatMap(({ name, client }) => (client ? [{ name, ...client }] : [])) });
    if (request.method === "POST") {
      const { name, ...input } = await body(request, guestInput);
      const key = newKey();
      const { chat, expires_at } = await addClient(name, input, hex(await sha256(key)));
      // The key goes after #, which browsers never send to a server.
      return json({ name, key, chat, expires_at, join_url: `${url.origin}/guest#join=${key}` }, 201);
    }
  }
  const guest = /^\/api\/guests\/([^/]+)$/.exec(url.pathname);
  if (guest && request.method === "PATCH") {
    ownerOnly(caller);
    return json(await setClient(decode(guest[1]!), await body(request, clientPatch)));
  }
  if (route === "GET /api/transcripts") return json({ sessions: await directory().transcripts() });
  const transcript = /^\/api\/transcripts\/([^/]+)$/.exec(url.pathname);
  if (transcript && request.method === "GET") return json({ entries: await directory().transcript(decode(transcript[1]!)) });
  if (route === "POST /api/recorder") {
    ownerOnly(caller);
    const key = newKey();
    if (!(await directory().setRecorder(hex(await sha256(key))))) {
      throw new ApiError(409, "name_taken", "A participant is already called Recorder, so rename it first.");
    }
    return json({ key }, 201);
  }
  const invite = /^\/api\/chats\/([^/]+)\/invites$/.exec(url.pathname);
  if (invite && request.method === "POST") {
    ownerOnly(caller);
    const { name, role } = await body(request, inviteInput);
    const key = newKey();
    const result = isOwnerName(name) ? "name_taken" : await directory().invite(decode(invite[1]!), name, role, hex(await sha256(key)));
    if (result === "no_chat") throw notFound();
    if (result === "name_taken") throw new ApiError(409, "name_taken", "That name is taken, so choose another.");
    if (result === "has_history") {
      throw new ApiError(409, "has_history", "Start a new chat for a guest, so what was said before stays private.");
    }
    return json({ name, role, key }, 201);
  }
  const seat = /^\/api\/participants\/([^/]+)$/.exec(url.pathname);
  if (seat && request.method === "DELETE") {
    ownerOnly(caller);
    const name = decode(seat[1]!);
    const chats = (await directory().listChats(name)).map((chat) => chat.id);
    if (!(await directory().removeParticipant(name))) throw notFound();
    await dropSession(name, chats);
    return json({ ok: true });
  }

  if (route === "POST /api/identify") return json(await identify(caller, await body(request, identifyInput)));
  if (route === "POST /api/icon") {
    if (!isIconForm(request)) throw new ApiError(400, "invalid_request", "Send the icon as multipart form data with field `icon`.");
    return json(await uploadIcon(caller, await readIconForm(request)), 201);
  }
  const iconPath = /^\/api\/icons\/([^/]+)$/.exec(url.pathname);
  if (iconPath && request.method === "GET") {
    const { mime, data, icon_at } = await readParticipantIcon(caller, decode(iconPath[1]!));
    return new Response(data, {
      headers: {
        "Content-Type": mime,
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        ETag: `"${icon_at}"`,
        Vary: "Authorization",
      },
    });
  }
  if (route === "GET /api/directory") return json(await listPeople(caller));
  // A key pasted in the app wins over the Worker secret, so a bad secret can be replaced from a phone.
  const voiceKey = async () => (await directory().voiceKey()) ?? env.GROQ_API_KEY;
  if (route === "POST /api/transcribe") {
    ownerOnly(caller);
    return json(await transcribe(request, await voiceKey()));
  }
  if (route === "GET /api/voice") {
    ownerOnly(caller);
    // A key that no longer works counts as off, so the app asks for one before anybody talks.
    const key = await voiceKey();
    return json({ on: Boolean(key) && !(await keyRefused(key!)), saved: Boolean(key) });
  }
  if (route === "PUT /api/voice") {
    ownerOnly(caller);
    const { key } = await body(request, voiceInput);
    if (await keyRefused(key)) throw new ApiError(400, "key_refused", refusal(key));
    await directory().setVoiceKey(key);
    return json({ on: true });
  }
  if (url.pathname === "/api/rules" && (request.method === "GET" || request.method === "PUT")) {
    ownerOnly(caller);
    if (request.method === "PUT") await directory().setRules(await body(request, rulesInput));
    return json(await directory().rules());
  }
  if (url.pathname === "/api/approval-rules" && (request.method === "GET" || request.method === "POST")) {
    ownerOnly(caller);
    if (request.method === "POST") return json(await directory().addApprovalRule(await body(request, approvalRuleInput)), 201);
    return json({ rules: await directory().approvalRules() });
  }
  const approvalRule = /^\/api\/approval-rules\/(\d{1,15})$/.exec(url.pathname);
  if (approvalRule && (request.method === "PUT" || request.method === "DELETE")) {
    ownerOnly(caller);
    const id = Number(approvalRule[1]);
    if (request.method === "DELETE") {
      if (!(await directory().removeApprovalRule(id))) throw notFound();
      return json({ ok: true });
    }
    const updated = await directory().setApprovalRule(id, await body(request, approvalRulePatch));
    if (!updated) throw notFound();
    return json(updated);
  }
  if (url.pathname === "/api/push") {
    ownerOnly(caller);
    if (request.method === "GET") return json({ key: (await directory().vapid()).publicKey });
    if (request.method === "PUT" || request.method === "DELETE") {
      const { endpoint, keys } = await body(request, pushInput);
      if (request.method === "DELETE") await directory().unsubscribe(endpoint);
      else {
        await directory().subscribe(endpoint, keys);
        ctx.waitUntil(notifyOwner()); // so turning it on shows at once that it works
      }
      return json({ ok: true });
    }
  }
  if (route === "GET /api/inbox") {
    // Plain HTTP callers never see the MCP instructions, so they get the rules unless they pass rules=false.
    const query = Object.fromEntries(url.searchParams);
    return json(await checkInbox(caller, parse(inboxInput, { ...query, rules: query.rules === undefined || query.rules === "true" || query.rules === "1" })));
  }
  if (url.pathname === "/api/session" && (request.method === "GET" || request.method === "PUT")) {
    const input = request.method === "GET" ? parse(sessionInput, Object.fromEntries(url.searchParams)) : await body(request, sessionInput);
    return json(await sessionStore(caller, input, request.method === "PUT"));
  }
  if (route === "GET /api/chats") return json(await listChats(caller));
  if (route === "GET /api/search") return json(await search(caller, parse(searchInput, Object.fromEntries(url.searchParams))));
  if (route === "POST /api/chats") return json(await openChat(caller, await body(request, openChatInput)), 201);

  const one = /^\/api\/chats\/([^/]+)$/.exec(url.pathname);
  if (one && (request.method === "PATCH" || request.method === "DELETE")) {
    ownerOnly(caller);
    const id = decode(one[1]!);
    return json(request.method === "DELETE" ? await deleteChat(id) : await updateChat(id, await body(request, updateChatInput)));
  }
  const areas = /^\/api\/chats\/([^/]+)\/areas$/.exec(url.pathname);
  if (areas && request.method === "PUT") {
    ownerOnly(caller);
    return json(await setArea(caller, decode(areas[1]!), await body(request, areaInput)));
  }
  const image = /^\/api\/chats\/([^/]+)\/images\/(\d{1,15})$/.exec(url.pathname);
  if (image && request.method === "GET") {
    const { mime, name, data } = await readImageRecord(caller, decode(image[1]!), Number(image[2]));
    const safe = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
    return new Response(data, {
      headers: {
        "Content-Type": mime,
        "Content-Disposition": `inline; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "Cache-Control": caller.seat ? "private, no-store" : "private, max-age=86400, immutable",
        "X-Content-Type-Options": "nosniff",
        Vary: "Authorization",
      },
    });
  }
  const note = /^\/api\/chats\/([^/]+)\/files\/(\d{1,15})$/.exec(url.pathname);
  if (note && request.method === "GET") {
    const file = await readFile(caller, decode(note[1]!), Number(note[2]));
    return new Response(file.text, {
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `inline; filename="${file.name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        "Cache-Control": caller.seat ? "private, no-store" : "private, max-age=86400, immutable",
        "X-Content-Type-Options": "nosniff",
        Vary: "Authorization",
      },
    });
  }
  const reaction = /^\/api\/chats\/([^/]+)\/messages\/(\d{1,15})\/reaction$/.exec(url.pathname);
  if (reaction && request.method === "PUT") {
    return json(await react(caller, decode(reaction[1]!), Number(reaction[2]), await body(request, reactInput)));
  }
  const approval = /^\/api\/chats\/([^/]+)\/messages\/(\d{1,15})\/approval$/.exec(url.pathname);
  if (approval && request.method === "PUT") {
    ownerOnly(caller);
    return json(await answerApproval(caller, decode(approval[1]!), Number(approval[2]), (await body(request, answerInput)).yes));
  }
  const resend = /^\/api\/chats\/([^/]+)\/messages\/(\d{1,15})\/approval\/resend$/.exec(url.pathname);
  if (resend && request.method === "POST") {
    ownerOnly(caller);
    return json(await resendApproval(caller, decode(resend[1]!), Number(resend[2])), 201);
  }
  const folderImage = /^\/api\/chats\/([^/]+)\/folder\/images\/(\d{1,15})$/.exec(url.pathname);
  if (folderImage && (request.method === "PUT" || request.method === "DELETE")) {
    return json(await setFolderImage(caller, decode(folderImage[1]!), Number(folderImage[2]), request.method === "PUT"));
  }
  const folder = /^\/api\/chats\/([^/]+)\/folder(?:\/(\d{1,15})(?:\/(history)(?:\/(\d{1,15}))?)?)?$/.exec(url.pathname);
  if (folder) {
    const chatId = decode(folder[1]!);
    const fileId = folder[2] ? Number(folder[2]) : 0;
    if (!folder[2] && request.method === "GET") return json(await listFolder(caller, chatId));
    if (!folder[2] && request.method === "POST") return json(await createFolder(caller, chatId, await body(request, folderCreateInput)), 201);
    if (folder[2] && !folder[3] && request.method === "GET") {
      const version = url.searchParams.get("version");
      return json(await readFolder(caller, chatId, fileId, version ? Number(version) : undefined));
    }
    if (folder[2] && !folder[3] && request.method === "PUT") return json(await saveFolder(caller, chatId, fileId, await body(request, folderSaveInput)));
    if (folder[3] === "history" && !folder[4] && request.method === "GET") return json(await folderHistory(caller, chatId, fileId));
    if (folder[4] && request.method === "GET") return json(await readFolder(caller, chatId, fileId, Number(folder[4])));
  }
  const summary = /^\/api\/chats\/([^/]+)\/(summary|memory|context|compact)$/.exec(url.pathname);
  if (summary?.[2] === "summary" && request.method === "DELETE") {
    ownerOnly(caller);
    return json(await undoSummary(caller, decode(summary[1]!), parse(undoInput, Object.fromEntries(url.searchParams))));
  }
  if (summary?.[2] === "context" && request.method === "GET") {
    ownerOnly(caller);
    return json(await contextSize(caller, decode(summary[1]!)));
  }
  if (summary?.[2] === "compact" && request.method === "POST") {
    ownerOnly(caller);
    return json(await compactNow(caller, decode(summary[1]!), await body(request, compactInput)), 201);
  }
  if (summary?.[2] === "summary" && request.method === "POST") return json(await saveSummary(caller, decode(summary[1]!), await body(request, summaryInput)), 201);
  if (summary?.[2] === "summary" && request.method === "GET") return json(await readSection(caller, decode(summary[1]!), parse(sectionInput, Object.fromEntries(url.searchParams))));
  if (summary?.[2] === "memory" && request.method === "GET") return json(await memory(caller, decode(summary[1]!)));
  const titles = /^\/api\/chats\/([^/]+)\/titles$/.exec(url.pathname);
  if (titles && request.method === "POST") {
    ownerOnly(caller);
    return json(await turnTitles(caller, decode(titles[1]!)));
  }
  const facts = /^\/api\/chats\/([^/]+)\/facts(\/settle)?$/.exec(url.pathname);
  if (facts) {
    const id = decode(facts[1]!);
    if (facts[2] && request.method === "POST") return json(await settleFact(caller, id, await body(request, settleInput)));
    if (!facts[2] && request.method === "POST") return json(await saveFact(caller, id, await body(request, factInput)), 201);
    if (!facts[2] && request.method === "GET") return json(await listFacts(caller, id, parse(listFactsInput, Object.fromEntries(url.searchParams))));
  }
  const task = /^\/api\/chats\/([^/]+)\/tasks(?:\/(\d{1,15})(?:\/steps\/(\d)(?:\/(fail|retry|owner))?)?)?$/.exec(url.pathname);
  if (task && request.method === "POST") {
    const id = decode(task[1]!);
    if (task[4] === "owner") return json(await waitOwner(caller, id, Number(task[2]), Number(task[3]), await body(request, waitOwnerInput)));
    if (task[4] === "fail") return json(await failStep(caller, id, Number(task[2]), Number(task[3]), await body(request, failInput)));
    if (task[4]) return json(await retryStep(caller, id, Number(task[2]), Number(task[3]), await body(request, retryInput)));
    if (task[3]) return json(await finishStep(caller, id, Number(task[2]), Number(task[3]), await body(request, finishInput)));
    if (task[2]) return json(await changeTask(caller, id, Number(task[2]), await body(request, taskAction)));
    return json(await proposeTask(caller, id, await body(request, taskInput)), 201);
  }
  const leader = /^\/api\/chats\/([^/]+)\/leader$/.exec(url.pathname);
  if (leader && request.method === "POST") return json(await proposeLeader(caller, decode(leader[1]!), await body(request, leaderInput)), 201);
  const nudged = /^\/api\/chats\/([^/]+)\/nudge$/.exec(url.pathname);
  if (nudged && request.method === "POST") {
    ownerOnly(caller);
    return json(await nudge(decode(nudged[1]!), (await body(request, memberInput)).name));
  }
  const chat = /^\/api\/chats\/([^/]+)\/(messages|participants)$/.exec(url.pathname);
  if (chat) {
    const chatId = decode(chat[1]!);
    if (chat[2] === "messages" && request.method === "GET") {
      const query = parse(readInput, Object.fromEntries(url.searchParams));
      const result = await readMessages(caller, chatId, query);
      // A long poll may outlive the key that started it. Seats have no MCP, so this is their only one.
      if (caller.seat) await authenticate(bearer(request), env, true);
      return json(result);
    }
    if (chat[2] === "messages" && request.method === "POST") {
      if (!isForm(request)) return json(await sendMessage(caller, chatId, await body(request, sendInput)), 201);
      ownerOnly(caller);
      const { images, files, ...caption } = await readForm(request);
      return json(await sendMessage(caller, chatId, parse(captionInput, caption), images, files), 201);
    }
    if (chat[2] === "participants" && request.method === "POST") {
      ownerOnly(caller);
      const { name } = await body(request, memberInput);
      const result = await directory().addMember(chatId, name);
      if ("chat" in result) return json(result);
      throw result.error === "no_chat" ? notFound() : unknownParticipants([name]);
    }
  }

  const member = /^\/api\/chats\/([^/]+)\/participants\/([^/]+)$/.exec(url.pathname);
  if (member && request.method === "DELETE") {
    ownerOnly(caller);
    const result = await directory().removeMember(decode(member[1]!), decode(member[2]!));
    if ("chat" in result) return json(result);
    if (result.error === "busy") throw new ApiError(409, "busy", "They still have a step in an open task, so stop the task first.");
    throw notFound();
  }

  if (url.pathname === "/api/participants") {
    if (request.method === "GET") {
      ownerOnly(caller);
      return json({ participants: await directory().listParticipants() });
    }
    if (request.method === "POST") {
      ownerOnly(caller);
      const { label, ...participant } = await body(request, participantInput);
      const key = newKey();
      const created =
        !isOwnerName(participant.name) &&
        participant.name.toLowerCase() !== "recorder" &&
        (await directory().createParticipant(participant.name, participant.kind, hex(await sha256(key))));
      if (!created) throw new ApiError(409, "name_taken", "That name is taken, so choose another.");
      if (label) await directory().identify(participant.name, label);
      return json({ participant, key }, 201);
    }
  }

  const rekey = /^\/api\/participants\/([^/]+)\/key$/.exec(url.pathname);
  if (rekey && request.method === "POST") {
    ownerOnly(caller);
    const key = newKey();
    const participant = await directory().setKey(decode(rekey[1]!), hex(await sha256(key)));
    if (!participant) throw notFound();
    return json({ participant, key });
  }

  const webhook = /^\/api\/participants\/([^/]+)\/webhook$/.exec(url.pathname);
  if (webhook && (request.method === "PUT" || request.method === "DELETE")) {
    ownerOnly(caller);
    const value = request.method === "PUT" ? await body(request, webhookInput) : null;
    if (!(await directory().setWebhook(decode(webhook[1]!), value))) throw notFound();
    // A test ping on save shows a wrong URL or key straight away.
    return json({ ok: true, ...(value && { delivered: (await directory().ringNow([value], null, "test"))[0] }) });
  }

  throw notFound();
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    try {
      // Caps what a stranger can spend by hammering the Worker.
      const { success } = await env.LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") ?? "local" });
      if (!success) throw new ApiError(429, "rate_limited", "Too many requests, so wait a minute and try again.");
      // /mcp/<key> is for clients that cannot set headers. Never log request URLs.
      const mcp = /^\/mcp(?:\/([^/]+))?$/.exec(url.pathname);
      if (mcp) {
        const caller = await authenticate(mcp[1] ?? bearer(request), env, false);
        if (caller.seat) throw seatOnly();
        const handler = createMcpHandler(() => createServer(caller), { corsOptions: false });
        return await handler(new Request(new URL("/mcp", request.url), request), env, ctx);
      }
      // The service worker keeps a share. Without one yet (first launch, cleared storage), open the app instead of a JSON 404.
      if (request.method === "POST" && url.pathname === "/share") return Response.redirect(new URL("/", url).href, 303);
      if (request.method === "POST" && url.pathname === "/api/notice") return await answerNotice(request, env);
      if (url.pathname.startsWith("/api/")) {
        return await api(request, url, await authenticate(bearer(request), env, true), env, ctx);
      }
      return errorResponse(notFound());
    } catch (error) {
      if (error instanceof ApiError) return errorResponse(error);
      console.error(error);
      return errorResponse(new ApiError(500, "internal", "Something failed, so try once more later."));
    }
  },
} satisfies ExportedHandler<Env>;
