import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEEP_FULL } from "../src/compact";
import type { ContextSize } from "../src/context";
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

  describe("by hand", () => {
    type Marks = { compactions: { from_id: number; upto_id: number; by: string; at: string }[]; compacting: { upto_id: number; who?: string; focus?: string } | null };
    const TOMORROW = new Date(Date.now() + 86_400_000).toISOString();
    const compact = (note = "", key = ADMIN, more: object = {}) => call(`/api/chats/${chat.id}/compact`, key, { method: "POST", json: { note, since: TOMORROW, ...more } });
    const undo = (from: number, key = ADMIN) => call(`/api/chats/${chat.id}/summary?from_id=${from}`, key, { method: "DELETE" });
    const marks = async () => (await first(chat.id, ADMIN)) as unknown as Marks;
    const part = (from_id: number, to_id: number) => [{ title: "Part", from_id, to_id, text: "Went on." }];
    let wakes: { event: string; text: string }[];
    let status = 200;
    beforeEach(async () => {
      wakes = [];
      status = 200;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
        wakes.push(JSON.parse(String(init?.body)));
        return new Response("{}", { status });
      });
      await call(`/api/participants/${a.name}/webhook`, ADMIN, { method: "PUT", json: { url: "https://hooks.example.com/a", token: "t" } });
      wakes = [];
    });
    afterEach(() => vi.restoreAllMocks());

    it("wakes one agent with Owner's note, below the automatic threshold, and does not wake it twice", async () => {
      await fill(30);
      const response = await compact("keep every price");
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ who: a.name });
      expect(wakes).toHaveLength(1);
      expect(wakes[0]).toMatchObject({ event: "compact", compact: { from_id: 1, upto_id: 15, focus: "keep every price" } });
      expect(wakes[0]!.text).toContain("compact: messages 1 to 15\nfocus: keep every price");
      expect((await marks()).compacting).toMatchObject({ upto_id: 15, who: a.name, focus: "keep every price" });
      expect(await code(await compact("again"))).toBe("conflict");
      expect(wakes).toHaveLength(1);
      expect(await (await save(chat.id, a.key, part(1, 15))).json()).toEqual({ ok: true });
      expect(await marks()).toMatchObject({ compacting: null, compactions: [{ from_id: 1, upto_id: 15, by: a.name }] });
      expect(await code(await compact())).toBe("nothing_to_compact");
    });

    it("gives the note to the next agent that answers when the wake fails", async () => {
      await fill(30);
      status = 500;
      expect(await (await compact("the dates")).json()).toEqual({ who: null });
      expect((await say(b, "ANSWER: hi")).compact_due).toMatchObject({ from_id: 1, focus: "the dates" });
    });

    it("wakes the agent Owner chose, and nobody else when it cannot be woken", async () => {
      await fill(30);
      await call(`/api/participants/${b.name}/webhook`, ADMIN, { method: "PUT", json: { url: "https://hooks.example.com/b", token: "t" } });
      wakes = [];
      status = 500;
      expect(await code(await compact("", ADMIN, { agent: b.name }))).toBe("not_woken");
      expect((await marks()).compacting).toBeNull();
      expect((await say(a, "ANSWER: hi")).compact_due).toBeUndefined();
      status = 200;
      expect(await code(await compact("", ADMIN, { agent: "nobody" }))).toBe("unknown_participant");
      expect(await (await compact("", ADMIN, { agent: a.name })).json()).toEqual({ who: a.name });
    });

    it("summarises today's messages only when nothing older is left", async () => {
      await fill(60);
      await runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => void state.storage.sql.exec("UPDATE messages SET created_at = created_at - ? WHERE id <= 20", 3 * 86_400_000));
      const since = new Date(Date.now() - 3_600_000).toISOString();
      expect((await compact("", ADMIN, { since })).status).toBe(201);
      expect(wakes[0]).toMatchObject({ compact: { from_id: 1, upto_id: 20 } });
      expect((await save(chat.id, a.key, part(1, 30))).status).toBe(400);
      expect((await save(chat.id, a.key, part(1, 20))).status).toBe(201);
      expect((await compact("", ADMIN, { since })).status).toBe(201);
      expect(wakes.at(-1)).toMatchObject({ compact: { from_id: 21, upto_id: 45 } });
      expect((await save(chat.id, a.key, part(21, 45))).status).toBe(201);
      expect(await code(await compact("", ADMIN, { since }))).toBe("nothing_to_compact");
    });

    it("hands a long backlog to the same agent in steps", async () => {
      await fill(140);
      await compact("names");
      const saved = await (await save(chat.id, a.key, part(1, 100))).json<Due>();
      expect(saved.compact_due).toMatchObject({ from_id: 101, upto_id: 125, focus: "names" });
      expect(await (await save(chat.id, a.key, part(101, 125))).json()).toEqual({ ok: true });
      expect((await marks()).compactions).toHaveLength(2);
    });

    it("undoes a compaction and those after it, and keeps every message", async () => {
      await fill();
      const all = (await first(chat.id, ADMIN, "?after=0&limit=200")).messages;
      await save(chat.id, a.key, [...part(1, 10), ...part(11, 20)]);
      await save(chat.id, a.key, part(21, 40));
      await save(chat.id, b.key, part(41, 60));
      expect((await marks()).compactions.map((c) => [c.from_id, c.upto_id])).toEqual([[1, 20], [21, 40], [41, 60]]);
      expect((await undo(11)).status).toBe(404); // the middle of one
      expect((await undo(21)).status).toBe(200);
      expect((await undo(21)).status).toBe(404);
      expect((await marks()).compactions.map((c) => c.upto_id)).toEqual([20]);
      expect((await first(chat.id, ADMIN, "?after=0&limit=200")).messages).toEqual(all);
      expect((await first(chat.id, b.key)).messages[0]!.id).toBe(21);
      expect((await save(chat.id, a.key, part(21, 60))).status).toBe(201);
    });

    it("is not redone by the next answer after an undo, until enough new messages gather", async () => {
      await fill(100);
      await save(chat.id, a.key, part(1, 85));
      expect((await undo(1)).status).toBe(200);
      expect((await say(b, "ANSWER: hi")).compact_due).toBeUndefined();
      await fill(75);
      expect((await say(b, "ANSWER: hi")).compact_due).toMatchObject({ from_id: 1 });
    });

    it("measures what a new session receives, without reading for anyone", async () => {
      await fill();
      await save(chat.id, a.key, part(1, 40));
      await call(`/api/chats/${chat.id}/messages`, a.key, { method: "POST", json: { text: "x" } }); // refused as unread, which reads
      const text = "# Report\n" + "y".repeat(5_000);
      await read(chat.id, a.key, "?after=0&limit=200");
      expect((await call(`/api/chats/${chat.id}/messages`, a.key, { method: "POST", json: { text: "FYI: here", files: [{ name: "report.md", text }] } })).status).toBe(201);
      await call(`/api/chats/${chat.id}`, ADMIN, { method: "PATCH", json: { context: "Sell shoes" } });
      for (const kind of ["lesson", "fact"]) await call(`/api/chats/${chat.id}/facts`, a.key, { method: "POST", json: { kind, claim: "Shoes", value: kind } });
      const before = (await marks()) as unknown as { seen: object };
      const size = await (await call(`/api/chats/${chat.id}/context`, ADMIN)).json<ContextSize>();
      expect(((await marks()) as unknown as { seen: object }).seen).toEqual(before.seen);
      const chars = Object.fromEntries(size.parts.map((p) => [p.name, p.chars]));
      const got = (await first(chat.id, b.key)) as unknown as Record<string, unknown>;
      expect(chars.messages).toBe(JSON.stringify(got.messages).length);
      expect(chars.summary).toBe(JSON.stringify(got.summary).length);
      expect(chars.saved_context).toBe(JSON.stringify("Sell shoes").length);
      expect(chars.fixed).toBe(JSON.stringify(got.fixed).length);
      expect(chars.memory).toBe(JSON.stringify(got.ledger).length);
      expect(chars.files).toBeGreaterThan(text.length);
      expect(chars.files).toBeLessThan(text.length + 300);
      expect(chars.rules).toBe((await (await call("/api/inbox", b.key)).json<{ rules: string }>()).rules.length);
      expect(size.total).toBe(size.parts.reduce((sum, p) => sum + p.chars, 0));
      expect(size.messages).toBe((got.messages as unknown[]).length);
      expect(size.gathered.messages).toBe(81 - 40 - KEEP_FULL);
    });

    it("is only for Owner", async () => {
      await fill(30);
      await save(chat.id, a.key, part(1, 10));
      const guest = await (await call(`/api/chats/${chat.id}/invites`, ADMIN, { method: "POST", json: { name: `g-${crypto.randomUUID().slice(0, 8)}`, role: "guest" } })).json<{ key: string }>();
      for (const key of [a.key, guest.key]) {
        expect((await compact("x", key)).status).toBe(403);
        expect((await undo(1, key)).status).toBe(403);
        expect((await call(`/api/chats/${chat.id}/context`, key)).status).toBe(403);
        const page = JSON.stringify(await first(chat.id, key));
        expect(page).not.toContain("compactions");
        expect(page).not.toContain("compacting");
      }
      expect(wakes).toHaveLength(0);
    });
  });
});
