import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import appJs from "../public/app.js?raw";
import { mentioned } from "../src/mentions";
import { ADMIN, call, flushWakes, open, participant, read, send } from "./helpers";

type Ask = { message_id: number; asker: string; target: string; state: string };
type Person = { name: string; key: string };
type Waiting = { name: string; state: string }[];
const asks = async (id: string) => (await (await call(`/api/chats/${id}/messages`, ADMIN)).json<{ asks: Ask[] }>()).asks;
const states = async (id: string) => (await asks(id)).map((a) => `${a.asker}>${a.target} ${a.state}`);
const inbox = async (key: string) =>
  (await call("/api/inbox", key)).json<{ owed?: { chat_id: string; messages: { text: string }[] }[]; waiting_for?: Waiting }>();
const directory = env.DIRECTORY.getByName("directory");

/** Lets time pass for these participants' asks, then runs the alarm. */
const later = (minutes: number, target: Person) =>
  runInDurableObject(directory, async (instance, state) => {
    const ms = minutes * 60_000;
    state.storage.sql.exec("UPDATE asks SET at = at - ?1, read_at = read_at - ?1, nudged_at = max(0, nudged_at - ?1) WHERE target = ?2", ms, target.name);
    await (instance as { alarm(): Promise<void> }).alarm();
  });

describe("mentions", () => {
  it("prefer the longest name and need a whole one", () => {
    const names = ["Duet", "Duet ventas", "Engineer", "Ana (x)"];
    expect(mentioned("@duet ventas and @ENGINEER, go", names)).toEqual(["Duet ventas", "Engineer"]);
    expect(mentioned("@Duet ventas and @Duet", names)).toEqual(["Duet", "Duet ventas"]);
    expect(mentioned("@Engineers, a@b, @Ana (x)", names)).toEqual(["Ana (x)"]);
    expect(mentioned("ana@duet.com", names)).toEqual([]);
    expect(mentioned("mail ana@duet.com and @Duet", names)).toEqual(["Duet"]);
    expect(mentioned("a_@Duet and 1@Duet", names)).toEqual([]);
    expect(mentioned("(@Duet)", names)).toEqual(["Duet"]);
  });

  it("uses the same whole-name rule in the page", () => {
    const fn = appJs.match(/function mentionPattern\(\) \{[\s\S]*?\n\}/)?.[0];
    if (!fn) throw new Error("mentionPattern missing");
    const pattern = new Function("people", "chats", `${fn}\nreturn mentionPattern();`)(new Map([["Duet", {}]]), [{ title: "Ruta (a)" }]) as RegExp;
    expect("ana@duet.com".match(pattern)).toBeNull();
    expect([...("@Duet".matchAll(pattern))][0]?.[1]).toBe("@Duet");
    expect([..."see #ruta (a), ok".matchAll(pattern)][0]?.[1]).toBe("#ruta (a)");
    expect("a@Duet".match(pattern)).toBeNull();
  });
});

