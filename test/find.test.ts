import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fold, snippet, words } from "../src/search";
import { ADMIN, call, chats, open, participant, read, send } from "./helpers";

type Hits = { hits: { chat_id: string; title: string; id: number; sender: string; text: string }[] };
const search = async (key: string, q: string) => (await call(`/api/search?q=${encodeURIComponent(q)}`, key)).json<Hits>();
const change = (id: string, json: object, key = ADMIN) => call(`/api/chats/${id}`, key, { method: "PATCH", json });
const area = (id: string, name: string, text: string, key = ADMIN) => call(`/api/chats/${id}/areas`, key, { method: "PUT", json: { name, area: text } });

describe("search", () => {
  it("ignores accents and capitals, and needs every word", () => {
    expect(fold("CAMIÓN Ñandú")).toBe("camion nandu");
    expect(snippet("El Camión llegó tarde", words("LLEGO camion"))).toBe("El Camión llegó tarde");
    expect(snippet("El camión", words("camion tren"))).toBeNull();
    const long = snippet(`${"a ".repeat(200)}aguja${" b".repeat(200)}`, words("aguja"))!;
    expect(long).toMatch(/^….*aguja.*…$/);
    expect(long.length).toBeLessThan(170);
  });

  it("finds messages in every chat of Owner, and only in an agent's own", async () => {
    const a = await participant();
    const b = await participant();
    const word = `zorro${crypto.randomUUID().slice(0, 8)}`;
    const mine = await open(a.key);
    const other = await open(b.key);
    await send(mine.id, a.key, `FYI: primer ${word}`);
    await send(other.id, b.key, `FYI: segundo ${word}`);
    expect((await search(ADMIN, word)).hits.map((h) => h.chat_id).sort()).toEqual([mine.id, other.id].sort());
    expect((await search(a.key, word)).hits).toMatchObject([{ chat_id: mine.id, id: 1, sender: a.name, text: `FYI: primer ${word}` }]);
    expect((await call("/api/search?q=a", ADMIN)).status).toBe(400);
  });

  it("does not mark anything read, and refuses an invited key", async () => {
    const a = await participant();
    const b = await participant();
    const chat = await open(a.key, [b.name]);
    const word = crypto.randomUUID().slice(0, 8);
    await send(chat.id, a.key, `FYI: ${word}`);
    await search(b.key, word);
    expect((await (await call("/api/inbox", b.key)).json<{ chats: unknown[] }>()).chats).toHaveLength(1);
    const guest = await (await call(`/api/chats/${chat.id}/invites`, ADMIN, { method: "POST", json: { name: `s-${word}`, role: "session" } })).json<{ key: string }>();
    expect((await call(`/api/search?q=${word}`, guest.key)).status).toBe(403);
  });
});

describe("pinned chats", () => {
  it("come first until unpinned, and only Owner pins", async () => {
    const a = await participant();
    const first = await open(a.key);
    const second = await open(a.key);
    await send(second.id, a.key, "FYI: newer");
    expect((await chats(a.key)).map((c) => c.id)).toEqual([second.id, first.id]);
    expect((await change(first.id, { pinned: true }, a.key)).status).toBe(403);
    expect((await change(first.id, { pinned: true })).status).toBe(200);
    expect(await chats(a.key)).toMatchObject([{ id: first.id, pinned: true }, { id: second.id, pinned: false }]);
    await change(first.id, { title: "renamed" });
    expect((await chats(a.key))[0]!.id).toBe(first.id);
    await change(first.id, { pinned: false });
    expect((await chats(a.key))[0]!.id).toBe(second.id);
  });
});

describe("areas", () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok")); });
  afterEach(() => spy.mockRestore());

  const asks = async (id: string) => (await (await call(`/api/chats/${id}/messages`, ADMIN)).json<{ asks: { target: string; message_id: number }[] }>()).asks.map((a) => `${a.message_id} ${a.target}`).sort();

  it("reach the agents, only for members, and only from Owner", async () => {
    const a = await participant();
    const b = await participant();
    const chat = await open(a.key, [b.name]);
    expect((await area(chat.id, a.name, "review", a.key)).status).toBe(403);
    expect((await area(chat.id, "nobody", "review")).status).toBe(400);
    expect((await area(chat.id, a.name.toUpperCase(), "review")).status).toBe(200);
    expect(await chats(b.key)).toMatchObject([{ areas: { [a.name]: "review" } }]);
    expect(await read(chat.id, b.key)).toMatchObject({ areas: { [a.name]: "review" } });
    await area(chat.id, a.name, "");
    expect(await chats(b.key)).toMatchObject([{ areas: {} }]);
  });

  it("let one answer settle a message that named nobody, and nothing else", async () => {
    const a = await participant();
    const b = await participant();
    const chat = await open(a.key, [b.name]);
    await area(chat.id, a.name, "review");
    await send(chat.id, ADMIN, "one");
    await send(chat.id, ADMIN, "two");
    await send(chat.id, ADMIN, `@${a.name} @${b.name} three`);
    await read(chat.id, a.key);
    await call(`/api/chats/${chat.id}/messages`, a.key, { method: "POST", json: { text: "ANSWER: done", reply_to: 2 } });
    expect(await asks(chat.id)).toEqual([`1 ${b.name}`, `3 ${b.name}`]);
  });

  it("stop waiting for an agent that passed the work on, once the other one is done", async () => {
    const a = await participant();
    const b = await participant();
    const chat = await open(a.key, [b.name]);
    await area(chat.id, a.name, "review");
    await send(chat.id, ADMIN, "one");
    await send(chat.id, ADMIN, "two");
    await read(chat.id, b.key);
    await send(chat.id, b.key, `FYI: @${a.name} two bugs for you`);
    await read(chat.id, a.key);
    await call(`/api/chats/${chat.id}/messages`, a.key, { method: "POST", json: { text: "FYI: On it", reply_to: 2 } });
    expect((await asks(chat.id)).filter((ask) => ask.endsWith(b.name))).toEqual([]); // passed on: no longer shown at work
    await call(`/api/chats/${chat.id}/messages`, a.key, { method: "POST", json: { text: "DONE: both", reply_to: 2 } });
    expect((await asks(chat.id)).filter((ask) => ask.endsWith(b.name))).toEqual([]);
  });

  it("show an agent at work again when it takes back what it passed on", async () => {
    const a = await participant();
    const b = await participant();
    const chat = await open(a.key, [b.name]);
    await area(chat.id, a.name, "review");
    await send(chat.id, ADMIN, "one");
    await read(chat.id, b.key);
    await send(chat.id, b.key, `FYI: @${a.name} a bug for you`);
    expect(await asks(chat.id)).not.toContain(`1 ${b.name}`);
    await call(`/api/chats/${chat.id}/messages/1/reaction`, b.key, { method: "PUT", json: { emoji: "👀" } });
    expect(await asks(chat.id)).toContain(`1 ${b.name}`);
  });

  it("change nothing about answers in a chat without them", async () => {
    const a = await participant();
    const b = await participant();
    const chat = await open(a.key, [b.name]);
    await send(chat.id, ADMIN, "one");
    await read(chat.id, a.key);
    await send(chat.id, a.key, "ANSWER: done");
    expect(await asks(chat.id)).toEqual([`1 ${b.name}`]);
  });
});
