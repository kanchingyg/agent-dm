import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runInDurableObject } from "cloudflare:test";
import { FIXED_CHARS, type Fixed } from "../src/facts";
import { ADMIN, call, flushWakes, open, participant, read, send } from "./helpers";

type Fact = { id: number; claim: string; value: string; status: string; replaced_by?: number };
type Saved = { fact: Fact; alike?: { fact: Fact; looks_like: string }[] };
type Ledger = { facts: Fact[]; conflicts: [Fact, Fact][]; total: number };

// Stands in for the model: claims about the same subject point the same way. It does not show how well the real one matches.
const run = vi.fn();
const near = async (_: string, { text }: { text: string[] }) => ({ data: text.map((t) => (/price|precio/i.test(t) ? [1, 0.1, 0] : /date|fecha/i.test(t) ? [0, 1, 0] : [0, 0, 1])) });

describe("facts", () => {
  let a: { name: string; key: string };
  let chat: { id: string };
  const save = (json: object, key = a.key, id = chat.id) => call(`/api/chats/${id}/facts`, key, { method: "POST", json });
  const saved = async (json: object) => (await save(json)).json<Saved>();
  const settle = (json: object) => call(`/api/chats/${chat.id}/facts/settle`, a.key, { method: "POST", json });
  const list = async (query = "") => (await call(`/api/chats/${chat.id}/facts${query}`, a.key)).json<Ledger>();

  beforeEach(async () => {
    Object.defineProperty(env, "AI", { value: { run }, configurable: true });
    run.mockReset().mockImplementation(near);
    a = await participant();
    chat = await open(a.key);
  });

  it("hold a similar entry until it replaces the old one or says why both stay", async () => {
    await saved({ claim: "Price per delivery", value: "US$1.50" });
    const other = { claim: "Precio por entrega", value: "US$2.70", source: "https://example.com/p" };
    const held = await save(other);
    expect(held.status).toBe(409);
    expect((await held.json<{ error: { message: string } }>()).error.message).toContain("US$1.50");
    expect((await list()).total).toBe(1);
    expect((await saved({ ...other, both_stay: "Another country" })).fact.status).toBe("sourced");
    expect((await save({ claim: "Launch date", value: "March" })).status).toBe(201);
    expect(await list()).toMatchObject({ total: 3, conflicts: [] });
    expect((await save({ claim: "price", value: "3", replaces: 1 })).status).toBe(201);
    expect((await list()).total).toBe(3);
  });

  it("take a decision only with the message where Owner said it", async () => {
    await send(chat.id, a.key, "FYI: I think so");
    await send(chat.id, ADMIN, "Buenos Aires first");
    const decision = { kind: "decision", claim: "First market", value: "Buenos Aires" };
    expect((await save(decision)).status).toBe(400);
    expect((await save({ ...decision, message_id: 1 })).status).toBe(400);
    expect((await saved({ ...decision, message_id: 2 })).fact.status).toBe("decided");
  });

  it("hold a question to Owner once when memory may answer it", async () => {
    await saved({ claim: "Price per delivery", value: "US$1.50" });
    const held = await send(chat.id, a.key, "QUESTION: What price do we charge, Owner?");
    expect(held.status).toBe(409);
    expect((await held.json<{ error: { code: string; message: string } }>()).error).toMatchObject({ code: "maybe_known", message: expect.stringContaining("US$1.50") });
    expect((await send(chat.id, a.key, "QUESTION: What price do we charge, Owner?")).status).toBe(201);
    expect((await send(chat.id, a.key, "QUESTION: Which logo do you want?")).status).toBe(201);
  });

  it("close a conflict by withdrawing, correcting or telling the two apart", async () => {
    run.mockRejectedValue(new Error("down")); // saved unseen, so both are in and compared later
    await saved({ claim: "Price A", value: "1" });
    await saved({ claim: "Price B", value: "2" });
    run.mockImplementation(near);
    await list("?about=price");
    expect((await list()).conflicts).toHaveLength(1);
    expect((await settle({ fact_id: 2, not_conflicting_with: 1 })).status).toBe(200);
    expect((await list()).conflicts).toEqual([]);
    const third = await saved({ claim: "Price B", value: "3", replaces: 2 });
    expect(third.alike).toMatchObject([{ fact: { id: 1 } }]);
    expect((await list()).facts.map((f) => f.id)).toEqual([3, 1]);
    expect((await settle({ fact_id: 1 })).status).toBe(200);
    expect(await list()).toMatchObject({ total: 1, conflicts: [] });
    expect((await settle({ fact_id: 1 })).status).toBe(404);
    expect((await save({ claim: "x", value: "y", replaces: 1 })).status).toBe(400);
    expect((await save({ claim: "x", value: "y", message_id: 99 })).status).toBe(400);
  });

  it("are kept when the model fails, and compared once it works again", async () => {
    run.mockRejectedValue(new Error("down"));
    expect((await saved({ claim: "Price", value: "1" })).fact.id).toBe(1);
    expect((await saved({ claim: "Precio", value: "2" })).alike).toBeUndefined();
    expect((await list("?about=price")).facts).toHaveLength(2);
    run.mockImplementation(near);
    await saved({ claim: "Launch date", value: "March" });
    expect((await list()).conflicts).toHaveLength(1);
    expect((await list("?about=price")).facts.at(-1)!.claim).toBe("Launch date");
  });

  describe("in the fixed block", () => {
    const first = async (key = a.key) => (await read(chat.id, key)) as unknown as { fixed?: Fixed; ledger?: Ledger; summary?: object };
    /** Straight into storage, since saving hundreds one by one only tests the save. */
    const fill = (rows: { kind: string; claim: string; value?: string }[]) =>
      runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => rows.forEach((r) => void state.storage.sql.exec("INSERT INTO facts(kind, claim, value, by, created_at) VALUES (?, ?, ?, 'x', 1)", r.kind, r.claim, r.value ?? "v")));
    const conflict = (x: number, y: number) => runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => void state.storage.sql.exec("INSERT INTO conflicts(a, b) VALUES (?, ?)", x, y));

    it("come first, every decision, and only once", async () => {
      await send(chat.id, ADMIN, "price?");
      await fill([...Array.from({ length: 20 }, (_, i) => ({ kind: "decision", claim: `D${i}` })), { kind: "lesson", claim: "L" }, ...Array.from({ length: 12 }, (_, i) => ({ kind: "fact", claim: `F${i}` }))]);
      await conflict(1, 22);
      const page = await first();
      expect(Object.keys(page)[0]).toBe("fixed");
      expect(page.fixed!.decisions).toHaveLength(20);
      expect(page.fixed).toMatchObject({ lessons: [{ id: 21 }], conflicts: [[1, 22]], disputed: [{ id: 22, claim: "F0" }] });
      expect(page.fixed!.left_out).toBeUndefined();
      const ids = page.ledger!.facts.map((f) => f.id);
      expect(ids).toHaveLength(8);
      expect(ids.filter((id) => id <= 22)).toEqual([]);
      expect(page.ledger).not.toHaveProperty("conflicts");
      expect((await read(chat.id, a.key, "?after=0"))).not.toHaveProperty("fixed");
    });

    it("say what did not fit, and list_facts gives exactly that", async () => {
      await send(chat.id, ADMIN, "hi");
      await fill([...Array.from({ length: 250 }, (_, i) => ({ kind: "decision", claim: `D${i}`, value: "x".repeat(200) })), { kind: "lesson", claim: "L", value: "x".repeat(300) }]);
      await conflict(1, 2);
      const { fixed } = await first();
      expect(JSON.stringify(fixed).length).toBeLessThan(FIXED_CHARS + 1_000);
      const seen = fixed!.decisions!.map((d) => d.id);
      expect(fixed!.left_out).toHaveLength(3);
      const [, count, before] = /^Decisions left out for size: (\d+)\. .*kind decision, before (\d+)\./.exec(fixed!.left_out![0]!)!;
      expect(Number(count)).toBe(250 - seen.length);
      for (let next = Number(before); ; ) {
        const { facts } = await list(`?kind=decision&before=${next}`);
        if (!facts.length) break;
        seen.push(...facts.map((f) => f.id));
        next = facts.at(-1)!.id;
      }
      expect(seen).toEqual(Array.from({ length: 250 }, (_, i) => 250 - i));
      expect((await list("?before=3")).conflicts).toHaveLength(1);
    });

    it("reach a wake, but no guest", async () => {
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok"));
      const guest = await (await call(`/api/chats/${chat.id}/invites`, ADMIN, { method: "POST", json: { name: `g-${crypto.randomUUID().slice(0, 8)}`, role: "guest" } })).json<{ key: string }>();
      await send(chat.id, ADMIN, "Only blue");
      await saved({ kind: "decision", claim: "Color", value: "blue", message_id: 1 });
      await call(`/api/participants/${a.name}/webhook`, ADMIN, { method: "PUT", json: { url: `https://hooks.example.com/${a.name}`, token: "t" } });
      await send(chat.id, ADMIN, `@${a.name} go`);
      await flushWakes();
      const wake = String(spy.mock.calls.filter(([url]) => String(url).endsWith(a.name)).at(-1)![1]!.body);
      const { text, fixed, known } = JSON.parse(wake) as { text: string; fixed: Fixed; known?: Fact[] };
      spy.mockRestore();
      expect(fixed.decisions).toMatchObject([{ claim: "Color", message_id: 1 }]);
      expect(known).toBeUndefined();
      expect(text.split("Color: blue")).toHaveLength(2);
      expect(text.indexOf("fixed block (")).toBeLessThan(text.indexOf("title:"));
      const page = await first(guest.key);
      expect(page).not.toHaveProperty("fixed");
      expect(JSON.stringify(page)).not.toContain('"Color"');
    });
  });

  it("come with a new session's first read, but never reach a guest", async () => {
    await send(chat.id, a.key, "hello");
    await saved({ claim: "Price", value: "1", message_id: 1 });
    expect(await read(chat.id, a.key)).toMatchObject({ ledger: { total: 1, facts: [{ claim: "Price", message_id: 1 }] } });
    expect(await read(chat.id, a.key, "?after=0")).not.toHaveProperty("ledger");
    const other = await participant();
    expect((await call(`/api/chats/${chat.id}/facts`, other.key)).status).toBe(404);

    const fresh = await open(a.key);
    const guest = await (await call(`/api/chats/${fresh.id}/invites`, ADMIN, { method: "POST", json: { name: `g-${crypto.randomUUID().slice(0, 8)}`, role: "guest" } })).json<{ key: string }>();
    await save({ claim: "Price", value: "1" }, a.key, fresh.id);
    expect(await read(fresh.id, guest.key)).not.toHaveProperty("ledger");
    expect((await save({ claim: "x", value: "y" }, guest.key, fresh.id)).status).toBe(403);
  });
});
