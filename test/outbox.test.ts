import { describe, expect, it, vi } from "vitest";
import appJs from "../public/app.js?raw";
import { ADMIN, call, open, participant } from "./helpers";

const block = appJs.match(/\/\* outbox-rules-start \*\/([\s\S]*?)\/\* outbox-rules-end \*\//)?.[1];
if (!block) throw new Error("outbox block missing from public/app.js");

type Item = { id: string; chat: string; at: number; problem: null | { kind: string; text: string; code?: string } };
const item = (id: string, at = Date.now()): Item => ({ id, chat: "c1", at, problem: null });
const httpError = (status: number, message = "no") => Object.assign(new Error(message), { status });

/** The page's queue with a server that does what `answer` says. */
function queue(items: Item[], answer: (id: string) => Error | null = () => null) {
  const posted: string[] = [];
  const net = { onLine: true };
  const api = new Function(
    "navigator", "postOutbox", "delivered", "adminKey", "currentId", "$", "paintOutbox", "saveOutbox", "outboxChanged", "dropOutbox",
    `${block}\nreturn { outbox, flush, asked, problemOf };`,
  )(
    net,
    async ({ id }: Item) => {
      posted.push(id);
      const error = answer(id);
      if (error) throw error;
      return { message: {} };
    },
    ({ id }: Item) => api.outbox.splice(api.outbox.findIndex((i) => i.id === id), 1),
    "key", "c1", () => ({ textContent: "" }), () => {}, () => {}, () => {}, () => {},
  ) as { outbox: Item[]; flush(chat: string): Promise<void>; asked: Set<string>; problemOf(err: Error): { kind: string; text: string } };
  api.outbox.push(...items);
  return { ...api, items: api.outbox, posted, net };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("outbox in public/app.js", () => {
  it("waits offline, then sends each once and in order", async () => {
    vi.useFakeTimers();
    const q = queue([item("first", Date.now() - 2), item("second", Date.now() - 1)]);
    q.net.onLine = false;
    await q.flush("c1");
    expect(q.posted).toEqual([]);
    expect(q.items[0]!.problem?.text).toBe("Esperando conexión");
    q.net.onLine = true;
    await q.flush("c1");
    await settle();
    expect(q.posted).toEqual(["first", "second"]);
    expect(q.items).toEqual([]);
    vi.useRealTimers();
  });

  it("retries after 2, 5, 15 and 30 s without letting a newer one pass", async () => {
    vi.useFakeTimers();
    const q = queue([item("first", Date.now() - 2), item("second", Date.now() - 1)], () => httpError(503));
    await q.flush("c1");
    for (const [wait, tries] of [[2000, 2], [5000, 3], [15000, 4], [30000, 5], [30000, 6]] as const) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(q.posted).toHaveLength(tries - 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(q.posted).toHaveLength(tries);
    }
    expect(new Set(q.posted)).toEqual(new Set(["first"]));
    vi.useRealTimers();
  });

  it("leaves a refused message for Owner, with the reason, and sends the next", async () => {
    vi.useFakeTimers();
    const q = queue([item("bad", Date.now() - 2), item("good", Date.now() - 1)], (id) => (id === "bad" ? httpError(409, "No.") : null));
    await q.flush("c1");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(q.posted).toEqual(["bad", "good"]);
    expect(q.items).toMatchObject([{ id: "bad", problem: { kind: "rejected", text: "No." } }]);
    q.asked.add("bad");
    await q.flush("c1");
    expect(q.posted).toEqual(["bad", "good", "bad"]);
    vi.useRealTimers();
  });

  it("does not resend by itself what is older than the server's memory of it", async () => {
    const q = queue([item("old", Date.now() - 23 * 3600000 - 1)]);
    await q.flush("c1");
    expect(q.posted).toEqual([]);
    q.asked.add("old");
    await q.flush("c1");
    expect(q.posted).toEqual(["old"]);
  });

  it("tells a lost connection from a refusal", () => {
    const { problemOf } = queue([]);
    expect(problemOf(new TypeError("Failed to fetch")).kind).toBe("offline");
    for (const status of [200, 401, 408, 429, 500]) expect(problemOf(httpError(status)).kind).toBe("server");
    for (const status of [400, 403, 409, 413]) expect(problemOf(httpError(status)).kind).toBe("rejected");
  });
});

describe("the web's send route with a client_id", () => {
  const texts = async (id: string) => (await (await call(`/api/chats/${id}/messages`, ADMIN)).json<{ messages: { text: string }[] }>()).messages.map((m) => m.text);
  const post = async (id: string, init: { json?: unknown; body?: FormData }) => {
    const response = await call(`/api/chats/${id}/messages`, ADMIN, { method: "POST", ...init });
    return { status: response.status, ...(await response.json<{ message?: { id: number }; repeated?: boolean; error?: { code: string } }>()) };
  };

  it("posts Owner's message once, and refuses the id for another", async () => {
    const chat = await open((await participant()).key);
    const first = await post(chat.id, { json: { text: "once", client_id: "a" } });
    expect(await post(chat.id, { json: { text: "once", client_id: "a" } })).toMatchObject({ repeated: true, message: { id: first.message!.id } });
    expect(await post(chat.id, { json: { text: "other", client_id: "a" } })).toMatchObject({ status: 409, error: { code: "client_id_reused" } });
    expect(await texts(chat.id)).toEqual(["once"]);
  });

  it("does the same with an attachment", async () => {
    const chat = await open((await participant()).key);
    const form = () => {
      const data = new FormData();
      data.append("text", "with a note");
      data.append("client_id", "b");
      data.append("files", new Blob(["# n"], { type: "text/markdown" }), "n.md");
      return data;
    };
    await post(chat.id, { body: form() });
    expect(await post(chat.id, { body: form() })).toMatchObject({ repeated: true });
    expect(await texts(chat.id)).toEqual(["with a note"]);
  });
});
