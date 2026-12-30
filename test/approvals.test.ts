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

  it("show the newest open card in Owner's chat list until it is answered", async () => {
    const waiting = async (key: string) => (await (await call("/api/chats", key)).json<{ chats: { id: string; waiting?: object }[] }>()).chats.find((c) => c.id === chat.id)!.waiting;
    expect(await waiting(ADMIN)).toBeUndefined();
    await ask(chat.id, a.key);
    expect(await waiting(ADMIN)).toEqual({ message_id: 1, action: approval.action });
    expect(await waiting(a.key)).toBeUndefined();
    await answer(chat.id, 1, false);
    expect(await waiting(ADMIN)).toBeUndefined();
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

  it("close the older card for the same thing, and one named by `replaces`", async () => {
    await ask(chat.id, a.key);
    await ask(chat.id, a.key, { text: "QUESTION: again, may I?" });
    await ask(chat.id, a.key, { text: "", approval: { ...approval, action: "Delete the logs" } });
    let cards = (await messages(chat.id, ADMIN)).map((m) => (m.approval as { replaced_by?: number }).replaced_by);
    expect(cards).toEqual([2, undefined, undefined]);
    expect(await code(await answer(chat.id, 1, true))).toBe("replaced");
    await send(chat.id, ADMIN, "change it");
    await read(chat.id, a.key);
    expect((await ask(chat.id, a.key, { text: "", approval: { ...approval, action: "Delete old logs", replaces: 3 } })).status).toBe(201);
    cards = (await messages(chat.id, ADMIN)).map((m) => (m.approval as { replaced_by?: number } | undefined)?.replaced_by);
    expect(cards).toEqual([2, undefined, 5, undefined, undefined]);
    expect((await answer(chat.id, 2, true)).status).toBe(200);
  });

  it("come back once when Owner asks again, as an open card that wakes nobody", async () => {
    const again = (id: number, key = ADMIN) => call(`/api/chats/${chat.id}/messages/${id}/approval/resend`, key, { method: "POST" });
    await ask(chat.id, a.key);
    expect(await code(await again(1))).toBe("open");
    await answer(chat.id, 1, false);
    await flushWakes();
    spy.mockClear();
    expect((await again(1, a.key)).status).toBe(403);
    expect((await Promise.all([again(1), again(1)])).map((r) => r.status).sort()).toEqual([201, 409]);
    await flushWakes();
    expect((spy.mock.calls as [string][]).filter(([url]) => String(url).endsWith(a.name))).toEqual([]);
    const all = await messages(chat.id, ADMIN);
    expect(all).toHaveLength(3);
    expect(all[2]).toMatchObject({ sender: a.name, text: "QUESTION: may I?", reply_to: 1, approval });
    expect(all[2]!.approval!.answer).toBeUndefined();
    expect((await answer(chat.id, 3, true)).status).toBe(200);
    expect(await code(await again(3))).toBe("answered");
  });

  it("need no text, and a changed action is a new card", async () => {
    await ask(chat.id, a.key, { text: "" });
    await ask(chat.id, a.key, { text: "" });
    await ask(chat.id, a.key, { text: "", approval: { ...approval, target: "somewhere else" } });
    expect((await messages(chat.id, ADMIN)).map((m) => m.text)).toEqual(["QUESTION: Deploy commit 5d37548", "QUESTION: Deploy commit 5d37548"]);
  });

  it("auto-approve only an exact normal push in the ruled chat", async () => {
    const listed = await (await call("/api/approval-rules", ADMIN)).json<{ rules: { chat_id: string; repo: string; branch: string; enabled: boolean }[] }>();
    expect(listed.rules).toEqual(expect.arrayContaining([expect.objectContaining({ enabled: true, chat_id: "b8d30437-a2c4-4cdc-8c6b-115cfb466bb0", repo: "kanchingyg/agent-dm", branch: "main" })]));
    expect((await call("/api/approval-rules", a.key)).status).toBe(403);
    const push = { ...approval, action: "Push main", kind: "push", repo: "kanchingyg/agent-dm", branch: "main", force: false };
    expect((await call(`/api/chats/${chat.id}/messages`, a.key, { method: "POST", json: { text: "QUESTION: push?", approval: push } })).status).toBe(201);
    expect((await messages(chat.id, ADMIN))[0]!.approval!.answer).toBeUndefined();

    const created = await call("/api/approval-rules", ADMIN, { method: "POST", json: { chat_id: chat.id, repo: "kanchingyg/agent-dm", branch: "main" } });
    expect(created.status).toBe(201);
    const rule = await created.json<{ id: number }>();
    await read(chat.id, a.key);
    expect((await call(`/api/chats/${chat.id}/messages`, a.key, { method: "POST", json: { text: "QUESTION: push now?", approval: push } })).status).toBe(201);
    await flushWakes();
    const seen = await messages(chat.id, ADMIN);
    expect(seen[1]!.approval).toMatchObject({ answer: "yes", approved_by: rule.id });
    expect(seen[2]).toMatchObject({ sender: "Owner", text: "YES to message 2: do exactly what it asks, once." });

    await call("/api/approval-rules/" + rule.id, ADMIN, { method: "PUT", json: { repo: "other/repo" } });
    for (const next of [
      { ...push, force: true },
      { ...push, kind: "force_push" },
      { ...push, repo: "other/repo", branch: "dev" },
      { ...push, kind: "delete" },
      { ...push, force: undefined },
      { action: push.action, target: push.target },
      push,
    ]) {
      await read(chat.id, a.key);
      const posted = await call(`/api/chats/${chat.id}/messages`, a.key, { method: "POST", json: { text: "QUESTION: " + JSON.stringify(next), approval: next } });
      expect(posted.status, JSON.stringify(next)).toBe(201);
      expect((await messages(chat.id, ADMIN)).at(-1)!.approval!.answer, JSON.stringify(next)).toBeUndefined();
      await answer(chat.id, (await messages(chat.id, ADMIN)).at(-1)!.id, false);
    }
    await call("/api/approval-rules/" + rule.id, ADMIN, { method: "PUT", json: { repo: "kanchingyg/agent-dm", enabled: false } });
    await read(chat.id, a.key);
    await call(`/api/chats/${chat.id}/messages`, a.key, { method: "POST", json: { text: "QUESTION: disabled?", approval: push } });
    expect((await messages(chat.id, ADMIN)).at(-1)!.approval!.answer).toBeUndefined();
    expect((await call("/api/approval-rules/" + rule.id, a.key, { method: "DELETE" })).status).toBe(403);
    expect((await call("/api/approval-rules/" + rule.id, ADMIN, { method: "DELETE" })).status).toBe(200);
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
