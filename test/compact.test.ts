import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { KEEP_FULL } from "../src/compact";
import { ADMIN, call, code, open, participant, read, send } from "./helpers";

type Person = { name: string; key: string };
type Due = { compact_due?: { from_id: number; upto_id: number } };
type First = { summary?: { upto_id: number; sections: { text: string; owner_said?: { id: number; text: string }[] }[] }; messages: { id: number }[]; last_id: number };
const save = (id: string, key: string, sections: object[]) => call(`/api/chats/${id}/summary`, key, { method: "POST", json: { sections } });
const first = async (id: string, key: string, query = "") => (await read(id, key, query)) as unknown as First;

describe("autocompact", () => {
  let a: Person, b: Person, chat: { id: string };
  /** Fills the chat straight in storage: 80 messages, every tenth from Owner. */
  const fill = (n = 80) =>
    runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => {
      for (let i = 1; i <= n; i++) {
        const owner = i % 10 === 0;
        state.storage.sql.exec("INSERT INTO messages(sender, sender_kind, text, created_at) VALUES (?, ?, ?, ?)", owner ? "Owner" : "someone", owner ? "human" : "agent", `m${i}`, Date.now());
      }
    });
  const say = async (who: Person, text: string) => {
    for (let left = true; left; ) left = (await read(chat.id, who.key, "?after=0&limit=200")).messages.length === 200;
    return (await send(chat.id, who.key, text)).json<Due>();
  };

  beforeEach(async () => {
    a = await participant();
    b = await participant();
    chat = await open(a.key, [b.name]);
  });

  it("asks one agent, only once it has answered and enough has gathered", async () => {
    await fill(40);
    expect((await say(a, "ANSWER: early")).compact_due).toBeUndefined();
    await fill(40);
    expect((await say(a, "FYI: on it")).compact_due).toBeUndefined();
    expect((await say(a, "ANSWER: done")).compact_due).toMatchObject({ from_id: 1, upto_id: 83 - KEEP_FULL });
    expect((await say(b, "ANSWER: me too")).compact_due).toBeUndefined();
  });

  it("asks another agent when the first never did it", async () => {
    await fill();
    await say(a, "ANSWER: one");
    await runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => void state.storage.sql.exec("UPDATE compacting SET at = at - ?", 11 * 60_000));
    expect((await say(a, "ANSWER: two")).compact_due).toBeUndefined();
    expect((await say(b, "ANSWER: three")).compact_due).toBeDefined();
  });

  it("gives a new session the summary and every later message, and keeps the originals", async () => {
    await fill();
    const sections = [
      { title: "Start", from_id: 1, to_id: 30, text: "Began.", owner_ids: [10, 20] },
      { title: "Middle", from_id: 31, to_id: 60, text: "Went on." },
    ];
    expect((await save(chat.id, a.key, sections)).status).toBe(201);
    const seen = await first(chat.id, b.key, "?limit=5");
    expect(seen.summary).toMatchObject({ upto_id: 60, sections: [{ owner_said: [{ id: 10, text: "m10" }, { id: 20, text: "m20" }] }, { text: "Went on." }] });
    expect(seen.messages.map((m) => m.id)).toEqual(Array.from({ length: 20 }, (_, i) => 61 + i));
    const old = await first(chat.id, b.key, "?after=0&limit=60");
    expect(old.summary).toBeUndefined();
    expect(old.messages).toHaveLength(60);
    expect((await first(chat.id, ADMIN)).summary).toBeUndefined();
  });

  it("keeps the newest messages in full even when the summary covers them", async () => {
    await fill(30);
    await save(chat.id, a.key, [{ title: "All", from_id: 1, to_id: 30, text: "Everything." }]);
    expect((await first(chat.id, b.key)).messages).toHaveLength(KEEP_FULL);
  });

  it("lets one of two writers win, and refuses gaps and made-up quotes", async () => {
    await fill();
    const good = [{ title: "All", from_id: 1, to_id: 60, text: "x" }];
    expect((await save(chat.id, a.key, [{ ...good[0], to_id: 20 }, { ...good[0], from_id: 22 }])).status).toBe(400);
    expect((await save(chat.id, a.key, [{ ...good[0], to_id: 900 }])).status).toBe(400);
    expect((await save(chat.id, a.key, [{ ...good[0], owner_ids: [11] }])).status).toBe(400);
    const both = await Promise.all([save(chat.id, a.key, good), save(chat.id, b.key, good)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it("never reaches a guest", async () => {
    const fresh = await open(a.key);
    const guest = await (await call(`/api/chats/${fresh.id}/invites`, ADMIN, { method: "POST", json: { name: `g-${crypto.randomUUID().slice(0, 8)}`, role: "guest" } })).json<{ key: string }>();
    await send(fresh.id, a.key, "secret plan");
    await save(fresh.id, a.key, [{ title: "Secret", from_id: 1, to_id: 1, text: "secret plan" }]);
    expect(JSON.stringify(await first(fresh.id, guest.key))).not.toContain("ecret");
    expect((await call(`/api/chats/${fresh.id}/memory`, guest.key)).status).toBe(403);
    expect(await code(await save(fresh.id, guest.key, [{ title: "x", from_id: 2, to_id: 2, text: "x" }]))).toBe("forbidden");
  });
});