describe("asks", () => {
  let a: Person, b: Person, chat: { id: string };
  let spy: ReturnType<typeof vi.spyOn>;
  const rings = (who: Person): string[] =>
    (spy.mock.calls as [string, RequestInit][]).filter(([url]) => String(url).endsWith(who.name)).map(([, init]) => JSON.parse(init.body as string).event);

  beforeEach(async () => {
    spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok"));
    a = await participant();
    b = await participant();
    chat = await open(a.key, [b.name]);
    for (const { name } of [a, b]) {
      await call(`/api/participants/${name}/webhook`, ADMIN, { method: "PUT", json: { url: `https://hooks.example.com/${name}`, token: "t" } });
    }
    spy.mockClear();
  });
  afterEach(() => spy.mockRestore());

  it("follow a question from waiting to answered, and the answer wakes who asked", async () => {
    const sent = await (await send(chat.id, a.key, `QUESTION: @${b.name} ready?`)).json<{ waiting_for: Waiting; next: string }>();
    expect(sent.waiting_for).toMatchObject([{ name: b.name, state: "waiting" }]);
    expect(sent.next).toContain("read_messages");
    await read(chat.id, b.key);
    expect(await states(chat.id)).toEqual([`${a.name}>${b.name} read`]);
    await send(chat.id, b.key, "FYI: on it");
    expect(await states(chat.id)).toEqual([`${a.name}>${b.name} working`]);
    expect(rings(a)).toEqual([]);
    await send(chat.id, b.key, "ANSWER: yes");
    expect(await states(chat.id)).toEqual([]);
    await flushWakes();
    expect(rings(a)).toEqual(["message"]);
  });

  it("nudge an agent that read and went quiet, show it what it owes, then tell who asked", async () => {
    await send(chat.id, a.key, `QUESTION: @${b.name} ready?`);
    await flushWakes();
    await inbox(b.key);
    spy.mockClear();
    await later(6, b);
    await later(6, b);
    expect(rings(b)).toEqual(["nudge", "nudge"]);
    expect((await inbox(b.key)).owed).toMatchObject([{ chat_id: chat.id, messages: [{ text: `QUESTION: @${b.name} ready?` }] }]);
    await later(6, b);
    expect(rings(b)).toHaveLength(2);
    expect(rings(a)).toEqual(["stalled"]);
    expect((await inbox(a.key)).waiting_for).toMatchObject([{ name: b.name, state: "stalled" }]);

    const again = await call(`/api/chats/${chat.id}/nudge`, ADMIN, { method: "POST", json: { name: b.name } });
    expect(await again.json()).toEqual({ delivered: true });
    expect(await states(chat.id)).toEqual([`${a.name}>${b.name} read`]);
    expect((await call(`/api/chats/${chat.id}/nudge`, a.key, { method: "POST", json: { name: b.name } })).status).toBe(403);
  });

  it("give up on one that never reads", async () => {
    await send(chat.id, a.key, `QUESTION: @${b.name} there?`);
    await later(13, b);
    expect(await states(chat.id)).toEqual([`${a.name}>${b.name} stalled`]);
  });

  it("rings one participant at most once in a single alarm", async () => {
    const c = await participant();
    await call(`/api/chats/${chat.id}/participants`, ADMIN, { method: "POST", json: { name: c.name } });
    await call(`/api/participants/${c.name}/webhook`, ADMIN, { method: "PUT", json: { url: `https://hooks.example.com/${c.name}`, token: "t" } });
    await send(chat.id, b.key, `QUESTION: @${c.name} there?`);
    await read(chat.id, a.key);
    await send(chat.id, a.key, `QUESTION: @${b.name} ready?`);
    await flushWakes();
    await inbox(b.key);
    spy.mockClear();
    await runInDurableObject(directory, async (instance, state) => {
      state.storage.sql.exec("UPDATE asks SET read_at = read_at - ?1 WHERE target = ?2 AND read_at IS NOT NULL", 6 * 60_000, b.name);
      state.storage.sql.exec("UPDATE asks SET at = at - ?1 WHERE target = ?2 AND read_at IS NULL", 13 * 60_000, c.name);
      await (instance as { alarm(): Promise<void> }).alarm();
    });
    expect(rings(b)).toHaveLength(1);
    await runInDurableObject(directory, async (instance) => {
      await (instance as { alarm(): Promise<void> }).alarm();
    });
    expect(rings(b)).toHaveLength(1);
  });

  it("come from Owner to everyone, or to who is named or replied to", async () => {
    await send(chat.id, ADMIN, "hello all");
    const waiting = (await states(chat.id)).filter((row) => row.startsWith("Owner>"));
    expect(waiting).toHaveLength(1);
    const target = waiting[0]!.slice("Owner>".length).split(" ")[0]!;
    expect([a.name, b.name]).toContain(target);
    const asked = target === a.name ? a : b;
    await read(chat.id, asked.key);
    const { message } = await (await send(chat.id, asked.key, "ANSWER: hi")).json<{ message: { id: number } }>();
    expect(await states(chat.id)).toEqual([]);
    const reply = await call(`/api/chats/${chat.id}/messages`, ADMIN, { method: "POST", json: { text: "go on", reply_to: message.id } });
    expect(await reply.json()).toMatchObject({ message: { reply_to: message.id } });
    expect((await asks(chat.id)).at(-1)).toMatchObject({ target: asked.name });
    expect((await call(`/api/chats/${chat.id}/messages`, ADMIN, { method: "POST", json: { text: "x", reply_to: 999 } })).status).toBe(409);
  });

  it("are opened by an answer that also asks, but not by a plain one", async () => {
    await send(chat.id, a.key, `ANSWER: @${b.name} it is 20 px, see x.com/?a=1`);
    expect(await states(chat.id)).toEqual([]);
    await send(chat.id, a.key, `ANSWER: @${b.name} it is 20 px. Can you measure it?`);
    expect(await states(chat.id)).toEqual([`${a.name}>${b.name} waiting`]);
  });

  it("from Owner are settled by an answer that names only another agent", async () => {
    await send(chat.id, ADMIN, `@${b.name} learn to use the @`);
    await read(chat.id, b.key);
    await send(chat.id, b.key, `FYI: @${a.name} noted`);
    expect(await states(chat.id)).toEqual([`Owner>${b.name} working`]);
    await send(chat.id, b.key, `ANSWER: understood. @${a.name} I go on measuring`);
    expect(await states(chat.id)).toEqual([]);
  });

  it("are not opened by an answer or a thank you, nor closed by asking a third", async () => {
    const c = await participant();
    await call(`/api/chats/${chat.id}/participants`, ADMIN, { method: "POST", json: { name: c.name } });
    await send(chat.id, a.key, `DONE: thanks @${b.name}`);
    expect(await states(chat.id)).toEqual([]);
    await send(chat.id, a.key, `QUESTION: @${b.name} price?`);
    await read(chat.id, b.key);
    await send(chat.id, b.key, `QUESTION: @${c.name} do you know the price?`);
    expect(await states(chat.id)).toEqual([`${a.name}>${b.name} working`, `${b.name}>${c.name} waiting`]);
  });

  it("close Owner's message with a thumbs up, but not another agent's question", async () => {
    const thumb = (key: string, id: number) => call(`/api/chats/${chat.id}/messages/${id}/reaction`, key, { method: "PUT", json: { emoji: "👍" } });
    await send(chat.id, ADMIN, `@${a.name} great, done for today`);
    await read(chat.id, a.key);
    await thumb(a.key, 1);
    expect(await states(chat.id)).toEqual([]);
    await later(13, a);
    expect(await states(chat.id)).toEqual([]);
    await read(chat.id, b.key);
    await send(chat.id, b.key, `QUESTION: @${a.name} ready?`);
    await read(chat.id, a.key);
    await thumb(a.key, 2);
    expect(await states(chat.id)).toEqual([`${b.name}>${a.name} working`]);
    // Nobody named: one agent holds the turn, and either one's thumbs up closes it.
    await send(chat.id, ADMIN, "closed for today");
    await thumb(b.key, 3);
    expect((await states(chat.id)).filter((s) => s.startsWith("Owner>"))).toEqual([]);
  });
});

describe("reactions", () => {
  it("keep one per person, reach everyone but guests, and count as being on it", async () => {
    const a = await participant();
    const chat = await open(a.key);
    await send(chat.id, ADMIN, "look into this");
    await read(chat.id, a.key);
    const react = (key: string, emoji: string | null, id = 1) =>
      call(`/api/chats/${chat.id}/messages/${id}/reaction`, key, { method: "PUT", json: { emoji } });
    expect((await react(a.key, "👀")).status).toBe(200);
    expect(await states(chat.id)).toEqual([`Owner>${a.name} working`]);
    await react(ADMIN, "👍");
    await react(ADMIN, "✅");
    const { messages } = (await read(chat.id, a.key)) as unknown as { messages: object[] };
    expect(messages[0]).toMatchObject({ reactions: { "👀": [a.name], "✅": ["Owner"] } });
    await react(ADMIN, null);
    expect(((await read(chat.id, a.key)).messages as unknown as { reactions: object }[])[0]!.reactions).toEqual({ "👀": [a.name] });
    expect((await react(ADMIN, "🍕")).status).toBe(400);
    expect((await react(ADMIN, "👍", 99)).status).toBe(404);
  });
});
