import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect } from "vitest";
import { Directory } from "../src/directory";

// One object has one alarm slot, but that alarm can run at the same time as other requests (Cloudflare DO docs). flushWakes calls alarm() itself, so nested alarm() calls take turns here; that does not model alarm∩RPC overlap.
const alarm = Directory.prototype.alarm;
let running: Promise<void> = Promise.resolve();
Directory.prototype.alarm = function () {
  return (running = running.catch(() => {}).then(() => alarm.call(this)));
};

export const ADMIN = "test-admin-key";

export function call(path: string, key?: string, init: RequestInit & { json?: unknown } = {}) {
  const headers = new Headers(init.headers);
  if (key) headers.set("Authorization", `Bearer ${key}`);
  if (!headers.has("CF-Connecting-IP")) headers.set("CF-Connecting-IP", crypto.randomUUID());
  const body = init.json === undefined ? init.body : JSON.stringify(init.json);
  return exports.default.fetch(new Request(`https://test.local${path}`, { ...init, headers, body }));
}

export async function participant(kind: "human" | "agent" = "agent") {
  const name = `p-${crypto.randomUUID().slice(0, 8)}`;
  const response = await call("/api/participants", ADMIN, { method: "POST", json: { name, kind } });
  const { key } = await response.json<{ key: string }>();
  return { name, key };
}

export type Chat = { id: string; participants: string[]; last_message_id: number };
export type Read = { messages: { id: number; text: string; sender: string }[]; last_id: number };
export type Failure = { error: { code: string; message: string } };

export async function open(key: string, participants: string[] = []) {
  const response = await call("/api/chats", key, { method: "POST", json: { title: "t", participants } });
  expect(response.status).toBe(201);
  return (await response.json<{ chat: Chat }>()).chat;
}
export const send = (id: string, key: string, text: string) =>
  call(`/api/chats/${id}/messages`, key, { method: "POST", json: { text } });
export const read = async (id: string, key: string, query = "") =>
  (await call(`/api/chats/${id}/messages${query}`, key)).json<Read>();
export const chats = async (key: string) => (await (await call("/api/chats", key)).json<{ chats: Chat[] }>()).chats;
export const code = async (response: Response) => (await response.json<Failure>()).error.code;

/** Sends every wake package whose short batch window is still open. */
export async function flushWakes() {
  const directory = env.DIRECTORY.getByName("directory");
  await runInDurableObject(directory, async (instance, state) => {
    state.storage.sql.exec(
      "UPDATE wake_batch SET due_at = 0 WHERE due_at <= ? AND participant NOT IN (SELECT participant FROM wake_limit WHERE retry_at > ?)",
      Date.now() + 10_000,
      Date.now(),
    );
    await (instance as { alarm(): Promise<void> }).alarm();
  });
}
