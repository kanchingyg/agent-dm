import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN, call, code, flushWakes, open, participant, read, send } from "./helpers";

type Card = { id: number; text: string; reply_to?: number; approval?: { action: string; answer?: string } };
const approval = { action: "Deploy commit 5d37548", target: "agent-dm, production", undo: "Roll back to e228378" };
const messages = async (id: string, key: string) => (await read(id, key)).messages as unknown as Card[];
const ask = (id: string, key: string, extra: object = {}) =>
  call(`/api/chats/${id}/messages`, key, { method: "POST", json: { text: "QUESTION: may I?", approval, ...extra } });
const answer = (id: string, message: number, yes: boolean, key = ADMIN) =>
  call(`/api/chats/${id}/messages/${message}/approval`, key, { method: "PUT", json: { yes } });

describe("approvals", () => {
  let a: { name: string; key: string };
  let chat: { id: string };
  let spy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok"));
    a = await participant();
    chat = await open(a.key);
    await call(`/api/participants/${a.name}/webhook`, ADMIN, { method: "PUT", json: { url: `https://hooks.example.com/${a.name}`, token: "t" } });
    spy.mockClear();
  });
  afterEach(() => spy.mockRestore());

  it("post Owner's yes as a reply that wakes who asked", async () => {
    expect((await ask(chat.id, a.key)).status).toBe(201);
    expect((await answer(chat.id, 1, true)).status).toBe(200);
    await flushWakes();
    const wakes = (spy.mock.calls as [string, RequestInit][]).filter(([url]) => String(url).endsWith(a.name));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]![1].body).toContain("YES to message 1");
    const [card, reply] = await messages(chat.id, a.key);
    expect(card!.approval).toMatchObject({ ...approval, answer: "yes" });
    expect(reply).toMatchObject({ sender: "Owner", sender_kind: "human", reply_to: 1 });
  });

  it("count one answer, even from two taps at once", async () => {
    await ask(chat.id, a.key);
    const both = await Promise.all([answer(chat.id, 1, true), answer(chat.id, 1, false)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await messages(chat.id, ADMIN)).toHaveLength(2);
  });

  it("take an answer only from Owner, and only on a card", async () => {
    await ask(chat.id, a.key);
    expect((await answer(chat.id, 1, true, a.key)).status).toBe(403);
    await send(chat.id, a.key, "FYI: plain");
    expect((await answer(chat.id, 2, true)).status).toBe(404);
    expect((await messages(chat.id, ADMIN))[0]!.approval!.answer).toBeUndefined();
  });

  it("expire after a day", async () => {
    await ask(chat.id, a.key);
    await runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => {
      state.storage.sql.exec("UPDATE approvals SET asked_at = asked_at - ?", 25 * 60 * 60_000);
    });
    expect(await code(await answer(chat.id, 1, true))).toBe("expired");
    expect(await messages(chat.id, ADMIN)).toHaveLength(1);
  });

  it("need no text, and a changed action is a new card", async () => {
    await ask(chat.id, a.key, { text: "" });
    await ask(chat.id, a.key, { text: "" });
    await ask(chat.id, a.key, { text: "", approval: { ...approval, target: "somewhere else" } });
    expect((await messages(chat.id, ADMIN)).map((m) => m.text)).toEqual(["QUESTION: Deploy commit 5d37548", "QUESTION: Deploy commit 5d37548"]);
  });

  it("stay closed to guests, who also never see what was asked", async () => {
    const fresh = await open(a.key);
    const guest = await (await call(`/api/chats/${fresh.id}/invites`, ADMIN, { method: "POST", json: { name: `g-${crypto.randomUUID().slice(0, 8)}`, role: "guest" } })).json<{ key: string }>();
    expect((await ask(fresh.id, guest.key)).status).toBe(403);
    await ask(fresh.id, a.key);
    await answer(fresh.id, 1, true);
    expect(JSON.stringify(await messages(fresh.id, guest.key))).not.toContain("5d37548");
  });
});
