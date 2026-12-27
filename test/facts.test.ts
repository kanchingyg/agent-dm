import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN, call, open, participant, read, send } from "./helpers";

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

  it("report the same claim with another value as a conflict, across languages, and merge nothing", async () => {
    await saved({ claim: "Price per delivery", value: "US$1.50" });
    const second = await saved({ claim: "Precio por entrega", value: "US$2.70", source: "https://example.com/p" });
    expect(second.fact.status).toBe("sourced");
    expect(second.alike).toMatchObject([{ looks_like: "possible_conflict", fact: { value: "US$1.50", status: "guess" } }]);
    expect((await saved({ claim: "price", value: "us$2.70" })).alike!.map((x) => x.looks_like).sort()).toEqual(["possible_conflict", "possible_duplicate"]);
    expect((await saved({ claim: "Launch date", value: "March" })).alike).toBeUndefined();
    expect(await list()).toMatchObject({ total: 4, conflicts: [{}, {}] });
  });

  it("close a conflict by withdrawing, correcting or telling the two apart", async () => {
    await saved({ claim: "Price A", value: "1" });
    await saved({ claim: "Price B", value: "2" });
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
