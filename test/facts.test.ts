import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { FIXED_CHARS, type Fixed } from "../src/facts";
import { ADMIN, call, flushWakes, open, participant, read, send } from "./helpers";

type Fact = { id: number; claim: string; value: string; status: string; replaced_by?: number };
type Saved = { fact: Fact; alike?: { fact: Fact; looks_like: string }[] };
type Ledger = { facts: Fact[]; conflicts: [Fact, Fact][]; total: number };

// Stands in for the model: claims about the same subject point the same way. It does not show how well the real one matches.
const run = vi.fn();
const near = async (_: string, { text }: { text: string[] }) => ({ data: text.map((t) => (/price|precio/i.test(t) ? [1, 0.1, 0] : /date|fecha/i.test(t) ? [0, 1, 0] : [0, 0, 1])) });
// The judge answers what VERDICT says; "down" makes it fail. Embeddings keep working.
let verdict = "NO";
const model = async (name: string, input: { text: string[] }) => {
  if (input.text) return near(name, input);
  if (verdict === "down") throw new Error("judge down");
  return { response: verdict };
};

describe("facts", () => {
  let a: { name: string; key: string };
  let chat: { id: string };
  const save = (json: object, key = a.key, id = chat.id) => call(`/api/chats/${id}/facts`, key, { method: "POST", json });
  const saved = async (json: object) => (await save(json)).json<Saved>();
  const settle = (json: object) => call(`/api/chats/${chat.id}/facts/settle`, a.key, { method: "POST", json });
  const list = async (query = "") => (await call(`/api/chats/${chat.id}/facts${query}`, a.key)).json<Ledger>();

  beforeEach(async () => {
    Object.defineProperty(env, "AI", { value: { run }, configurable: true });
    verdict = "NO";
    run.mockReset().mockImplementation(model);
    a = await participant();
    chat = await open(a.key);
  });

  it("replace the older entry on the same topic, and keep it as history", async () => {
    await saved({ claim: "Price per delivery", value: "US$1.50" });
    const again = await save({ claim: "Price per delivery!", value: "US$2.70", both_stay: "older clients still send this" });
    expect(again.status).toBe(201);
    expect(await list()).toMatchObject({ total: 1, facts: [{ id: 2, value: "US$2.70" }], conflicts: [] });
    const history = await runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => state.storage.sql.exec("SELECT id, withdrawn, replaced_by, topic FROM facts ORDER BY id").toArray());
    expect(history).toEqual([
      { id: 1, withdrawn: 1, replaced_by: 2, topic: "price per delivery" },
      { id: 2, withdrawn: 0, replaced_by: null, topic: "price per delivery" },
    ]);
    // An explicit topic joins entries whose claims are worded differently.
    await saved({ claim: "Launch date", value: "March", topic: "Launch" });
    await saved({ claim: "Fecha de lanzamiento", value: "April", topic: "launch" });
    expect((await list()).facts.map((f) => f.id)).toEqual([4, 2]);
  });

  it("do not let a guess replace a sourced entry", async () => {
    await saved({ claim: "Price per delivery", value: "US$1.50", source: "https://example.com/p" });
    verdict = "YES";
    await saved({ claim: "Price per delivery", value: "US$9" });
    expect(await list()).toMatchObject({ total: 2, conflicts: [[{ id: 1 }, { id: 2 }]] });
    await saved({ claim: "Price per delivery", value: "US$2", source: "https://example.com/q" });
    expect(await list()).toMatchObject({ total: 1, facts: [{ id: 3 }] });
  });

  it("do not make a recall wait for the judge", async () => {
    run.mockRejectedValue(new Error("down"));
    await saved({ claim: "Price A", value: "1" });
    await saved({ claim: "Price B", value: "2" });
    let answer = (_: unknown) => {};
    run.mockImplementation((name: string, input: { text: string[] }) => (input.text ? near(name, input) : new Promise((resolve) => { answer = resolve; })));
    expect((await list("?about=price")).facts).toHaveLength(2); // the judge has not answered yet
    answer({ response: "NO" });
  });

  it("do not flag similar entries on different topics unless the judge says they contradict", async () => {
    await saved({ claim: "Price per delivery", value: "US$1.50" });
    const other = await saved({ claim: "Precio por entrega en Santiago", value: "US$2.70" });
    expect(other.alike).toBeUndefined();
    expect(await list()).toMatchObject({ total: 2, conflicts: [] });
    expect(run.mock.calls.some(([, input]) => !(input as { text?: unknown }).text)).toBe(true);

    verdict = "YES";
    const third = await saved({ claim: "Precio por entrega", value: "US$9" });
    expect(third.alike).toMatchObject([{ fact: { id: 1 }, looks_like: "possible_conflict" }, { fact: { id: 2 }, looks_like: "possible_conflict" }]);
    expect((await list()).conflicts).toHaveLength(2);
  });

  it("do not flag anything when the judge is unavailable", async () => {
    verdict = "down";
    await saved({ claim: "Price per delivery", value: "US$1.50" });
    expect((await saved({ claim: "Precio por entrega", value: "US$2.70" })).alike).toBeUndefined();
    expect(await list()).toMatchObject({ total: 2, conflicts: [] });
  });

  it("give old entries a topic, and settle pairs flagged before by similarity alone", async () => {
    await saved({ claim: "Price A", value: "1" });
    await saved({ claim: "Price B", value: "2" });
    await saved({ claim: "Price C", value: "3" });
    await saved({ claim: "price c.", value: "4" });
    await runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => {
      const sql = state.storage.sql;
      sql.exec("UPDATE facts SET withdrawn = 0, replaced_by = NULL"); // as before topics: both "Price C" entries stayed
      sql.exec("INSERT INTO conflicts(a, b) VALUES (1, 2), (3, 4)");
      sql.exec("ALTER TABLE facts DROP COLUMN topic");
    });
    await evictDurableObject(env.CHAT.getByName(chat.id));
    expect(await list()).toMatchObject({ total: 3, conflicts: [] });
    const rows = await runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => state.storage.sql.exec("SELECT id, topic, withdrawn, replaced_by FROM facts ORDER BY id").toArray());
    expect(rows).toEqual([
      { id: 1, topic: "price a", withdrawn: 0, replaced_by: null },
      { id: 2, topic: "price b", withdrawn: 0, replaced_by: null },
      { id: 3, topic: "price c", withdrawn: 1, replaced_by: 4 },
      { id: 4, topic: "price c", withdrawn: 0, replaced_by: null },
    ]);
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
    verdict = "YES";
    run.mockImplementation(model);
    await list("?about=price");
    await vi.waitFor(async () => expect((await list()).conflicts).toHaveLength(1));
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
    run.mockImplementation(model);
    await saved({ claim: "Launch date", value: "March" });
    expect((await list()).conflicts).toHaveLength(0); // alike, but the judge does not say they contradict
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
